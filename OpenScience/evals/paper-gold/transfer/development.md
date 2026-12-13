# Testing whether a reading changes an answer

These checks diagnose three independent failure modes. The source collection
might lack a transferable method, search might miss it, or the model might
ignore a relevant method. An exact number may still come with an unsound
explanation. All data are public development examples or synthetic exercises.
No test in this folder grants approval for a method, a clinical claim or a
change to the product. Public examples are ineligible for future blind use.

## Reproduce without calling a model

Run from OpenScience. The full original-article checks use the separate,
untracked development snapshot. Synthetic tests work without that snapshot.

```sh
python3 -B -m unittest discover -s evals/paper-gold/transfer -p 'test_*.py'
node --test evals/general-tasks/tests/runner.test.mjs
python3 -B evals/paper-gold/transfer/overlap.py --a 48 9 --b 52 11 --population 56
```

The last command uses made-up inputs. Two reports sample one control arm
of 56 people. Report A has 48 people with 9 events, B has 52 with 11.
At least 44 controls must occur in both reports. At most four controls in
A can be outside B. At least five events must therefore be shared. The union
contains 52 to 56 people and 11 to 15 event participants. The output gives
one allocation of counts at each endpoint. The ranges are marginal. Their
Cartesian product contains impossible combinations. For example, 52 people
and 15 event participants cannot occur together here. Add `--union-people 52`
to condition on the reported union. Exactly 11 event participants are then
possible. A fixed size intersects all supplied constraints.

Use `--shared MIN MAX` for limits on the intersection and `--shared-events`
for limits on common event participants. Use `--population-events` only if the
entire parent cohort was assessed on the same endpoint and time scale.
The reference requires binary person-level outcomes and consistent membership
and outcome ascertainment. It cannot combine rates, hazards, repeated events
or incompatible follow-up windows. It does not estimate an intervention effect.
An empty population, invalid counts and an infeasible intersection are errors.
The formula follows by projection of integer event and non-event counts.
Tests independently enumerate individual assignments on small populations.

## Preparing a paired development plan

From this directory use the existing study snapshot with a fixed as-of date.
Supply the snapshot path and a new directory outside Git and the solver's
filesystem. Never mount the registration, source archive or answer key in DSH.

```python
import os
from pathlib import Path
from scenarios.cases import generate, source_sha256
from retrieval import load_index
from paired import prepare, write_plan, load_plan

index = load_index(Path(os.environ["READINGS"]), os.environ["AS_OF"])
path = Path(os.environ["NEW_PLAN"])
pin = write_plan(prepare(generate(), index, pilot=True), path)
plan = load_plan(path, pin)
print(source_sha256(), pin)
```

Save both digests externally before dispatch. A build writes UTF-8 files
in a sibling staging directory. Only a complete registration is renamed
into place. A failed write leaves the destination free for retry. An existing
destination is always refused. Keep one writer per destination. Each arm receives only its own generated suite and seed files.
The four roles are neutral DSH (A), the existing preset (B), two lexical
matches through the ordinary method store (D), and reassigned material through
that store (S). The original fixed salt selects one pair per area. A common
reading can occur in more than half the assignments, making a one-to-one
permutation impossible. S chooses a donor from a different pair with disjoint
reading IDs and nearest combined UTF-8 length. Donor reuse is allowed. Inspect
the resulting coverage and byte counts. An unmatched donor stops the build.
Disjoint IDs alone cannot establish irrelevance.

## Delivery, grading and controls

- Reuse the general-task runner and its native profile, real local method store,
  per-cell disposable accounts, automated dispatch, cost guard and erasure
  path. Disable web access and citation retrieval. A web-off switch cannot
  prove isolation. Test denied reads, network access and a positive control.
  Local denial probes leave residual risk and do not qualify these data as blind.
- The neutral persona must use supported prompt variables. DSH removed the
  working-directory placeholder. Its presence prevented the first kernel
  request in two canceled trials despite accepted dispatch. The kernel now
  supplies the directory in runtime context. Keep the neutral override only
  while the upstream preset carries a domain persona. The test checks both
  rendered preset files and an obsolete-variable counterexample.
- The lab adapter supplies `score(plan, records, mounts=manifest)` with an arm-to-case map.
  Each receipt identifies the underlying runner arm (A or B), case ID and
  model, original and delivered prompt hashes, startup probe, access probe,
  automated dispatch, account cleanup, status and reply. Only the controller
  sees the arm mapping. A lost observer, missing result, bad JSON or failed
  run earns no credit. A single comparable model and complete delivery are
  required to report a complete run. Cost and elapsed time are observations.
- Check the sorted source-method map against `seedHash`. Mount identity uses
  the separately observed `loadedDigests` against `assignedDigests` computed by
  the controller with the production digest function after a PostgreSQL JSONB
  round trip. Raw frontmatter key order differs from stored key order. Matching
  the source hash alone previously hid this distinction. These checks assume a
  trusted controller. Save `planned.assignedDigests` by study arm and item
  ID as a separate manifest before dispatch. Supply this as `mounts` when
  scoring. Never derive the manifest from the returned run record. Identical
  assigned and loaded digests on a receipt alone cannot pass. An independent
  audit may regenerate the manifest from the frozen inputs using PostgreSQL
  and bind the archived receipt bytes to that audit. Pin the resulting digest
  outside the record directory. This detects later changes but cannot prove
  authenticity at capture time.
- Delivery, invocation, decision and numerical agreement are separate. Observed
  invocation proves the file was opened. No claim about use follows without
  answer scrutiny. `reviewed_pairs` retains all raw results but omits both
  members from the reviewed subset if a reviewer disputes either item.
  The generated bank must match the reviewed source, including unselected
  items. Frozen historical digests allow separate audits of older versions.
  Each reviewed score reports the source digest, scenario version and whether
  it uses a superseded bank. Results cannot be pooled across these versions.
  `explanation_review` joins only the exact anonymized prompt and response bytes
  reviewed under a separate mapping. Absent replies count as missing, with
  a separate status for zero replies. A supported explanation is a model judgment.
- For relevance, use independent query-only judgments. `retrieval_review.compare`
  reports original and bilingual search, each with and without the answer-format
  suffix. The pinned expansion changes the index only. Returned readings retain
  their original provenance and limits. Report all variants, including losses.
  Distinguish a question without a strict reference from one whose references
  are all excluded today. Both are outside the ranking denominator. No
  reachable direct-source coverage gives a null hit rate. Do not call an empty index
  evidence of absence. Freeze the notices digest for each run and refresh before
  any later use.
- There is no forced retrieval, automatic user-memory write or new prompt rule
  in the product. Remove the development adapter and its paired fixtures when
  the general runner natively accounts for assigned, mounted and opened methods
  and reproduces the failure controls. Retain the original observations offline.

## Capturing one observation

Use `receipt.mjs` inside the offline controller. Before dispatch, call
`await assignment(spec, db)` on the solver-side case and a connection to the
isolated lab PostgreSQL instance. The single parameterized SELECT round-trips
the parsed seed as JSONB without storing it. The production renderer hashes
the returned frontmatter and body. Reject a changed plan pin before dispatch.
The caller supplies the pre-existing budget, isolation and cleanup controls.

Use the general-task runner's `runCell` with automated dispatch and the
methods observer. Pass its result to `receipt(planned, record, observations)`
after cleanup. Supply the underlying runner arm (A or B) and the actual
`automated`, `cleaned`, `protectedRead` and `seamOk` observations. A failed
startup, unverified account erasure or a missing observer cannot pass.
An observed empty list and an absent observer have distinct results. Keep
the plan, per-case output and pin outside the solver mount. Missing cells
remain assigned. A receipt omits account details, raw logs and project paths.
It still contains the synthetic answer and belongs outside Git. This adapter
cannot authorize a run or prove the authenticity of an untrusted controller.

## Paired open answers

The general task runner records what arrived. It cannot determine whether a
calculation is supported by the cited inputs. Keep answer text, rubrics,
assignments and both positive and negative calibration keys in the offline lab.
Give each reader only the anonymized packet. Use distinct sessions without
access to the result key. Compare the two reports with
`adjudication.read_batch` and `reconcile`. Bind the optional third report to
the same answer, prompt, criteria and limits for disputed items only.

The checks reject reversed control keys, repeated assessments even after
reordering, mismatched packets and incomplete rosters. Independently identical
readings may be indistinguishable from a repeated report. Preserve these as
unverified. Separate reports cannot prove independent model lineages. A
matching quote is only a locator. Even one letter might match. A named
omission is a reader assertion. Only independent readers can assess whether
either actually supports the conclusion. Keep both sets of marks, including
control failures. A third label that neither reader assigned stays disputed.

Use `joint_pairs` with all planned identifiers, including those with no usable
answer. Both members need verified delivery, a valid format, a matched result
and supported reasoning. Keep reasons and value scores separate. A missing
response cannot shrink the denominator. No observations yield a null rate.

## Structured checks derived from the source reviews

These functions use curated inputs. They never read an open-ended prompt,
select a tool, assert novelty or suppress an answer. Each can be removed when
the native evaluation library reproduces its counterexamples and controls.
The registration, recruitment and publication checks extend source examples
with reviewer-designed controls. The papers did not validate those extensions.

* `registry_history.registry_history` separates a historical search from a
  current question. A completed-review reconstruction (PMC10087877) and an
  ongoing-study screen (PMC11355732) answer different questions. Supply a
  stable study mapping, namespaced registry IDs, publication dates for versions,
  assessment dates and the protocol's explicit mapping to ongoing, ended or
  unknown. A cutoff includes the whole day. A search date bounds observation
  even when the requested date is later. Versions posted later cannot backfill
  a status at the cutoff. Same-day differences, even differing assessment dates,
  stay unresolved. An optional recency limit also applies to ended trials and
  may undercount them. A recorded status cannot establish current conduct,
  eligibility, coverage of all registries or availability of an outcome.
* `recruitment.recruitment` keeps enrollment per screened person distinct from
  conditional enrollment, consent among invitees and target attainment
  (PMC13723136 and PMC13276347). Supply one nested cohort with distinct people,
  fully specified stage order and no enrollment among the unassessed.
  Confirmed eligibility plus pending assessments bounds the possible denominator.
  A possibly empty denominator is unavailable. The caller must document the
  dated protocol behind each planned rule. The code cannot authenticate timing.
  Retain all rules and departures. Expected enrollment at unchanged screening
  yield is a scenario without a prediction interval. It cannot establish
  feasibility elsewhere.
* `publication_credit.country_credit` compares whole country participation,
  equal fractional country credit and corresponding-author credit on the
  same publications (PMC13809156 and PMC13409890). De-duplicate people before
  supplying one country per corresponding author. Repeated affiliations in a
  country count once. Distinct correspondents from that country count separately.
  Repeated conflicting metadata, including a complete and incomplete version,
  remain excluded from all three definitions. Report exclusions since complete
  records may have different collaboration patterns.
* The clinical matrix check in `../../clinical-methods/claim_context.py`
  distinguishes the time of a relative effect from that of the target baseline.
  In a synthetic six-month to 24-month transfer, checking one matching period
  masked the other disagreement. This check uses harmonized structured fields.
  Equivalent periods written differently can be flagged. Multiple candidates
  need attribution, and an explicit scenario needs review. It cannot verify
  prose or the scientific validity of extrapolation. Remove this comparison
  when the source matrix natively binds both roles and handles ambiguous links.
* `report_window.window_tables` constructs two feasible reporting tables
  when a time cutoff divides an aggregate bucket. In a synthetic exercise,
  both whole-year replacements missed a signal under the specified rule,
  while another feasible allocation met it. The native engine calculates
  each supplied table but cannot identify dates from annual totals.
  Evaluate both witnesses with the same replay method and original threshold.
  The bounds require strictly positive cells, independent placement of every
  unresolved report, and no correction. Shared cases, extra margins or a
  different interval convention require separate analysis. A constant decision
  across the bounds can coexist with an unidentified point estimate. These
  are report counts within an exercise and provide no estimate of incidence.

Run the transfer command above and the clinical controls with
`python3 -B -m pytest -q -p no:cacheprovider evals/clinical-methods`.
No original article, personal data, external service or inference budget is
needed for these new controls.
