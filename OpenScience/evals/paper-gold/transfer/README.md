# Blind method transfer (`paper-gold/transfer/`)

Builds and checks the inputs of the week-3 transfer test in
`outputs/research-review-20261212/learning-review/NEXT-EXPERIMENT.md`: the same anonymised items for every arm, with only the
intervention changing between arms.

| Arm | Runner | Intervention |
| --- | --- | --- |
| A | `--arm A` | Native DSH control. This is the runner's existing native arm. |
| B | `--arm B` | Current EviMed tree. |
| C | `--arm B` | B plus the development method excerpts a curator matched to the item. |
| D | `--arm B` | B plus the validated method cards a curator matched to the item. |
| S (optional) | `--arm B` | C's excerpts moved onto an item of another independence group. It separates relevance from extra context. |

This module runs no agent, model, network call or router. Each arm is a `--suite` directory for the existing
`evals/general-tasks/runner/run.mjs`. C, D and S deliver their material through the runner's existing `seed_methods` channel
(`POST /api/methods`, one throwaway account per cell). The three arms use the same channel and the same seven-section method
template. Only the content differs: D gets the curator's structured card and C gets the excerpt verbatim. Scoring, adjudication and
statistics stay with their owners. The build emits the independence groups that `rsi-campaigns/statistics.py` registers.
The module uses only the Python standard library. The 59-test suite peaks at 53 MB RSS.

```bash
# from OpenScience
python3 -I evals/paper-gold/transfer/transfer.py build    --manifest M.json --out DIR [--as-of YYYY-MM-DD] [--arms A,B,C,D[,S]] [--replace]
python3 -I evals/paper-gold/transfer/transfer.py validate --build DIR
python3 -I evals/paper-gold/transfer/transfer.py delivery --build DIR --runs RUNS_ROOT     # after the runs
python3 -B -m unittest discover -s evals/paper-gold/transfer -p 'test_*.py'
```

Exit codes: 0 means built, unchanged or valid. 3 means refused or invalid, and the JSON list of issues goes to stdout. A refused
build writes nothing. Rebuilding the same inputs (manifest bytes, every input and side-file digest, as-of date, arms and tool
digest) returns `unchanged`. A different build in the same directory needs `--replace`. The tool never writes into a non-empty
directory that is not one of its own builds. Builds are staged and then renamed, so a crash leaves no partial build.

## Input contract (for the controller)

One JSON manifest, `schema: "transfer-blind-manifest/1"`. Every path in it is relative to the manifest's directory and cannot
leave that directory. `examples/synthetic/manifest.json` is a complete working example.

| Field | Meaning |
| --- | --- |
| `mode` | `"real"` or `"synthetic"`. A build is one or the other throughout. A real build takes no reference marked `synthetic` and no `synthetic-original` licence. |
| `round`, `salt`, `asOf` | `round` names the round whose exposure ledger applies. `salt` (at least 12 characters) keys every opaque code. `asOf` is the date that freshness and review dates are checked against (`--as-of` overrides it). |
| `policy` | Optional overrides of `DEFAULT_POLICY` in `transfer.py`: permitted licences for items and for excerpts, maximum retraction-check age (30 days), excerpt length, input size, timeout, and the shortest answer, surname or title that can be checked. The build records the policy it applied in `sealed/report.json`. |
| `exposureFiles`, `exposure` | Required, at least one. These list what this round has already shown or used. Accepted forms are `transfer-exposure/1` (`{round, entries: [{identifiers: ["doi:…", "pmid:…", "nct:…"], titles: […]}]}`, with a round that must match) and `paper-replication-registration/1` (`replication/registration.json`: every role key counts as exposed). |
| `sourceChecks` | Optional `paper-replication-source-checks/1` files (`replication/check_sources.py`). A worse status recorded there overrides a reference's own claim. |
| `references[]` | `{id, role: development\|blind, researchFamily, identifiers: {doi, pmid, pmcid, <kind>: value or list}, overlapIds: ["trial:…", "cohort:…", "registry:…"], title, authors[] (or authorsNone: true), source: {name, retrieved, version}, license: {id, supplement?}, retraction: {status, checkedAt, via}, corrections?: {reconciled, versionReconciled}, synthetic?}` |
| `cards[]` | `{id, version (integer), author, validation: {status: "validated", validatedVersion, reviewers[], validatedAt}, sourceLocations: [{ref, location}], title, summary, scope, dataRequirements, contraindications, alternatives, computation, uncertainty, positiveControl, counterexample, permittedUse}` |
| `excerpts[]` | `{id, ref, location, scope, text (≤ 1,200 characters), permittedUse, review: {status: "approved", reviewer, reviewedAt}}` |
| `items[]` | `{id, reference (a blind reference), family (the task family, one rsi registration each), kind: reproduce\|transfer, prompt (as the person would write it), inputs: [{path, name?, fromSupplement?, answersMayAppear?: [answer name]}], timeoutMin?, review, key: {review, answers: [{name, value, decimals}], admissibleMethods[], methodCodes[], evaluationSpecs[], forbiddenHints[]}, match: {cards: ["card-id@version"], excerpts: ["excerpt-id"]}}` |

The curator chooses the matching (`match`) and freezes it before the run. The tool checks it and never infers it from text.

## What is refused

| Check | Refused when |
| --- | --- |
| Source | `source.name`, `retrieved` or `version` is missing, an identifier is missing or malformed, or the title is missing. |
| Licence | A blind article, or a supplement used as input (`fromSupplement`), is not in `policy.itemLicenses`. An excerpt's source is not in `policy.excerptLicenses`. |
| Retraction and correction | The status is missing or `unknown` (`retraction_unchecked`). The source is retracted, withdrawn or under an expression of concern. A correction or new version is not reconciled. The check is older than `maxCheckAgeDays` or dated after as-of. A source-checks file records a worse status. |
| Method cards | The status is not `validated`, `validatedVersion` differs from `version`, the author is among the reviewers, a section is missing, a source is not a development reference, or an item pins a different version (`card@N`). |
| Review | An item, answer key or excerpt lacks an approval with a named reviewer. An item has no reference, no key, no answer or no admissible methods. A `transfer` item has no hint list, because an empty list would check nothing. |
| Real non-empty sample | No items, an item without inputs, an empty file, a CSV/TSV with no data row, or an empty JSON document. Formats that cannot be scanned for leakage (PDF, images) are refused (`input_unscannable`). Only text, CSV, TSV, Markdown, JSON, XLSX and DOCX are accepted. |
| Isolation | References are joined into one group when they share a research family or any identifier or overlap identifier (trial, cohort, registry, DOI, PMID or PMCID). A group with both development and blind references is refused. A blind reference is refused when anything in its group, including a near-duplicate report, appears in the exposure ledger by identifier or by normalised title. |
| Leakage | The text a solver can see (prompt, input file names and contents, and each seeded method as delivered to that item) is scanned for every reference's identifiers, blind titles, blind author names, manifest ids, curator method codes and evaluation specs. Prompts and inputs are also scanned for the item's forbidden hints. All three are scanned for any number printed at least as precisely as an answer that rounds to that answer. Method material may name methods because that is the intervention. Author names inside the supplied data belong to the input and are allowed there. They are refused in the prompt and in seeded material. |

Checks that cannot decide are recorded in `sealed/report.json` under `unchecked` and do not count as passes. Examples are an answer
with fewer than three significant digits, a surname shorter than four letters (checked only as a full name), a token shorter than
four characters, and an answer the curator allowed in an input.

## Output

```text
DIR/BUILD.json                      digests of every file, mode, synthetic, promotionEligible: false, claims: []
DIR/suites/arm-<6 hex>/cases.json   runner suite; ids T<8 hex>, kind "general", family "transfer", identical across arms except seed_methods
DIR/suites/arm-<6 hex>/fixtures/    byte-identical across arms (hard links where possible)
DIR/suites/arm-<6 hex>/seeds/       C/D/S only: {methods: [{skill: SKILL.md}]}, accepted by the method store's validateMethodSkill
DIR/sealed/key.json                 item code → reference, research family, group, answers, methods, hints, seeds per arm; secrets for re-scans
DIR/sealed/arms.json                arm code → label, runner arm, distinct pgPort and dataDir
DIR/sealed/groups.json              per task family: rsi groups [{id, family, failure_slice}], G, largest group share, directional (< 25)
DIR/sealed/report.json              checks, coverage, seed size per arm, unchecked items, applied policy
```

Solvers must see only `suites/`. `sealed/` belongs to the controller and the adjudicators. Arm codes are opaque, so records can be
adjudicated without arm labels. Seed paths in `cases.json` are absolute, so `validate` fails if the build is moved.

Run one arm at a time. One kernel slot fits this box. Use the `pgPort` and `dataDir` from `sealed/arms.json`, so arms share no
database, workspace or cache:

```bash
node evals/general-tasks/runner/run.mjs --tree <OpenScience checkout> --arm <runnerArm> --suite DIR/suites/<arm code> \
  --out RUNS_ROOT/<arm code> --pg-port <pgPort> --data-dir <dataDir> --no-judge
```

The runner leaves one record per cell for blinded adjudication. `delivery` checks the cell, complete turn, frozen prompt
including the runner's attachment line, and each upload's target, digest and success status. It credits an intervention
only when the seed count matches, every assigned method was loaded and no other experimental method appeared. Controls
must remain free of interventions. A missing record, infrastructure error, changed input, partial load or other delivery
failure sets `complete` to false and exits 3. Report these losses by arm. Keep the frozen denominator and withhold a paired
claim until delivery is verified. An undelivered intervention tells us nothing about the method's quality.

## Compatibility adaptations

- **`kind: "general"`.** `run.mjs` keeps only general cases under `--arm A`, so transfer items use that kind to run in the native
  arm. `test_runner_plans_every_item_in_every_arm…` calls the runner's own `buildPlan` to probe this. Remove the adaptation when
  the runner takes a suite-level arm filter.
- **Seed template.** The method store validates every write (`learningService.mjs` → `validateMethodSkill`, provenance required):
  a `metadata` map plus the sections Purpose, When to Use, Inputs, Workflow, Verification, Constraints and Output. The excerpt
  arm fills the sections it has no text for with the fixed sentence "Not stated in the excerpt." The same test runs the real
  parser and validator on every seed.
- **Group floor.** `RSI_MINIMUM_GROUPS = 25` mirrors `PROCEDURE['minimum_slice_groups']`, which a test reads from
  `rsi-campaigns/statistics.py`. A family below 25 groups is marked `directional`.

## Limits

- A build proves inputs only. It is never a result, a comparison or a promotion. A synthetic build cannot claim anything:
  `promotionEligible` is false and `claims` is empty for every build. Comparative claims come from the registered rsi procedure.
- The leak scan matches exact identities and numbers. It does not detect paraphrases of a title, a method described without its
  name, or answers written as percentages or fractions. The forbidden-hint list and the reviews remain the curator's
  responsibility. PDF and image inputs are refused rather than trusted.
- The leakage scan and the S shuffle run only after every structural check passes. A refusal can therefore list source or
  review issues first and leakage issues on the next attempt.
- Whether a seeded candidate method mounts with learning off is a property of the tree under test. `delivery` measures it from
  `methodsLoaded` and does not assume it.
- On 2026-12-13 the blind protocol ran its synthetic example and refusal controls only.
  All model calls that day for the exercises below were separate development diagnostics.

## Development diagnostics outside the blind protocol

The [paired diagnostic](development.md) uses openly constructed problems and
public, already exposed readings. Its input schema and arm labels are local to
that exercise. Never merge its observations with the blind suites above. The
separate [source index](retrieval.md) and [scenario bank](scenarios/README.md)
have no production imports or publication path.
