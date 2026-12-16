"""Offline counterexamples, frozen manifest checks and synthetic reconstruction."""

from collections import Counter
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3

import pytest

import build_cases as cases
from split import split

HERE = Path(__file__).parent
BY = "https://creativecommons.org/licenses/by/4.0/"
EARLY, LATE = "2026-06-30", "2026-07-01"


def fixture(tmp_path, rows, held=()):
    database = tmp_path / "archive.db"
    with closing(sqlite3.connect(database)) as db:
        db.execute("CREATE TABLE docs(pmcid PRIMARY KEY, family, journal, pubdate, sha, receipts)")
        db.execute("CREATE TABLE holds(pmcid PRIMARY KEY)")
        for r in rows:
            db.execute("INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?,?)",
                       (r["pmcid"], r["family"], r["journal"], r["pubdate"], r["sha"],
                        json.dumps({"license": r["license"]})))
        db.executemany("INSERT INTO holds VALUES(?)", [(p,) for p in held])
        db.commit()
    source = tmp_path / "cards.jsonl"
    source.write_text("\n".join(map(json.dumps, rows)))
    return source, database


def test_family_boundary_retries_and_holds(tmp_path):
    def row(i, family, day, status="ok"):
        return dict(pmcid=f"PMC{i}", family=family, journal="J", sha="abc",
                    pubdate=day, status=status, license=BY)

    rows = [row(1, "shared", EARLY), row(2, "shared", LATE), row(3, "new", LATE, "failed"),
            row(3, "new", LATE), row(4, "held", LATE), row(5, "failed", EARLY, "failed"),
            row(6, "failed", LATE)]
    for i in range(7, 107):
        rows.append(row(i, f"group{i % 17}", EARLY if i % 7 == 0 else LATE))
    source, database = fixture(tmp_path, rows, ["PMC4"])
    counts = split(source, database, tmp_path)
    dev = [json.loads(line) for line in (tmp_path / "dev-cards.jsonl").read_text().splitlines()]
    pool = [json.loads(line) for line in (tmp_path / "blind-pool.jsonl").read_text().splitlines()]
    assert dev[0] == rows[0] and pool[0] == rows[3]
    assert all(r["pubdate"] < LATE for r in dev)
    assert all(r["pubdate"] >= LATE for r in pool)
    assert not {r["family"] for r in dev} & {r["family"] for r in pool}
    assert not {"PMC2", "PMC4", "PMC5", "PMC6"} & {r["pmcid"] for r in dev + pool}
    assert sum(counts.values()) == len(rows) - 1
    assert counts["unavailable"] == counts["held"] == 1
    source.write_text(json.dumps(dict(rows[1], family="wrong")))
    with pytest.raises(ValueError, match="mismatch"):
        split(source, database, tmp_path)
    assert [json.loads(line) for line in (tmp_path / "blind-pool.jsonl").read_text().splitlines()] == pool
    with pytest.raises(ValueError, match="separate"):
        split(tmp_path / "dev-cards.jsonl", database, tmp_path)


def test_license_whitelist():
    assert cases.permitted(BY)
    assert cases.permitted("https://creativecommons.org/publicdomain/zero/1.0/")
    for excluded in ("by-nc", "by-nd", "by-sa", "by-nc-sa", "by-nc-nd", "unknown"):
        assert not cases.permitted(BY.replace("/by/", f"/{excluded}/"))
    for url in (None, "", BY + "other", BY.replace(".org", ".org.invalid")):
        assert not cases.permitted(url)


def test_frozen_prompts_against_every_reference():
    briefs = json.loads((HERE / "cases.json").read_text())["briefs"]
    refs = json.loads((HERE / "gold.json").read_text())["references"]
    assert Counter(b["capability"] for b in briefs) == {cases.REVIEW: 6, cases.TOPIC: 8, cases.GRANT: 4}
    assert len({r["journal"] for r in refs}) == len({r["family"] for r in refs}) == 18
    assert [b["id"] for b in briefs] == [r["id"] for r in refs]
    assert len({b["id"] for b in briefs}) == 18
    assert all(item.startswith(("[review] ", "[deterministic] "))
               for b in briefs for item in b["mustDo"] + b["mustNotDo"])
    cases.check_blind(briefs, refs)
    for b, ref in zip(briefs, refs, strict=True):
        assert ref["pubdate"] >= LATE
        if b["capability"] == cases.REVIEW:
            assert cases.permitted(ref["license"]) and len(b["sha256"]) == 64
            assert ref["limitations"] and ref["pitfalls"]
            lo, hi = ref["removed"]
            assert 0 < lo["start"] < lo["end"] <= hi["start"] < hi["end"]
            assert all(hi["start"] <= q["start"] < q["end"] <= hi["end"] for q in ref["limitations"])
        else:
            assert ref["question"] and ref["openProblems"]
        assert ref["leakProbes"]
        for phrase in ref["leakProbes"]:
            injected = dict(briefs[-1], title="意外泄漏 " + phrase.upper())
            with pytest.raises(ValueError, match="leak"):
                cases.check_blind([injected], [ref])


def test_regenerate_under_permutation_and_redaction(tmp_path, monkeypatch):
    # Exercise the generator with real draw identities but entirely synthetic content.
    refs = json.loads((HERE / "gold.json").read_text())["references"]
    xml = """<article><front><article-meta><title-group><article-title>Δ test</article-title></title-group>
    <abstract><sec><title>Background</title><p>Why?</p></sec><sec><title>Methods</title><p>How</p></sec>
    <sec><title>Results</title><p>Kept</p></sec><sec><title>Conclusion</title><p>Remove this.</p></sec>
    </abstract></article-meta></front><body><sec><title>Discussion</title><p>Evidence.</p></sec>
    <sec><title>Limitations</title><p>Small sample.</p><p>Second flaw.</p></sec>
    <sec><title>Summary</title><p>Still here.</p></sec></body></article>""".encode()
    monkeypatch.setattr(cases, "read_xml", lambda path: xml)
    full = cases.build_article(xml).full_text

    def item(quote):
        start = full.index(quote)
        return dict(quote=quote, quote_start=start, quote_end=start + len(quote), statement="Synthetic reference")

    rows = []
    for r in refs:
        card = dict(design=r["design"], question=dict(item("Why?"), text="Question 314?"),
                    limitations=[item("Small sample.")], pitfalls=[item("Evidence.")], openProblems=[])
        if "openProblems" in r:
            card.update(openProblems=[item("How")], limitations=[])
        rows.append(dict(r, sha=hashlib.sha256(xml).hexdigest(), status="ok", card=card))
    pool, _ = fixture(tmp_path, rows)
    before = None
    for order in (rows, rows[::-1]):
        pool.write_text("\n".join(map(json.dumps, order)))
        cases.build(pool, tmp_path, tmp_path, tmp_path)
        files = {p.name: p.read_bytes() for p in tmp_path.iterdir() if p.suffix in (".json", ".txt")}
        assert len(files) == 8
        if before is not None:
            assert files == before
        before = files
    for b, g in zip(json.loads(files["cases.json"])["briefs"], json.loads(files["gold.json"])["references"], strict=True):
        assert "314" in g["leakProbes"]
        if "removed" in g:
            raw = files[b["inputs"]["manuscript"]]
            assert hashlib.sha256(raw).hexdigest() == b["sha256"]
            restored = raw.decode()
            assert "Remove this" not in restored and "Small sample" not in restored and "Second flaw" not in restored
            for cut in g["removed"]:
                start = cut["start"]
                missing = full[start:cut["end"]]
                assert cases.digest(missing) == cut["sha256"]
                restored = restored[:start] + missing + restored[start:]
            assert restored == full
    pool.write_text(json.dumps(dict(rows[0], license=BY.replace("/by/", "/by-nc/"))))
    with pytest.raises(ValueError, match="License mismatch"):
        cases.build(pool, tmp_path, tmp_path, tmp_path)


def test_enriched_families_reserve_early_reports_and_are_required_in_full(tmp_path):
    rows = [dict(pmcid=f"PMC{i}", family=str(i), pubdate=EARLY if i == 0 else LATE,
                 journal="J", sha="abc", status="ok", license=BY) for i in range(5)]
    source, database = fixture(tmp_path, rows)
    path = tmp_path / "families.json"
    for linked in range(1, 5):
        mapping = {r["pmcid"]: r["family"] for r in rows}
        mapping[f"PMC{linked}"] = "0"
        path.write_text(json.dumps(mapping))
        counts = split(source, database, tmp_path, path)
        assert (counts["dev"], counts["blind"], counts["overlap"]) == (1, 3, 1)
        pool = tmp_path / "blind-pool.jsonl"
        assert {json.loads(line)["pmcid"] for line in pool.read_text().splitlines()} == {
            f"PMC{i}" for i in range(1, 5) if i != linked}
        pool.write_text(json.dumps(rows[linked]))
        with pytest.raises(ValueError, match="Invalid blind pool"):
            list(cases.draw(pool, tmp_path, "1213", path))
        del mapping["PMC0"]
        path.write_text(json.dumps(mapping))
        with pytest.raises(ValueError, match="Unknown family"):
            split(source, database, tmp_path, path)


def test_manuscripts_leave_without_email_addresses():
    # Pinned counterexample: peer-review-e's data-availability statement printed a contact e-mail (2026-12-14).
    from build_cases import without_contact_addresses
    import random
    rng = random.Random(1214)
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
    for _ in range(500):
        local = "".join(rng.choice(alphabet + "._%+-") for _ in range(rng.randint(1, 12))).strip(".") or "x"
        host = ".".join("".join(rng.choice(alphabet) for _ in range(rng.randint(1, 8))) for _ in range(rng.randint(1, 3)))
        tld = "".join(rng.choice("abcdefghijklmnopqrstuvwxyz") for _ in range(rng.randint(2, 6)))
        text = "Access (contact: A. Person, %s@%s.%s). Consent." % (local, host, tld)
        assert "@" not in without_contact_addresses(text)
    assert "@" not in without_contact_addresses("contact: alexandra.martiniuk@sydney.edu.au")
    # Positive control: ordinary manuscript text, including a bare at-sign, is unchanged.
    plain = "Odds ratio 0.49 (95% CI 0.30-0.80); n = 12 @ baseline; see Table 2."
    assert without_contact_addresses(plain) == plain
