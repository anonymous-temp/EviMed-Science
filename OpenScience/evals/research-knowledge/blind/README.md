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
