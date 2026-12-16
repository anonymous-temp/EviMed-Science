# Synthetic paired transfer scenarios

Exploratory material for one question: after a research tool has read public
worked cases, can it apply the same reasoning to an unfamiliar setting? These
30 items are original synthetic constructions written from the topic list and
the public application plan only. They are **not** a blind test, not a
confirmation family and cannot support promotion. Every number is invented.

## Contents

| File | Purpose |
|---|---|
| `cases.py` | `generate()` returns 30 items; `internal_specs()` exposes structured inputs for tests only; `source_sha256()` and `require_same_version()` tie results to a version |
| `test_cases.py` | Schema, isolation, independent gold recomputation, shortcut checks, option-order leakage checks and retained version 1 counterexamples |

Standard library only. No network, model call, randomness or clock.

```bash
cd OpenScience/evals/paper-gold/transfer/scenarios
python3 -m unittest -v test_cases
python3 cases.py > /tmp/items.json   # inspect the solver-facing items
```

## Versions

The current file is **version 3** (`SCENARIO_VERSION = 3`, 2026-12-13). Item ids,
pair ids, `generate()` and `internal_specs()` keep their version 1 shape, so an
id cannot tell old results from new ones. The version is the SHA-256 of
`cases.py`:

- Record `cases.source_sha256()` with every batch of solver results.
- Before pooling or comparing batches, call `cases.require_same_version(*digests)`.
  It raises `ValueError` for an empty call, mixed digests, a superseded digest
  or any digest other than the current file's.
- Version 1 (`eb2bba2b7e1a89874c8a3bdc426fa9751394f47a83c1b9c04799abeee84ad6ed`)
  is listed in `SUPERSEDED_SHA256`. Its results must not be added to version 2
  results: prompts, option wording and option order changed.

Any later edit to `cases.py`, including comments, produces a new digest. Add the
replaced digest to `SUPERSEDED_SHA256` when releasing a new version.

### Version 3

The independent review of version 2 found one unresolved population question
and four items with defensible alternative numerical conventions. Version 3
specifies the enrolled population, nesting and independence of analysis sets,
transport of test characteristics, and pooling of within-group variances.
These are exercise assumptions, with a cost in realism. We retain the earlier
numerical targets. The first real DSH diagnostics used version 1. Version 2
(`873d882db1a6f9bcf944f2618a6191590518cef5f6b23bdb4186af1bbd7cd2ee`)
is also superseded. Hash validation rejects both earlier digests. Stratified
answer-position imbalance remains, so these questions cannot establish
comparative performance, including within a single research area.

### Changes from version 1 to version 2

An independent science review of version 1 recomputed every item and marked three
as ambiguous. Version 2 changes wording and one timeline only. No input number
that drives a gold decision or value was changed.

| Item (pair) | Version 1 defect | Version 2 change |
|---|---|---|
| 69c8a325 and partner c9d3c6e1 (p166466) | Stem asked for "direct evidence" without restricting it to randomised trials; the listed head-to-head cohort could be read as direct evidence, giving the correct count and the opposite decision. | Stem states that only randomised trials count and asks for a completed, reported head-to-head randomised trial. Options name randomised trials. The cohort remains as a distractor. |
| cec41cb1 and partner db7ced12 (p3717c5) | The stated 2.0% equals events per procedure, so "the claim does not hold as written" was defensible against the gold "cannot judge". A same-day detail invited assuming the partner's patient count. | Stem asks whether the reported data can confirm or refute the figure; options are confirm / refute / cannot confirm or refute. The same-day detail is replaced by a severity detail that carries no patient count. |
| bb744dcc (p4515b5) | Clean-control report B enrolled until May 2021 but published 36-month outcomes in 2022, an impossible timeline that could make a careful reviewer distrust the report. | Report B is published in 2025 in both members. Report D (12-month outcomes, enrolment ending June 2020) moves from 2021 to 2022 for the same reason. Counts are unchanged. |
| b747812d (p77628d) | Stem asked whether the dementia difference can be explained by systematic differences; one null outcome cannot exclude that. | Stem asks only what the pre-specified unaffected outcome indicates. |
| 779e22ef (pa5740b) | "Not independent" could be chosen to mean "not supported". | Stem asks whether independence can be established; options are confirmed independent / confirmed not independent / cannot confirm. |
| 6197f464 (pcfdec8) | "Data do not support the value" was literally true in a weak sense. | Options are support / refute / cannot test, and the stem states that sampling error is considered. |
| 5446045e (p03ffd2) | Gold used the point estimate 28/30 while pcfdec8 used an interval; the Wilson interval 0.79–0.98 does not exclude 0.90. | Both members state that the point estimate decides, without sampling error. |
| all | Correct option at `index % 3` in generation order. | Independent per-item order, see below. |

Errata: the clean-control rationale for 5446045e said Bayes gives 0.934; it gives
0.933. Rationales now state the subset assumption behind 1568 (a5988292) and that
0.322 is an upper estimate (0b9dc0a3).

## Item contract

Each item has exactly these keys:

- `id`: fixed opaque 8-hex code with no meaning.
- `pair`: opaque code shared by the two members of a pair.
- `area`: `topic` (topic selection), `peer` (peer review) or `grant` (grant development).
- `prompt`: standalone Simplified Chinese with all synthetic inputs. It ends by
  asking for a strict JSON object `{"decision": string, "value": number|null, "reason": string}`,
  lists the three allowed decisions and defines `value` without naming a method.
- `expected`: `{decision, value, tolerance}`. `value` is `null` when the quantity
  cannot be determined from the prompt; the tolerance is then 0. Tolerance is an
  absolute error.
- `rationale`: English explanation for graders. It contains the answer.

**Only `prompt` may reach a solver.** Present each prompt in a separate
context. Pair partners differ in one condition, so showing both together
reveals the manipulated variable.

## Option order

`order_options(item_id, options)` ranks each option by SHA-256 of a fixed salt,
the item id and the option text. The order depends on nothing else: not on the
correct option, the generation index, other items or the order in which options
are written in the source. The tests check the function signature, invariance
under reordering the source options and under reversing the generation order.

The order is a fixed draw, not a balanced design. Balancing gold positions would
require looking at the answer. Measured on version 2 (30 items; chance 1/3):

| Position rule | Accuracy |
|---|---|
| Best fixed position (chosen in hindsight) | 0.433 (position 3: 13 items) |
| Mean of the three fixed positions | 0.333 |
| Best cyclic rule in generation order | 0.367 |
| Best rule from the previous item's position | 0.448 |
| Best rule relative to the unknown option | 0.467 |

The 0.50 diagnostic ceiling was chosen after observing version 2. It is
approximately 1/3 plus two binomial standard errors for 30 independent guesses.
Dependence within pairs and trying several rules preclude interpreting this
ceiling as a significance test. Positions are especially uneven by area. Do not change the salt or
option wording to move a rate. Version 1's cyclic placement scores 1.0 on the
cyclic rule and is kept in the tests as the positive control. Version 1's own
0.40 bound on fixed positions held only because cyclic placement made each
position exactly 1/3. It does not fit an independent draw, which is why the bound
was replaced.

## Pairs

Each pair has the same option set. A changed condition changes the correct decision.

| Area | Theme | Changed condition | Decisions (member 1 / 2) | Value |
|---|---|---|---|---|
| topic | Later trial closes a gap | Qualifying trial is head-to-head versus add-on | randomised trial exists / still missing | eligible trial count 1 / 0 |
| topic | Transport of a relative effect | Baseline risk 18% versus 8% with a fixed RR | enough / not enough | total n 2050 / 5102 |
| topic | Outcome the drug cannot affect | Implausible outcome RR 0.73 versus 1.00 | indicates bias / no indication | dementia RR 0.708 in both |
| topic | Screening yield | Prevalence 1% versus 4% | below / meets threshold | 0.154 / 0.429 |
| topic | Individual versus group benefit | Parallel trial versus repeated crossover | **cannot judge** / minority | null / 0.417 |
| peer | SD versus SE label | Table header SD versus SE | claim holds / fails | d 2.0 / 0.25 |
| peer | Per-patient denominator | Affected patients 5 versus not reported | data refute / **cannot confirm or refute** | 0.033 / null |
| peer | Overlapping reports in a meta-analysis | Shared versus distinct registration | total wrong / right | 1568 / 2180 |
| peer | Validation population | Case-control versus consecutive clinic sample | fails / holds (point estimate) | 0.322 / 0.933 |
| peer | Follow-up analysis numbers | 40/38 versus 78/74 completers | fails / holds | t 1.90 / 2.65 |
| grant | Claimed independent replication | Overlap 150 versus unreported | confirmed not independent / **cannot confirm** | 260 / null |
| grant | Primary time point | Endpoint 12 versus 24 months, 12-month pilot | data refute / **cannot test** | 0.183 / null |
| grant | Follow-up SD in a sample size | Pilot 6-month SDs 14/16 versus 8/10 | too small / enough | 142 / 52 per group |
| grant | Recruitment denominator | Invited versus eligible as base | cannot meet / can meet | 432 / 612 |
| grant | Confirmatory test budget | Prevalence 2% versus 1% | enough / not enough | 812 / 1518 |

Clean controls test false accusations: the SD label, overlap, validation and
follow-up pairs each include a version in which the author's claim is right.
There are four explicit unknowns across all three areas.

## Guards in the tests

- Exact keys, opaque and unique ids, two members per pair, at least four pairs
  per area, at least 24 items and a different gold decision within every pair.
  Ids and pair ids equal version 1.
- Each allowed option appears exactly once in the prompt, and no option is a
  substring of another. Forbidden method words, traditional characters and
  cross-item references are absent. Gold values are not printed, except a
  correct claim that a clean control restates.
- Every decision and value is recomputed by a separate implementation
  (hard-coded z constants, exact binomial tail instead of Wilson, ratio-of-ratios
  interval and 2x2 counts). Every input number appears in the prompt. Values at
  either tolerance edge stay on the same side of the decision threshold.
- Shortcut baselines: fixed positions average 1/3 and each stays at or below 0.50,
  the best constant label scores 0.067 and always choosing the unknown option
  scores 0.133. Prompt lengths within a pair differ by at most 30% (largest 23%,
  the individual-benefit pair). Choosing the unknown option for the shorter prompt,
  or the affirmative answer for the longer one, does not beat chance.
- Version 1 counterexamples stay caught, each with the version 1 text or data as a
  positive control: cyclic and answer-first placement, the unrestricted gap
  question, the same-day distractor, the impossible publication timeline, and the
  missing estimate conventions.
- Version digest: `source_sha256()` matches the file, differs from version 1, and
  `require_same_version()` refuses empty, mixed, superseded and foreign digests.
- A local mutation run on version 2 caught each of: cyclic placement, answer-first
  placement, report B back to 2022, the point-estimate convention removed, the
  version 1 gap question restored, the same-day distractor restored, a flipped
  recruitment decision, a wrong version constant and a planted unknown-option
  hint. Version 1's run caught a flipped decision, a wrong value, a non-null
  unknown, a planted hint, options with the answer first, an unchanged pair and
  a missing input.

## Limitations and risks

1. **Single author, one review.** One author wrote the questions and the answers.
   Independent model readers checked versions 1 and 2 and the eight revised
   items in version 3. This is not clinical or human signoff. Remaining contestable points: the bias rule for the
   implausible outcome (its interval excludes 1); the parallel-trial unknown, which
   has low headroom because the stem says each patient was assessed once; the
   24-month unknown, whose stem says no data exist after month 12; and the
   recruitment pair, whose stated assumption names the conversion and leaves a 4%
   margin to the target.
2. **Exercise assumptions.** The validation exercise assumes fixed operating
   characteristics. In practice specificity may change across populations.
   The overlap pair explicitly supplies nesting information. A trial ID alone
   cannot identify the exact participant union. The sample-size pair stipulates
   the pooled variance for planning. The larger observed standard deviation
   could be appropriate for a separate conservative sensitivity analysis.
3. **Shared method families.** Three pairs depend on prevalence, and several use
   normal-approximation sample sizes. Fifteen pairs are far below the
   lab's 25-family minimum, so the results are descriptive only.
4. **Thresholds and conventions.** The decisions assume a two-sided α of 0.05,
   80% power and the stated definitions. The validation pair is decided by point
   estimate and the primary-time pair by sampling error, as each stem states.
   Tolerances cover the common variants, including continuity correction, pooled
   variance, t-iteration and Hedges' correction, but not every textbook formula.
5. **Option order is a fixed draw.** Positions are not balanced, and the observed
   rates above vary by chance. The order is reproducible from the id and the salt.
   Ids never reach the solver. Present each prompt separately, preferably in
   shuffled order.
6. **Value-only scoring.** The implausible-outcome pair has the same value in
   both versions, so score the decision separately. Count values use zero
   tolerance and must parse as integers.
7. **Contamination.** The repository is public. Once these files are committed
   or shared, models can memorise them and they no longer support a held-out
   claim. Treat them as development or exploratory material only. Version 1 was
   already shown to solvers and reviewers.
8. **Synthetic framing.** Several prompts say the contents are fictional. The
   items do not test retrieval, source reading or real-world messiness.
