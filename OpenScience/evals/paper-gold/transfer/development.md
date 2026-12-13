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
