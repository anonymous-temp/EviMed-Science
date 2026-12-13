"""Counterexamples for synthetic method delivery and scoring. No model is called."""
import copy
import itertools
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import paired


def fake_rows():
    return [dict(id=area + str(i), pair=area, area=area, prompt=f"Condition {area} {i}",
                 expected=dict(decision="yes" if i else "no", value=0 if i else None, tolerance=0))
            for area in sorted(paired.AREAS) for i in range(2)]


class Lookup:
    provenance = {"scope": "development"}

    def search(self, prompt, limit):
        return [dict(id=prompt + str(i), score=1, question=prompt + str(i), claim="One trial.",
                     use="Check design first.", pmcid="PMC1", boundary="Specific population.",
                     useRisk="May not transport.") for i in range(limit)]


def deliveries(plan):
    all_records = {}
    gold = {r["id"]: r["expected"] for r in plan["cases"]}
    for arm, cells in plan["arms"].items():
        records = all_records[arm] = {}
        for c in cells:
            key = c["id"]
            answer = dict(decision=gold[key]["decision"], value=gold[key]["value"], reason="Synthetic rationale")
            digests = {m: "sha256:" + paired.digest(s) for m, s in c["methods"].items()}
            records[key] = dict(id=key, arm="A" if arm == "A" else "B", model="control",
                                automated=True, protectedRead=True, cleaned=True, seamOk=True,
                                loaded=list(c["methods"]), invoked=[], status="succeeded",
                                inputHash=c["promptSha256"], deliveredHash=c["promptSha256"],
                                seedsVerified=True, seedHash=paired.digest(paired.encode(c["methods"])),
                                loadedDigests=digests, assignedDigests=digests.copy(),
                                seedCount=len(c["methods"]), reply=json.dumps(answer))
    return all_records


class PairedTests(unittest.TestCase):
    def setUp(self):
        self.plan = paired.prepare(fake_rows(), Lookup())
        self.records = deliveries(self.plan)
        self.mounts = {a: {c["id"]: {n: "sha256:" + paired.digest(v) for n, v in c["methods"].items()}
                           for c in cells} for a, cells in self.plan["arms"].items()}

    def scored(self, records):
        return paired.score(self.plan, records, mounts=self.mounts)

    def test_reordering_never_changes_the_assigned_material(self):
        first = paired.encode(self.plan)
        rows = fake_rows()
        for order in itertools.permutations([0, 1, 2]):
            other = [r for i in order for r in reversed(rows[i * 2:i * 2 + 2])]
            self.assertEqual(first, paired.encode(paired.prepare(other, Lookup())))
        for idx, r in enumerate(self.plan["cases"]):
            arms = self.plan["arms"]
            self.assertEqual({a[idx]["prompt"] for a in arms.values()}, {r["prompt"]})
            self.assertFalse(set(arms["D"][idx]["sources"]) & set(arms["S"][idx]["sources"]))
            self.assertFalse(arms["A"][idx]["methods"] or arms["B"][idx]["methods"])
            self.assertEqual(2, len(arms["D"][idx]["methods"]))

    def test_no_eligible_donor_is_not_a_shuffled_control(self):
        rows = fake_rows()
        hits = {r["id"]: Lookup().search("identical", 2) for r in rows}
        with self.assertRaisesRegex(ValueError, "no-disjoint"):
            paired.reassign(rows, hits, rows)
        hits[rows[0]["id"]] = []
        with self.assertRaisesRegex(ValueError, "insufficient"):
            paired.reassign(rows, hits, rows)

    def test_empty_duplicate_or_uninformative_pairs_are_refused(self):
        rows = fake_rows()
        for group in [[], rows[1:], rows + [rows[0]], rows[:2]]:
            with self.assertRaises(ValueError):
                paired.prepare(group, Lookup())
        for mutation in [{"id": "../other"}, {"id": "cases"}, {"id": rows[1]["id"]}, {"prompt": rows[1]["prompt"]},
                         {"expected": rows[1]["expected"]}, {"area": rows[3]["area"]}]:
            with self.assertRaises(ValueError):
                paired.prepare([{**rows[0], **mutation}, *rows[1:]], Lookup())

    def test_wrong_decision_and_wrong_value_are_separate_failures(self):
        for change, flags in [({"decision": "unknown"}, (False, True)), ({"value": None}, (True, False))]:
            rs = copy.deepcopy(self.records)
            row = rs["A"]["peer1"]
            row["reply"] = json.dumps({**json.loads(row["reply"]), **change})
            report = self.scored(rs)["arms"]["A"]
            self.assertEqual((report["matched"], report["correctPairs"]), (5, 2))
            bad = next(r for r in report["rows"] if r["id"] == "peer1")
            self.assertEqual((bad["decision"], bad["value"]), flags)

    def test_never_parse_a_favorable_substring_or_implicit_zero(self):
        raw = self.records["D"]["peer1"]["reply"]
        for bad in [raw + raw, 'ok ' + raw, "{}", '[]', None, ' ', raw.replace('0', 'NaN'),
                    raw.replace('0', 'false'), raw.replace('0', '1e5555'),
                    raw.replace('{', '{"decision":"bad",'), raw.replace('Synthetic rationale', ' ')]:
            with self.assertRaises(ValueError):
                paired.parse_answer(bad)
        self.assertEqual(paired.parse_answer(raw)["value"], 0)

    def test_absence_and_delivery_losses_remain_in_the_denominator(self):
        empty = paired.score(self.plan, {})
        self.assertFalse(empty["deliveryComplete"])
        self.assertFalse(empty["promotionEligible"])
        for arm in empty["arms"].values():
            self.assertEqual((arm["n"], arm["assignedPairs"], arm["status"]["missing"]), (6, 3, 6))
        full = self.scored(self.records)
        self.assertTrue(full["deliveryComplete"])
        self.assertEqual(full["arms"]["D"]["openedAny"], 0)
        self.assertEqual(full["arms"]["D"]["matched"], 6)
        self.assertEqual(full["reasonReview"], "unscored")
        for change in ({"automated": False}, {"protectedRead": False}, {"cleaned": False},
                       {"arm": "A"}, {"id": "different"}, {"deliveredHash": "edited"},
                       {"seedHash": "forged"}, {"loaded": []}, {"loaded": None}, {"invoked": ["surprise"]},
                       {"status": "canceled"}, {"seedsVerified": False}, {"seedCount": 0}, {"infra": "fault"}):
            records = copy.deepcopy(self.records)
            records["D"]["topic0"].update(change)
            report = self.scored(records)
            self.assertFalse(report["deliveryComplete"], change)
            d = report["arms"]["D"]
            self.assertEqual((d["assignedPairs"], d["correctPairs"], d["matched"]), (3, 2, 5))

    def test_written_solver_material_omits_answers_and_pairing(self):
        with tempfile.TemporaryDirectory() as name:
            path = Path(name) / "build"
            ident = paired.write_plan(self.plan, path)
            self.assertEqual(ident, paired.digest((path / "registration.sha256").read_text()))
            for arm in paired.ARMS:
                cells = json.loads((path / arm / "cases.json").read_text())["cases"]
                self.assertEqual(len(cells), 6)
                for cell in cells:
                    self.assertFalse(set(cell) & {"pair", "area", "expected", "rationale"})
                    self.assertEqual(set(cell["turns"][0]), {"text"})
            with self.assertRaisesRegex(ValueError, "destination-exists"):
                paired.write_plan(self.plan, path)

    def test_wrong_or_missing_mounted_bytes_and_failed_startup_never_count_as_delivery(self):
        record = self.records["D"]["peer1"]
        name = record["loaded"][0]
        for change in ({"seamOk": False}, {"inputHash": "other"}, {"assignedDigests": {}},
                       {"loadedDigests": {**record["loadedDigests"], name: "sha256:" + "c" * 64}},
                       {"loadedDigests": None}, {"invoked": [{}]}, {"assignedDigests": None}):
            data = copy.deepcopy(self.records)
            data["D"]["peer1"].update(change)
            result = self.scored(data)
            self.assertFalse(result["deliveryComplete"])
            self.assertEqual(result["arms"]["D"]["matched"], 5)
        record["loadedDigests"][name] = record["assignedDigests"][name] = "same invalid value"
        self.assertFalse(self.scored(self.records)["deliveryComplete"])

    def test_solver_or_gold_drift_breaks_the_external_registration_pin(self):
        with tempfile.TemporaryDirectory() as name:
            path = Path(name) / "build"
            pin = paired.write_plan(self.plan, path)
            self.assertEqual(paired.encode(self.plan), paired.encode(paired.load_plan(path, pin)))
            for file in path.rglob("*.json"):
                before = file.read_bytes()
                file.write_bytes(before + b" ")
                with self.assertRaisesRegex(ValueError, "plan-drift"):
                    paired.load_plan(path, pin)
                file.write_bytes(before)
            (path / "extra").symlink_to(path / "sealed.json")
            with self.assertRaisesRegex(ValueError, "unsafe"):
                paired.load_plan(path, pin)
            (path / "registration.sha256").write_text("substitute")
            with self.assertRaisesRegex(ValueError, "registration-drift"):
                paired.load_plan(path, pin)

    def test_disputed_questions_exclude_the_whole_pair_without_erasing_raw_scores(self):
        report = self.scored(self.records)
        source = paired.digest("frozen code")
        bank = fake_rows()
        review = dict(sourceSha256=source, cases=[dict(id=q["id"], verdict="ok") for q in bank])
        def screened():
            with patch.object(paired, "verify_bank"):
                return paired.reviewed_pairs(self.plan, report, bank, review, source)
        for i in range(3):
            review["cases"][2 * i]["verdict"] = "ambiguous"
            self.assertEqual(screened()["arms"]["B"], dict(n=2 - i, correct=(2 - i) or None))
        self.assertEqual(screened()["status"], "no-eligible-pairs")
        self.assertEqual(report["arms"]["B"]["correctPairs"], 3)
        bank[0]["prompt"] += " edited"
        with self.assertRaisesRegex(ValueError, "question-version"):
            screened()
        review["cases"].pop()
        with self.assertRaisesRegex(ValueError, "review-roster"):
            screened()
        review["sourceSha256"] = "different"
        with self.assertRaisesRegex(ValueError, "review-source"):
            screened()

    def test_a_correct_number_does_not_upgrade_a_partial_reason_or_a_misaligned_review(self):
        samples, key = [], {}
        for arm, cells in self.plan["arms"].items():
            for cell in cells:
                k = str(len(samples))
                key[k] = [arm, cell["id"]]
                samples.append(dict(id=k, prompt=cell["prompt"], reply=self.records[arm][cell["id"]]["reply"]))
        text = paired.encode(samples)
        review = dict(sourceSha256=paired.digest(text), cases=[
            dict(id=row["id"], verdict="partial" if i == 0 else "supported", reason="control")
            for i, row in enumerate(samples)])
        def join(payload=text):
            return paired.explanation_review(self.plan, self.records, payload.encode(), key, review)
        self.assertEqual(join()["arms"]["A"]["partial"], 1)
        self.assertEqual(self.scored(self.records)["arms"]["A"]["matched"], 6)
        with self.assertRaisesRegex(ValueError, "changed-review-input"):
            join(text + " ")
        key["0"], key["1"] = key["1"], key["0"]
        with self.assertRaisesRegex(ValueError, "review-cell-mismatch"):
            join()
        review["cases"].pop()
        with self.assertRaisesRegex(ValueError, "incomplete-review"):
            join()

    def test_matching_review_hash_cannot_launder_another_bank(self):
        from scenarios import cases
        bank = cases.generate()
        digest = cases.source_sha256()
        paired.verify_bank(list(reversed(bank)), digest)
        stale = copy.deepcopy(bank)
        stale[0]["prompt"] += " changed"
        old_plan = paired.prepare(stale, Lookup(), pilot=False)
        old_report = paired.score(old_plan, {})
        review = dict(sourceSha256=digest, cases=[dict(id=q["id"], verdict="ok") for q in stale])
        with self.assertRaisesRegex(ValueError, "question-version"):
            paired.reviewed_pairs(old_plan, old_report, stale, review, digest)
        for untrusted in [*cases.SUPERSEDED_SHA256.values(), "0" * 64]:
            with self.assertRaisesRegex(ValueError, "question-version"):
                paired.verify_bank(bank, untrusted)

    def test_missing_reply_preserves_other_reviews_and_zero_stays_unmeasured(self):
        key, samples = {}, []
        del self.records["A"]["peer1"]
        for arm, cells in self.plan["arms"].items():
            for c in cells:
                if c["id"] not in self.records[arm]:
                    continue
                opaque = str(len(samples))
                key[opaque] = [arm, c["id"]]
                samples.append({"id": opaque, "prompt": c["prompt"], "reply": self.records[arm][c["id"]]["reply"]})
        encoded = paired.encode(samples)
        review = dict(sourceSha256=paired.digest(encoded), cases=[
            dict(id=s["id"], verdict="supported", reason="control") for s in samples])
        result = paired.explanation_review(self.plan, self.records, encoded.encode(), key, review)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["arms"]["A"], {"missing": 1, "supported": 5})
        self.assertEqual(result["arms"]["B"], {"supported": 6})
        result = paired.explanation_review(self.plan, {}, b"[]", {}, dict(sourceSha256=paired.digest("[]"), cases=[]))
        self.assertEqual(result["status"], "no-replies")

    def test_interrupted_utf8_write_leaves_no_partially_registered_plan(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "new"
            self.plan["arms"]["B"][1]["prompt"] = "changed after assignment"
            with self.assertRaisesRegex(ValueError, "prompt-mismatch"):
                paired.write_plan(self.plan, path)
            self.assertFalse(path.exists())
            rows = fake_rows()
            rows[0]["prompt"] = "测量"
            self.plan = paired.prepare(rows, Lookup())
            with patch.object(paired, "freeze_listing", side_effect=OSError("disk full")):
                with self.assertRaises(OSError):
                    paired.write_plan(self.plan, path)
            self.assertFalse(path.exists())
            receipt = paired.write_plan(self.plan, path)
            opened = paired.load_plan(path, receipt)
            self.assertIn("测量", [q["prompt"] for q in opened["arms"]["B"]])
            for spec in json.loads((path / "D" / "cases.json").read_bytes())["cases"]:
                self.assertTrue(Path(spec["seed_methods"]).is_file())

    def test_matching_fake_mount_digests_do_not_replace_the_controller_observation(self):
        r = self.records["D"]["peer1"]
        absent = paired.score(self.plan, self.records)
        self.assertEqual(absent["arms"]["D"]["status"]["unverified-mount"], 6)
        self.assertFalse(absent["deliveryComplete"])
        self.assertTrue(self.scored(self.records)["deliveryComplete"])
        name = r["loaded"][0]
        r["assignedDigests"][name] = r["loadedDigests"][name] = "sha256:" + "a" * 64
        after = self.scored(self.records)
        self.assertEqual(after["arms"]["D"]["status"]["unverified-mount"], 1)
        self.assertEqual(after["arms"]["D"]["matched"], 5)
        self.assertFalse(after["deliveryComplete"])
        self.records["D"]["peer1"] = None
        self.assertEqual(self.scored(self.records)["arms"]["D"]["status"]["missing"], 1)
        with self.assertRaisesRegex(ValueError, "invalid-records"):
            paired.score(self.plan, None)
