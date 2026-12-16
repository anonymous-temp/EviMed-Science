# EviMed Science

Build a capable general assistant and a professional evidence-based medicine layer.
Keep native DeepSeek Harness (DSH) capabilities intact. DSH supplies the extension
points and EviMed plugs into them. A medical enhancement must justify its cost
without making writing, files, spreadsheets, code or ordinary conversation worse.

## Where to work

- Read `OpenScience/AGENTS.md` before product work. This is the hosted SaaS. Run
  its commands from `OpenScience/`. The root has no build.
- `项目代码/` contains tracked Python specialists, service-kit, the knowledge
  source plugin and the virtual research engine. Read the target's own README,
  AGENTS.md or CLAUDE.md first. The `文献剂量分析` directory is bibliometrics.
- `接口文档/` contains API specifications. The five legacy Java services are
  archived and untracked. Do not build, extend or synchronize them.
- Keep local data, uploads, secrets, runtime state, reference snapshots, logs
  and audit outputs outside commits. Never print keys or private run contents.
- The workspace root is one Git repository. Use its GitHub main as the integration
  base, preserve existing work and commit from the root. Code, project files,
  comments and commits are in English. Product UI is Simplified Chinese.
  Discuss in the user's language. Keep root AGENTS.md and CLAUDE.md identical.

## How to decide

Start from the user's intended result, constraints and observable acceptance
criteria. Choose the implementation. Test assumptions, investigate causes and
try another approach when a fix does not hold. Prefer subtraction and existing
upstream features. Keep focused changes independently testable and reversible.

1. Native is the control. Reuse the upstream tool, plugin, skill or mature library.
   Document every compatibility adaptation, its probe and removal condition.
   Do not duplicate the agent loop, composer, routing or runtime management.
2. A general request needs no medical workflow. Plain questions may take zero
   tools. Let the model choose methods and order. Keep domain guidance local
   to the task. Do not classify open language with keywords, regexes or quotas.
3. Keep authentication, tenant isolation, consent, spending, resource limits,
   path and network safety in code. Use deterministic computation for quantities,
   identities, file formats and protocol states. Keep scientific interpretation
   explicit, qualified and reviewable.
4. Preserve valid work. Deliver usable partial results with their limitations.
   Never substitute a stub after a retry budget is exhausted. A quality finding
   does not suppress the whole delivery. Report unknown, unavailable, unchecked,
   empty and negative outcomes distinctly.
5. Bound waits, retries and resource usage. State what makes an operation safe to
   repeat, how cancellation works and what happens after a crash. Keep reversible
   UI updates responsive. Confirm money, destructive and external effects first.
6. Prevent regressions at their source. Reproduce the defect, extract the property,
   add a revealing counterexample plus a positive control and record the evidence.
   For language failures use independent behavioral evals. Separate formal proofs,
   generated tests, observations and assumptions. Never count zero cases as a pass.
7. Keep each plugin independently switchable, observable and removable. Test
   ordinary work with optional dependencies unavailable. Remove obsolete code
   once its replacement is verified. Preserve regression cases and research data.
8. A conversation change needs real DSH and DeepSeek evidence. Cover follow-up,
   changed inputs, topic switches, failures and ordinary work. Check the tool result,
   its interpretation and whether the answer solves the task. Record source revision,
   time, cost, limitations and actual outcomes. Do not infer success from HTTP status.
9. For a new rule, route or validator (principle 20), explain the exact operation,
   why upstream does not cover it, observed failure, false positives and the
   removal test. Keep the existing blocking budget. An additional withholding
   rule needs measured false positives and a control without that rule.
10. Before committing product changes run `pnpm audit:source-secrets` in
    OpenScience. Report what was tested and what remains. A local change, CI,
    merge, publication and a verified deployment are separate facts.

## Data and learning

- A user's memory, source files, imported text and work style convey context only.
  Preserve ownership, provenance, user overrides and deletion. Do not promote
  silence to approval or automated runs to personal learning. Mark drivers
  automated. Use throwaway accounts and remove them through the product.
- Platform-wide improvement belongs in the offline lab, on public, appropriately
  licensed or synthetic material. Keep private research, medical records and user
  work out of it. Do not let a paper, tool result or model rewrite production.
  Prefer independently reproducible methods. Separate study families across
  development and blind validation, check corrections and retractions, report
  unsuccessful attempts and keep unvalidated work out of promotion.
- Use the existing lab roles and budgets in `OpenScience/evals/rsi-campaigns/`.
  Production configuration solves measured arms. Independent adjudication and
  deterministic scoring stay separate. Observe the CNY 3,000 shared benchmark
  ceiling, stop below CNY 200 and avoid paid batches weekdays 01–04 and 06–10 UTC.
- Never put personal information into external requests without the applicable
  authorization. Do not bring credentials from archived services into new code.

## Decision history

Use the current code, contracts, design system and runbooks for operational
details. For earlier owner decisions relevant to a module, consult the root
and OpenScience AGENTS.md at Git revision `5e08d2d6a` and the dated plans
they reference. Preserve applicable product commitments and safety boundaries.
Superseded versions, past deployment permissions and historical measurements
are not current instructions. Avoid copying change logs back into these files.
