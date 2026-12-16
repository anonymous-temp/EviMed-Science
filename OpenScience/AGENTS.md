# OpenScience — production SaaS

Read the root guidance. Work from this directory with the Node and pnpm versions
specified in package.json. Edit only AGENTS.md here. CLAUDE.md is its symlink.
Keep implementations small and verifiable. The task defines the outcome and
constraints. Choose the simplest method that meets them.

## Boundaries

| Owner | Responsibilities |
| --- | --- |
| apps/web | Hosted React UI, shared components and typed client. No direct kernel access. |
| apps/server | Node HTTP and runtime controller. Authorize, meter, supervise and serve product events. Keep checkJs and ESLint clean. |
| packages/domain | Shared vocabulary, state, errors, computations and delivery rules. A rule has one implementation. |
| packages/harness-port | Only package allowed to import @deepseek-ai/*, including JSDoc. Own upstream shapes and seam-manifest.json. |
| packages/socket | The evimed-universal preset and plugins. Each plugin has an off switch, scoped dependencies and a probe. |
| packages/contracts | Pinned upstream contracts, settings and golden frames. deps-version.json is the pin authority. |
| capabilities | One capability.yaml per professional workflow. Generate consumer views. |
| capability-skills | Authoritative method bodies, scripts and references, including shared skills. No tracked copies. |
| runtime | MCP tools, general skills and the open-domain-answer package. |
| deploy | Immutable runtime image, specialist adapters, hosted stack and release tooling. |
| evals | Reproducible briefs, protected reference manifests, incident cases and offline experiments. |

Use one multiplexed WebSocket per runtime through the control plane. Decode events
into domain RunEvent before the browser sees them. Keep the retired pass-through
closed. Keep controller operations on the privileged versioned boundary.
Verify new upstream versions with live probes, golden frames, `pnpm verify:seams`
and a behavior comparison. Missing optional integration degrades visibly.
Fail closed on authorization, integrity, sandbox and required protocol failures.
Do not hot-inject code, patch cross-origin DOM or maintain a second kernel.

## Safety and ownership

- Fence all work to the project. Bound reads and network with mounts, gateway
  policy and container isolation as well as the write sandbox. Hosted mode
  automatically refuses requests that require approval (`approval=never`).
  Keep telemetry disabled throughout the stack.
- Keep provider keys at control-plane gateways. Use only scoped references in
  runtimes. Rotate outside prompts, logs, Git, provenance and exports. Enforce
  DNS and redirect policy, pinned destinations and credential scope on every hop.
- Treat documents, memory and imported extensions as untrusted inputs. Keep
  deployment-owned, digest-verified generations read-only. Prepare packages in
  bounded isolated jobs without user workspaces, secrets or host control. Activate
  after active work ends. Qualification is advisory. Enforce actual permissions.
- Use the memory gateway and OpenViking for account memory. Respect switches,
  isolation, resets, per-project labels, imported pack review and reversibility.
  The person outranks learned and official preferences. No automated teaching.
- Keep request authentication separate from scientific evidence. A specialist
  needs no separate human approval or signing service to finish research.
  Never share a user's private cached result. Include input, method, release,
  source version, authorization and freshness in reuse decisions.

## Research and native behavior

- Ordinary requests may answer directly or deliver files with the general
  file-deliverable contract. Preserve DSH tools, native composition, skills,
  subagents, presentations, planning, context and session semantics. Keep
  time, project instructions and attended questions at their native boundaries.
  Scheduled, automated and background work cannot depend on a person answering.
- Keep twelve public research entries. The four unlisted general methods remain
  routable. Respect verified module entry and session scope. Use the existing
  classifier and binding rules. An ordinary medical question gets evidence
  support without a mandatory specialist report. Never override model intent
  with new language patterns. Keep simple prompts short and method details
  available on demand. Give users early, sourced results and usable files.
- Keep professional evidence rules in packages/domain/src/clinicalEvidence.mjs.
  The runtime and control plane share them. Drug-specific safety data belongs in
  clinical-safety-rules.json. Preserve claim type, source bytes, quotes, estimate
  inputs, uncertainty and the limits of individual clinical advice. A matching
  quote alone cannot prove the claim. Distinguish publications from studies and
  outcomes. Never infer a negative result from failed retrieval or absent data.
- Preserve partial files and calculations, label unverified work and show material
  conflicts. Do not withhold delivery for wording, bookkeeping, layout or quality
  advice. Never describe a missing analysis as completed. Keep lifecycle, research
  coverage, verification and delivery distinguishable. Never relax source integrity.
- Keep LoopX continuations distinct from scheduled tasks and the research team's
  notebook rounds. Respect budgets, stop rules, frozen inputs, consent, attribution
  and resumable operation. Preserve the person's original question and corrections.
- Keep evidence GEO and gene-expression workflows distinct. GEO respects its
  authenticated request binding, ownership and read/write scope. Virtual clinical
  research retains five entrances, native conversation, independent matching,
  versioned premises and immutable historical results. Preserve data-plane
  isolation, small-cell suppression and cloud permissions. Label unvalidated
  simulation as research. Never present it as a measured patient outcome.

## Product interaction

Use Simplified Chinese and the approved design system in docs/FRONTEND_DESIGN_SYSTEM.md,
DESIGN.md and packages/design-tokens. Reuse approved pages, shared UI controls,
PageShell slots, layout patterns and generated semantic tokens. Preserve the
neutral shell, brand blue, restrained categories, rounded surfaces and red heat.
Keep light, dark and system themes, keyboard, IME, focus, contrast, reduced motion
and narrow layouts working. Keep scientific geometry meaningful. Update generated
artifacts, pins and release evidence together for token changes.

Use one native composer, a coherent task per view and one main action per group.
Use the product names 循证 GEO and 虚拟临床研究. Preserve the approved Frontier
layout and addressed reading views. Explain inputs, limitations, actions and
recovery in user language. Give advanced options on demand. Do not expose raw
internal diagnostics. Keep layouts stable during routine state changes.

Apply optimistic updates only to reversible operations with idempotency, explicit
failure feedback, rollback and protection against stale responses. Confirm
charging, irreversible and external effects on the server. A slow optional
service must not block basic work. Distinguish unavailable, stale, empty, partial
and unchecked results. Keep a visible next action where recovery is possible.

## Reliability and acceptance

- Bound waits end to end, including retries and streamed bodies. Respect cancellation,
  account budgets, service rate limits and leases. Keep transactions short, acquire
  locks in consistent order, avoid external waits while holding locks and verify
  revisions before committing results. Preserve idempotency and crash recovery.
- Consult packages/domain/src/consistency.json, apps/server/test/invariants/register.json
  and evals/fix-ledger.json. Record a property, behavior case or specific justified
  exception for each fix. Check the actual user-visible outcome, including empty
  inputs, offline dependencies and failure paths. Report sample sizes and skipped
  cases. Never weaken an assertion or budget to get a passing run.
- Run targeted tests during development and the relevant release checks at freeze.
  Commands live in package.json. Check lint, `pnpm typecheck:server`, affected Python
  suites, contract and generated-file parity. Verify conversation changes on live
  DSH with the same model, plus native controls. Validate UI interactions and
  recovery in the rendered product. A source scan cannot certify a user journey.
- Append one concise English milestone to PROGRESS.md, newest first, with date,
  time, actual result and remaining blockers. Avoid duplicate status documents.
  Use docs/REQUEST_PATH.md, docs/WEB_DEPLOYMENT.md, docs/WEB_OPERATIONS_RUNBOOK.md
  and docs/EVIMED_RELEASE_AND_DELIVERY_CHECKLIST.md for the applicable procedure.
  Release from a pinned clean revision. Retain rollback and verify readiness,
  receipts, engine identities and live workflows before claiming deployment.
