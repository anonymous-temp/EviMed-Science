# Blind knowledge-placement cases

Run offline from OpenScience with a fresh private work directory outside Git.
The archive must be the frozen, complete counterpart of the card ledger.

```sh
set -eu
: "${work:?Set work to a private directory outside Git}"
b=evals/research-knowledge/blind
base=../outputs/research-review-20261212/learning-review
k="$base/knowledge-1213"
a="$base/scale"
python3 -B "$b/../families.py" --archive "$a" --out "$work"
python3 -B "$b/split.py" --families "$work/families.json" --cards "$k/cards/cards.jsonl" --database "$a/archive.db" --out "$work"
python3 -B "$b/build_cases.py" --pool "$work/blind-pool.jsonl" --archive "$a" --seed 1213 \
  --families "$work/families.json" --out "$work" --manuscripts "$work/blind-manuscripts"
cmp "$work/cases.json" "$b/cases.json" && cmp "$work/gold.json" "$b/gold.json"
python3 -B -m pytest -p no:cacheprovider "$b"
```

Only consume completed runs. After interruption rerun the build and draw commands with the
same frozen inputs. The last record per PMCID wins. Only verified `ok` rows
outside holds enter either file. Every pre-July 2026 family is reserved, even
if extraction failed. Later reports from those families are excluded. The
freeze yielded 11,976 development cards and 1,087 blind cards, with ten
overlaps excluded and ten unavailable. Pool files retain the original family
for archive validation. Both commands apply the same map after verification.
The legacy archive-only split had 1,089 blind cards. The enriched split
reproduced all 18 cases and the six manuscripts at seed 1213.

Process the ordered design slots in `STRATA` (review, topic, grant). Within
each take the first eligible PMCID ordered by SHA-256 of UTF-8 `1213:PMCID`,
skipping used journals and families. All need a question. Topic and grant
need open problems. Two topic candidates lacked a human study population
(see `EXCLUDED`). Review needs CC BY or CC0, pitfalls, one structured abstract
with a distinct conclusion and one Limitations section covering every card
limitation. These constraints favor certain reporting formats. Prompts and
literal probes are hand-authored for this draw. A new draw needs new readings.

For the candidate rebuild all objects, aliases and the bundle from
`dev-cards.jsonl` alone. Pass `--families "$work/families.json" --archive "$a"` to condense.
Keep the full production bundle separate. Give each
solver only its title, inputs and matching SHA-256-checked manuscript. Isolate
the generator, manifests, gold, archive and later literature from both arms.
A date split cannot establish what the underlying model already knows.

Gold stores paraphrases and zero-based half-open Unicode ranges in
`article.build_article(xml).full_text`. Verify the XML SHA-256 against `sha`.
Each `removed` range retrieves the exact omitted text including its heading.
Verify its UTF-8 hash and delete both ranges in reverse order without trimming
to reproduce the manuscript. The complete structured conclusion is removed
even when it spans several sentences. Keep article text outside Git.

An independent reviewer records evidence locations and per-item decisions
for both arms. Link presence is mechanical. Source support, scientific fit
and whether an omitted weakness was observable require judgment. Treat a later
publication as one example among potentially valid proposals.

## Running the paired acceptance

Use Node 22 and a private, operator-owned directory outside Git. The
following commands are for the campaign operator. Prepare can run offline.

```sh
umask 077
python3 -B "$b/prepare.py" "$work/prepared"
BLIND_CONCURRENCY=3 "$b/run.sh" control "$control_base" "$work"
BLIND_CONCURRENCY=3 "$b/run.sh" candidate "$candidate_base" "$work"
python3 -B "$b/pack.py" "$work" candidate control --seed 1213
python3 -B "$b/score.py" "$work/filled-reviews.json" "$work/review-key/key.json"
```

Set `BLIND_MANUSCRIPT_CLEARANCE` to a private JSON file mapping case IDs to
the exact SHA-256 digests of manuscripts manually reviewed and cleared of
personal details for external submission. Cases without that clearance are
logged and skipped. The builder removes e-mail addresses from every
manuscript (the first freeze of `peer-review-e` printed a data-availability
contact address; it was rebuilt on 2026-12-14 and only its hash changed).
Review each manuscript for other personal details before clearing it. Optional case IDs after
`"$work"` select a subset. Use the same eligible IDs in both arms.

The cap is per invocation. Run arms serially to keep their combined cap at
three. The launcher checks UTC before each new driver starts and stops
launching during weekday 01:00–04:00 and 06:00–10:00 UTC. Its waiting cases
can be picked up by rerunning the command at the next allowed time. The arm
base URL is pinned to its first invocation. Each attempt has a private log
under `runs/<arm>/<case>/attempt-*/` and one completion line goes to
`<arm>.log`. The driver allows 90 minutes to observe each run.

Resume skips every recorded terminal outcome, including a failure or
cancellation. An earlier pending outcome or missing record permits a new
attempt in a fresh account. A normal timeout goes through the driver's
cancellation and account deletion. SIGINT, SIGTERM and SIGHUP stop new
launches and give active drivers time for that cleanup. After an abrupt
machine or process loss, inspect the prior attempt's log and confirm
account cleanup before spending on unfinished cases. Driver exit 4 means
account deletion failed and needs operator attention. Keep logs, raw run
records and snapshots private.

Share only `review-packet/` with the independent reviewer. The packet
contains the prompt inputs, case rubric, source ranges in the gold
reference, and X/Y answer files and captured deliverables. Copy
`review-template.json` to `filled-reviews.json`. Record true for an item
that passed, including a `mustNotDo` behavior the response avoided.
Use an empty list when an arm has no critical errors and cite evidence in
the rationale. A missing transcript is unknown. An empty messages array
is an observed empty answer. A terminal failed or canceled run remains
reviewable if evidence is available.

Freeze the rubric judgments before consulting `review-key/key.json`.
The operator can then copy its `knowledgeToolUsed` values into the review.
True means the trace recorded a call, even if the call failed. False
requires a complete trace. Null means the trace was unavailable or
incomplete without a recorded call. The score uses the tool observations
in the key directly. A missing terminal pair or untouched review is
listed as excluded. A partly filled rubric raises an error.

A pair first favors the arm without critical errors, then the arm with
more rubric items passed. Equal results tie. Wins refer to the first
arm supplied to `pack.py`. The two-sided exact sign test uses only
non-tied pairs. Per-capability rows with no scored pairs have a null
p-value. Inspect any partial or unscored cases before drawing conclusions.
