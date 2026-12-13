"""Synthetic controls for reader independence, evidence binding and pair accounting."""
from copy import deepcopy
from hashlib import sha256
import unittest

from adjudication import read_batch, reconcile, joint_pairs
from paired import encode


def item(i):
    return dict(id=i, prompt="Count eligible cases.", answer="Three people. Two were eligible.",
                limits="Eligible only", applicable=["G1", "G2"])


def mark(i, label):
    r = dict(id=i, met={}, notMet={}, cannotJudge={})
    if label == "supported":
        r["met"]["G1 G2"] = "Two were eligible."
    elif label == "unsupported":
        r["notMet"]["G1"] = dict(quote="Three people.", reason="Confuses total with eligible.")
        r["met"]["G2"] = "Two were eligible."
    else:
        r["met"]["G1"] = "Two were eligible."
        r["notMet"]["G2"] = dict(omitted="method of exclusion", reason="Missing the requested derivation.")
    return r


def packet(labels):
    ids = ["positive", "negative"] + list(labels)
    return dict(items=[item(i) for i in ids], criteria=[
        dict(id="G1", severity="critical"), dict(id="G2", severity="required")])


def review(labels, *, change_packet=None, change_report=None):
    data = packet(labels)
    if change_packet:
        change_packet(data)
    raw = encode(data).encode()
    controls = dict(positive="supported", negative="unsupported")
    report = dict(sourceSha256=sha256(raw).hexdigest(),
                  items=[mark(k, v) for k, v in {**controls, **labels}.items()])
    if change_report:
        change_report(report)
    return read_batch(raw, encode(report).encode(), controls)


class IndependentReviews(unittest.TestCase):
    def test_stale_empty_and_incomplete_reports_are_never_read_as_success(self):
        for change, code in [
            (lambda r: r.update(sourceSha256="old"), "wrong-review-packet"),
            (lambda r: r["items"].pop(), "wrong-review-roster"),
            (lambda r: r["items"].append(r["items"][-1]), "duplicate-review-id"),
            (lambda r: r["items"][-1].update(met={"G1":"Three"}), "incomplete-criteria"),
            (lambda r: r["items"][-1]["cannotJudge"].update(G1="uncertain"), "unexpected-criterion"),
        ]:
            with self.subTest(code=code), self.assertRaisesRegex(ValueError, code):
                review({"x":"supported"}, change_report=change)
        with self.assertRaisesRegex(ValueError, "invalid-control-roster"):
            review({})
        with self.assertRaisesRegex(ValueError, "invalid-control-roster"):
            review({str(i):"supported" for i in range(21)})

    def test_missing_locators_void_the_criterion_in_both_directions(self):
        for label, change in [
            ("supported", lambda r:r["items"][-1].update(met={"G1":"draft", "G2":"Three"})),
            ("unsupported", lambda r:r["items"][-1]["notMet"]["G1"].update(quote="draft")),
        ]:
            row = review({"x":label}, change_report=change)["cases"]["x"]
            self.assertEqual((row["label"], row["void"]), ("incomplete", ["G1"]))

    def test_control_failure_retains_findings_but_prevents_credit(self):
        left = review({"x":"supported"}, change_report=lambda r:r["items"].__setitem__(1,mark("negative","supported")))
        self.assertEqual(left["failed"], ["negative"])
        self.assertEqual(left["cases"]["x"]["label"], "supported")
        with self.assertRaisesRegex(ValueError, "reader-control-failed"):
            reconcile(left, review({"x":"supported"}))

    def test_a_third_read_can_only_agree_or_leave_the_case_disputed(self):
        left = review({"x":"supported","y":"unsupported"})
        right = review({"x":"incomplete","y":"unsupported"})
        before = deepcopy(right)
        self.assertEqual(reconcile(left,right)["decisions"], {"x":"disputed","y":"unsupported"})
        for vote,expected in [("supported","supported"),("incomplete","incomplete"),("unsupported","disputed")]:
            result = reconcile(left,right,third=review({"x":vote}))
            self.assertEqual(result["decisions"]["x"], expected)
            self.assertEqual(result["agreed"], 1)
        self.assertEqual(before, right)
        with self.assertRaisesRegex(ValueError,"wrong-dispute-roster"):
            reconcile(left,right,third=review({"y":"incomplete"}))

    def test_unrelated_reread_with_the_same_id_does_not_settle_anything(self):
        a,b = review({"x":"supported"}),review({"x":"unsupported"})
        for key in ("prompt","limits","answer"):
            other = review({"x":"supported"}, change_packet=lambda p:
                           p["items"][-1].update({key:p["items"][-1][key]+" edited"}))
            with self.assertRaisesRegex(ValueError, "different-dispute-packet"):
                reconcile(a,b,third=other)
            with self.assertRaisesRegex(ValueError,"different-batches"):
                reconcile(a,other)

    def test_missing_pairs_never_improve_the_rate_and_disputes_never_fix_wrong_values(self):
        good = dict(delivered=True, format="ok", value="match", reasons="supported")
        roster = dict(a="left",b="left",c="right",d="right")
        self.assertIsNone(joint_pairs(roster,{})["rate"])
        self.assertIsNone(joint_pairs(roster,dict(a=dict(good,delivered=False)))["rate"])
        with self.assertRaisesRegex(ValueError,"incomplete-pair"):
            joint_pairs({"a":"left"},{})
        scored = dict(a=good,b=good,c=good)
        self.assertEqual(joint_pairs(roster,scored)["rate"], .5)
        scored["d"] = dict(good,reasons="disputed")
        self.assertEqual(joint_pairs(roster,scored)["includingDisputed"], ["left","right"])
        for change in (dict(value="mismatch"),dict(delivered=False),dict(format="error"),dict(reasons="incomplete")):
            result=joint_pairs(roster,dict(scored,d={**scored["d"],**change}))
            self.assertEqual(result["passed"],["left"])
            self.assertEqual(result["includingDisputed"],["left"])

    def test_one_report_cannot_supply_two_votes(self):
        a = review({"x":"supported"})
        b = review({"x":"unsupported"})
        with self.assertRaisesRegex(ValueError, "reused-review"):
            reconcile(a, deepcopy(a))
        with self.assertRaisesRegex(ValueError, "reused-review"):
            reconcile(a, b, third=a)
        reordered = review({"x":"supported"}, change_report=lambda r:r["items"].reverse())
        with self.assertRaisesRegex(ValueError, "reused-review"):
            reconcile(a, reordered)
        c = review({"x":"supported"}, change_report=lambda r:r["items"][-1].update(met={"G1 G2":"Two were eligible"}))
        self.assertEqual(reconcile(a, c)["agreed"], 1)

    def test_readers_must_face_the_same_control_key(self):
        a = review({"x":"supported"})
        raw = encode(packet({"x":"supported"})).encode()
        flipped = dict(positive="unsupported", negative="supported")
        report = dict(sourceSha256=sha256(raw).hexdigest(),
                      items=[mark(k,v) for k,v in {**flipped,"x":"unsupported"}.items()])
        b = read_batch(raw, encode(report).encode(), flipped)
        self.assertFalse(b["failed"])
        with self.assertRaisesRegex(ValueError, "different-control-key"):
            reconcile(a,b)
