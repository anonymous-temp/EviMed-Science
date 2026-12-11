# Hosted Web Deployment

This document describes the current hosted Web slice. Production uses a shared
Postgres control plane and a file-backed operator model secret behind the signed
server gateway; it does not provide self-service per-user or organization BYOK.

The canonical product and claim boundary is
[`SAAS_PRODUCT_ALIGNMENT.md`](./SAAS_PRODUCT_ALIGNMENT.md). Base Compose defaults
to `controlled-pilot`; public technical SaaS requires the explicit
`individual-saas` profile and does not imply organization or billing features.

For privacy, retention, data handling, and third-party license gates, also read
[`WEB_PRIVACY_AND_COMPLIANCE.md`](./WEB_PRIVACY_AND_COMPLIANCE.md) before
publishing a hosted deployment.

For a stricter readiness assessment of the current Web adaptation, see
[`WEB_DEPLOYMENT_READINESS_REPORT.md`](./WEB_DEPLOYMENT_READINESS_REPORT.md).

## What Is Implemented

- Vite frontend can call a hosted command backend via `VITE_OPEN_SCIENCE_API_URL`.
- `apps/server` exposes `POST /api/commands/:command` with an allowlist,
  consistent JSON errors, development auth, per-user/project workspace roots,
  file upload/preview/download, project storage quotas, provenance, audit logs,
  scoped log read APIs, and the runtime session surface (`POST /api/runtime/sessions`,
  `GET /api/runtime/sessions/:id/transcript`, `GET /api/runs/:id/events`). The
  browser never speaks a kernel's protocol: the old `/api/opencode/:projectId/*`
  pass-through is retired and answers `410 runtime_passthrough_retired`, keeping
  the retired kernel's name on purpose so an already-deployed client gets told
  what replaced it instead of an anonymous 404. Malformed percent-encoded route
  parameters return stable `400 invalid_encoding` JSON errors instead of internal
  decode failures, including command, file, task, and runtime route parameters.
- Every API response includes `X-Open-Science-Request-Id`; error responses also
  include that id in the JSON body. Failed `/api/*` requests are written to
  `.openscience/errors.jsonl` with sanitized method, route pattern, status,
  code, request id, and optional project id. These records omit request bodies,
  prompts, query strings, file paths, runtime URLs, cookies, and authorization
  headers. `/api/logs/errors` exposes a bounded tail of the selected project's
  error rows plus projectless rows for authenticated hosted users.
- Authentication attempts and logout events are written to
  `.openscience/security.jsonl`. `/api/logs/security` returns only the bounded
  tail of rows related to the authenticated user, so one user cannot browse
  other users' login history or failed username attempts through the Web API.
- Authentication has explicit `development`, `local`, and `oidc` modes.
  Production OIDC uses Authorization Code with PKCE through the pinned
  `openid-client` package, validates state, nonce, issuer, audience, signature,
  and ID Token expiry, and can require exact group membership or a verified
  email domain. Provider access, refresh, and ID tokens are never written to
  user, project, session, audit, or error state. The external issuer/subject is
  reduced to a stable SHA-256-derived local user id; only that id, display name,
  and `authType=oidc` are persisted.
- Workspace file previews are served with `Cache-Control: no-store` and a
  sandboxed preview CSP that disables scripts, outbound connections, forms,
  object embeds, and base-URI changes. Downloads are forced through attachment
  responses with sanitized filenames.
- Runtime proxy requests write sanitized runtime log metadata: HTTP method,
  route pattern, status, duration, request/response byte counts, streaming flag,
  and policy error code. These records intentionally omit browser credentials,
  query secrets, workspace paths, request bodies, and response bodies.
  Non-GET/HEAD runtime proxy requests are capped by
  `OPEN_SCIENCE_MAX_JSON_BYTES` and rejected before runtime startup when they
  exceed that limit. Server-disabled persistent approvals and direct shell proxy
  requests are also rejected before runtime startup when the policy decision
  does not require inspecting the runtime sandbox. Runtime responses are also
  sanitized before reaching the browser: runtime cookies, auth challenges, hop-by-hop headers, content
  encoding/length metadata, and redirect targets that bypass the proxy are not
  forwarded. Runtime-local redirects are rewritten through the server's own
  runtime route rather than being handed to the browser.
- Project metadata includes the active workspace folder, so hosted
  `set_workspace` and `new_dated_workspace` choices persist across server
  restarts while remaining scoped under the project workspace root.
  `OPEN_SCIENCE_DATA_DIR` itself must be a real directory rather than a symbolic
  link or file. User roots, per-user project containers, project roots, project
  metadata files, and active workspace directories also reject symbolic links, so
  a polluted data volume cannot redirect work outside its user-owned tree.
- Browser-facing workspace commands return scoped display paths such as
  `/workspace/<project>/<folder>`, not host filesystem paths. The Web runtime
  client does not send a `directory` parameter; the server injects the selected
  project's real workspace directory after authenticating and authorizing the
  request. In Docker runtime mode the injected directory is
  the container-visible `/workspace` mount backed by only that project's named-
  volume subpath; host and mock runtimes receive the server workspace path.
- After an established hosted SSE connection drops, the browser `EventSource`
  keeps its native reconnect loop. When the stream opens again, the frontend
  refreshes the session index and the complete pending question/permission
  sets, then reconciles every locally running turn against server message
  history. This repairs missed completion frames and stale approval prompts
  without depending on upstream event replay. Recovery reads are bound to the
  client instance that started them, so a late response cannot repopulate
  cleared account state after logout or project reconnection.
- The hosted Settings page includes account and project management surfaces.
  Account actions expose current-account archive export and exact-id-confirmed
  deletion. Project switching updates the frontend's `X-Open-Science-Project`
  context, reconnects the hosted runtime proxy, and refreshes project-scoped
  resource, task, and API-error views.
- Hosted users can export a selected project through
  `GET /api/projects/:id/export`, which returns a `tar.gz` archive containing
  only project-relative paths under that project root. Project deletion is
  available through `DELETE /api/projects/:id` with exact id confirmation. The
  server protects the default project, rejects deletion while queued/running
  tasks exist, stops the selected project runtime before removal, and deletes
  the project workspace, metadata, task state, runtime state, and project logs.
  Project exports reject symbolic links and non-regular filesystem entries, and
  cap collected archive entries with `OPEN_SCIENCE_MAX_ARCHIVE_ENTRIES`.
- Current-account export is available through `GET /api/account/export`. It
  returns a `tar.gz` archive scoped to the authenticated user's data root plus
  an `account.json` metadata file with user/project ids and names only; password
  hashes, sessions, CSRF tokens, and host paths are not included. Account export
  uses the same `OPEN_SCIENCE_MAX_ARCHIVE_ENTRIES` cap. Current-account
  deletion is available through `DELETE /api/account`: it requires exact user id
  confirmation, requires the current password for login-backed accounts, rejects
  accounts with queued/running tasks, stops attached project runtimes, revokes
  sessions, deletes the user data root, and records a file-backed tombstone so a
  deleted bootstrap user is not recreated on server restart. The hosted Settings
  UI calls these APIs directly and returns users to the login state after
  successful deletion.
- Browser uploads and the `upload_file` command accept nested relative paths
  inside either the current workspace root or the project base root, while
  rejecting absolute paths, traversal segments, empty path segments, oversized
  files, and quota overflow. The hosted session Files pane uploads into the
  current workspace folder; the global Files page uploads into the currently
  browsed project folder. Upload request JSON envelopes are sized from
  `OPEN_SCIENCE_MAX_FILE_BYTES`, while non-upload JSON APIs keep the tighter
  `OPEN_SCIENCE_MAX_JSON_BYTES` guard. Queued `upload_file` tasks use the same
  file-sized envelope path; other queued command tasks keep the tighter JSON
  guard. Mutating command, task, and direct upload routes validate the
  authenticated user/project context before reading upload-sized request
  bodies. File APIs reject symbolic links inside hosted workspaces, skip them
  during directory listing and artifact resolution, and missing
  files/directories return stable JSON 404 errors. Direct directory listings
  and recursive workspace scans are capped by
  `OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES`. On the production Linux host,
  workspace reads, streams, scans, quota walks, and exports traverse directories
  through pinned `/proc/self/fd` descriptors opened with `O_NOFOLLOW`; writes
  create a private temporary file inside the pinned parent descriptor and replace
  the destination atomically. This closes the check-then-replace window while a
  runtime container is modifying the same workspace. Archive generation also
  fails closed if a collected file changes size before or during its bounded
  stream. Capacity checks and API writes are serialized per project inside one
  API process, preventing concurrent uploads from independently passing the same
  quota check. Multi-replica deployments must additionally use a distributed
  lock, storage-controller quota, or sticky per-project routing because this
  lock is not shared between processes. HTML previews are also
  rendered in a browser iframe without script permission, in addition to the
  server-side preview CSP.
  Hosted file previews use the authenticated streaming download endpoint
  instead of exposing the desktop-only `open_path` action or loading whole
  downloads into browser JavaScript memory.
- The hosted `install_example` command now installs the same real NASA GISTEMP
  climate dataset used by the desktop workflow starter. Only the allowlisted
  `climate-trends` bundle is copied into the Web image and release source
  digest. Installation is project-quota checked, rejects unsafe paths, creates
  files atomically without following links, and never replaces a file the user
  already edited. `/api/ready` fails if the required bundle is absent or
  malformed, and deployment smoke installs and reads the real CSV through the
  public command API, so a production image cannot advertise a broken starter
  flow.
- Hosted provenance records are stored under the selected project only, use
  normalized workspace-relative artifact paths, assign per-artifact versions,
  cap large recorded content, include the frontend-provided provenance log
  label, and rotate `provenance.jsonl` to `.1` with
  `OPEN_SCIENCE_MAX_LOG_FILE_BYTES`.
- `apps/server` also exposes `/api/tasks` for async command tasks, status
  polling, cancellation, command timeouts, and per-project task JSONL events.
  Running task cancellation and timeouts propagate an `AbortSignal` to command
  handlers that support interruption.
  The execution queue is still in-process and enforces global concurrency,
  per-project concurrency, global queue depth, and per-project queue depth so
  one project cannot occupy every async task slot or accumulate unbounded
  waiting work. `/api/tasks` uses an explicit queue allowlist for file/artifact,
  provenance, and example-install commands; runtime lifecycle, settings, auth
  import, MCP provisioning, HPC, and Modal control commands must stay on their
  synchronous API surfaces. Task metadata is also persisted per project in
  `.openscience/tasks-state.json`; completed records survive server restarts,
  and unfinished records are marked failed with `server_restarted` rather than
  silently disappearing or being re-executed. Task APIs, task events, and task
  state indexes intentionally expose task metadata only: id, command name,
  status, user/project ids, timestamps, and structured errors. Raw command
  arguments and command results are not stored in task state or returned from
  task status endpoints. Task state and task-event files reject symbolic links.
  This gives the hosted API a stable task surface before the database queue is
  introduced.
- The server runs a real DSH runtime container per project and holds the only
  connection to it. In production-like auth mode, unsandboxed host runtime startup is
  refused unless `OPEN_SCIENCE_ALLOW_UNSANDBOXED_RUNTIME=true`; use
  `OPEN_SCIENCE_RUNTIME_SANDBOX_MODE=docker` for the server-managed container
  launch plan. Production Compose does not mount the Docker socket into the Web
  API. A separate, unexposed Runtime Controller owns that socket and listens on
  a mode-`0600` Unix socket shared only with the API. Its versioned protocol
  accepts fixed health/image and project-runtime lifecycle operations and
  executes no caller-supplied code; it reconstructs canonical
  `/data/users/<user>/projects/<project>` paths and Docker arguments from
  validated identifiers and never accepts an arbitrary image, mount, network,
  command, or Docker argument list. Controller
  protocol v2 also reports the global and per-user runtime limits;
  the API rejects a Controller whose limits differ from its own configuration.
  The Controller serializes start/cleanup operations per project and enforces
  those limits itself using Docker label discovery plus in-flight reservations,
  so capacity policy does not depend only on API process memory. Production
  readiness and runtime launch fail with `runtime_controller_required`
  when Docker control remains direct unless an explicit nondefault test escape
  is enabled. Docker runtimes get deterministic per-project container names
  and labels. Server startup scans stored project runtime state and removes
  previously attached Docker containers before accepting traffic; each
  per-project runtime launch also removes any matching stale container before
  launching a new one. A missing container is treated as a no-op, while Docker
  cleanup failures are recorded in the selected project's runtime log and
  runtime state. Per-launch cleanup failures return `runtime_cleanup_failed`
  before any new container is launched. Explicitly opted-in host runtimes also
  attempt conservative cleanup
  of a stale same-project kernel PID recorded in runtime state before startup, but Docker remains the recommended hosted sandbox. Without a real
  runtime, `OPEN_SCIENCE_RUNTIME_MODE=mock` provides a test/runtime placeholder
  while model configuration is deferred; production readiness and
  `start_runtime` reject it unless `OPEN_SCIENCE_ALLOW_MOCK_RUNTIME=true` is
  explicitly set for a smoke test. Runtime status metadata is persisted per
  project in `.openscience/runtime-state.json`; after a server restart,
  `runtime_status` and `/api/metrics` mark previously running or interrupted-
  start runtimes as `stale` instead of pretending they are still attached.
  Both the API admission layer and Runtime Controller enforce
  `OPEN_SCIENCE_MAX_RUNNING_RUNTIMES` and
  `OPEN_SCIENCE_MAX_RUNNING_RUNTIMES_PER_USER`, counting both attached runtimes
  and in-flight starts. The Controller additionally counts matching Docker
  containers left by an earlier Controller process; exceeding either limit
  returns 429 with `Retry-After`: `runtime_limit_exceeded` for the researcher's
  own ceiling (a refusal with its own sentence) and `runtime_capacity_full`
  when every slot of the host is taken (a place in line: the shell asks again
  by itself, a run's dispatch waits up to `OPEN_SCIENCE_RUNTIME_START_WAIT_MS`,
  workers defer). Runtime proxy requests
  and SSE streams are also capped by
  `OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS` and
  `OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS_PER_PROJECT`; exceeding either
  limit returns `runtime_proxy_limit_exceeded` before additional runtime work is
  started. The kernel wire itself is allow-listed rather than open: the server
  may call only the unary methods and stream endpoints named in
  `packages/harness-port/seam-manifest.json`, and everything else the kernel
  exposes — credentials, settings, workspace mutation, model catalogs, agent
  presets, goals, message feedback — is on that manifest's `denied` list, so a
  method the product does not use cannot be reached even by accident. Stale
  abort and cancel controls are idempotent and do not wake a stopped runtime. Started runtimes are
  also stopped after
  `OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS` with no active proxied request or SSE
  stream; the default is 30 minutes, and values less than or equal to zero
  disable idle stopping. Runtime startup refuses projects that already exceed
  `OPEN_SCIENCE_MAX_PROJECT_BYTES`; after proxied runtime requests, the server
  rechecks project storage and stops that project runtime with a
  `quota_exceeded` state if agent-generated files push the project over quota.
  While a runtime remains attached, the server also scans project usage every
  `OPEN_SCIENCE_RUNTIME_QUOTA_CHECK_INTERVAL_MS` so background writes are
  stopped without waiting for another proxy response. A bounded-scan failure
  stops the runtime with `quota_check_failed` rather than allowing unmeasured
  writes to continue.
  Changing the active workspace with hosted `set_workspace` or
  `new_dated_workspace` also stops the selected project's attached or starting
  runtime, so the next runtime start or proxied request is launched against the
  newly selected folder instead of continuing with the previous mount.
  Skills are no longer synchronized per project. The runtime image bakes its
  skill roots in at build time (`/opt/evimed` for the core and capability packs,
  `/usr/local/share/evimed` for the curated-scientific pack), and the generated
  profile patch names those paths. `OPEN_SCIENCE_RUNTIME_SKILL_DIRS` now only
  feeds the release manifest's skill-pack digests, which is what a deployment is
  checked against. Copying a tree per project is what made a run reference a
  directory the image does not have.
  In hosted Web mode, the Skills page is a read-only runtime catalog: it lists
  server-reported agents and skills, but hides custom skill installation and
  local scientific-environment detection. The Web command API also returns an
  empty `detect_tools` result so browser users cannot probe server-local tool
  versions through the hosted command allowlist.
  Runtime state, runtime-event files, and deployed skill targets reject
  symbolic links.
- Hosted responses include basic security headers and exact-origin credentialed
  CORS allowlisting. In local-password and OIDC modes, mutating cookie-backed
  APIs require an `X-Open-Science-CSRF` token issued by `/api/auth/login`, the
  OIDC callback, or `/api/me`; the Web frontend refreshes and sends this token
  automatically.
  When `OPEN_SCIENCE_PUBLIC_URL` is an HTTPS origin and security headers are
  enabled, responses also include `Strict-Transport-Security: max-age=31536000`.
  Production `/api/ready` fails if security headers are disabled, if dangerous
  hosted shell or approval escape hatches are enabled, or if production CORS
  origins are wildcard, invalid, local-development, non-HTTPS, or not exact
  origins.
  Production CSP restricts browser connections to the hosted origin so the
  frontend cannot reach browser-local services or a bare kernel instead of the
  server's own runtime routes. Development mode keeps
  localhost/WebSocket connect allowances for local debugging.
  Malformed cookie values are ignored during session lookup so authentication
  failures remain stable JSON responses instead of internal decode errors.
  Full approval mode, persistent permission approvals, and browser-direct shell
  proxying are disabled unless explicitly enabled by server environment
  variables. Disabled proxy actions are rejected before runtime startup when
  possible, so policy failures cannot be used to wake project runtimes. Host
  runtime shell proxying remains a separate escape hatch. The
  hosted Web composer shows this as a server-enforced approval policy instead
  of exposing browser-side full-access or direct-shell controls.
- The server applies in-memory rate limits for API requests by client address,
  stricter login-attempt limits, and per-user/project/command limits for command
  execution. Rate-limited responses use HTTP 429 and include `Retry-After`.
- `/api/health` reports process liveness, and `/api/ready` checks whether the
  data directory is a writable real directory rather than a symbolic link or
  file, configured static assets are readable, production auth is not
  accidentally left in development mode, local mode has at least one configured
  user, OIDC has valid HTTPS issuer/client/callback settings and separate
  non-placeholder client/flow secrets, production resource limits are valid and bounded, production
  backup/restore ownership is explicitly configured, and the selected runtime
  sandbox is viable. The
  Compose service uses `/api/ready` for its healthcheck. Static frontend assets
  are served without following symbolic links, and readiness fails if the
  configured static `index.html` is a symbolic link. The hosted Settings page
  displays the structured readiness checks, including non-200 not-ready
  responses, so pilot operators can see deployment-gate failures without
  opening server logs.
- `/api/metrics` reports a current-project resource snapshot for the signed-in
  user: project storage bytes/quota, task status counts, runtime status, and
  Node process memory/CPU/load data. It intentionally omits absolute filesystem
  paths and research file contents. Runtime status includes only sanitized
  metadata such as kind, sandbox mode, pid, container name, last event, stale
  flag, and timestamps. The hosted settings page displays this snapshot for
  operators and pilot users and exposes current-project runtime start, restart,
  and stop actions backed by the same server command API. Start/restart
  reconnect the browser client to the proxied runtime URL; stop detaches the
  browser client after the server runtime stops. The hosted live-session page
  uses the same server runtime bootstrap path when the runtime is stopped, so
  browser users are never directed to run or connect to a kernel process
  themselves. Log read APIs under
  `/api/logs/*` read only the
  latest `OPEN_SCIENCE_MAX_LOG_READ_BYTES` bytes across the current log and
  its `.1` rotation before applying the requested row limit; both files reject
  symbolic links. Operational JSONL logs
  (`audit.jsonl`, `tasks.jsonl`, `runtime.jsonl`, `debug.jsonl`,
  `provenance.jsonl`, server `security.jsonl`, and server `errors.jsonl`) rotate
  to a single `.1` file when the current file would exceed
  `OPEN_SCIENCE_MAX_LOG_FILE_BYTES`.
  The hosted settings page also shows recent project audit events,
  project-scoped API errors, and current-account authentication events. Runtime
  start, restart, and stop commands also write project audit actions
  (`runtime.start`, `runtime.restart`, `runtime.stop`) with sanitized lifecycle
  metadata only: command name, runtime action, kind, sandbox mode, running flag,
  and stale flag. These audit rows omit runtime URLs, passwords, browser
  credentials, request bodies, and host workspace paths. Use deployment log
  storage for full historical exports.
- `/api/ops/metrics` exposes low-cardinality Prometheus text metrics for
  deployment monitoring: readiness check state, process memory/CPU/load,
  active command count, task queue counts and queue limits, runtime counts,
  runtime proxy connection counts and limits, runtime limits, and static server
  configuration labels. It requires `Authorization: Bearer
  $OPEN_SCIENCE_OPERATOR_METRICS_TOKEN` or
  `X-Open-Science-Operator-Token`. It is disabled when that token is unset in
  development; production readiness requires a non-placeholder token of at
  least 32 bytes. It intentionally does not expose workspace paths, file names,
  user names, or project IDs.
- Docker and Compose definitions are under `deploy/web`.

## Package Mirrors a Build Needs

Every image build fetches from Debian, npm, PyPI and GitHub. The Dockerfiles
and Compose take each source as a build argument, and the defaults are the
upstream ones — correct for a host that can reach them, and wrong for a host
that cannot. On the China-hosted production server, measured:

| Source | Direct | Set instead |
|---|---|---|
| Debian packages | `deb.debian.org` installs ~21 packages in 13 minutes | `OPEN_SCIENCE_APT_MIRROR=http://mirrors.aliyun.com/debian`, `OPEN_SCIENCE_DEBIAN_SECURITY_MIRROR=http://mirrors.aliyun.com/debian-security` |
| GitHub release assets (the uv binary and its licence) | **unreachable — 0 B/s** | `OPEN_SCIENCE_GITHUB_DOWNLOAD_PREFIX=https://ghfast.top/` (2.1 MB/s measured) |
| npm | slow | `OPEN_SCIENCE_NPM_REGISTRY=https://registry.npmmirror.com` |
| PyPI | slow | `OPEN_SCIENCE_PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple` |

Keep the required mirror configuration in the reviewed isolated-builder recipe.
Never run a release build through Compose on the serving host or the default
local Colima profile. The guarded delta path below uses `--network none`; it
therefore requires dependencies already present in the verified base. A
dependency-changing full rebuild needs its own measured isolated-build recipe
and acceptance; it is not admitted as a dependency-preserving delta.

The failure this documents cost two builds before it was written down: the
values existed only in the server's `.env`, and nothing in the repository said
which mirrors this deployment must use.

## Production Host Preflight

The target host must run Linux and Docker Engine 26 or newer. Before starting
Compose, prepare and verify the reviewed Web and Runtime images through the
isolated image procedure below, ensure the exact Caddy image is present, generate the release manifest, configure the selected local-auth or
OIDC identity secrets plus monitoring/backup secrets, and make the deployment
env file private. Then run:

```bash
stat -c '%g' /var/run/docker.sock
# Set that numeric output as OPEN_SCIENCE_DOCKER_SOCKET_GID in deploy/web/.env.
chmod 600 deploy/web/.env
pnpm preflight:host --env-file deploy/web/.env
```

The preflight rejects non-Linux hosts, Docker before version
26, missing Compose, insufficient Docker-root free space, non-private or
symlinked configuration, HTTP/mismatched Caddy domains, placeholder release
metadata, unpinned or wrong-architecture Web/Runtime/Caddy images, invalid
selected overlays, release-manifest/image drift, unsafe runtime escape hatches,
an absent Docker socket, a stale socket-group GID, insufficient group access,
an invalid host-only API diagnostic port, disabled Caddy proxy trust, and
invalid local-auth, OIDC, monitoring, or backup secret files. Local mode
fails preflight when the bootstrap password is present in the environment,
missing from its owner-only regular file, or reachable through a symbolic link.
`OPEN_SCIENCE_PREFLIGHT_MIN_FREE_BYTES` defaults to 10 GiB and cannot be set below
5 GiB (5,368,709,120 bytes). This serving floor is not a build or transfer budget.
When
`OPEN_SCIENCE_OBJECT_BACKUP_URI` is configured, it also creates a random
canary object, reads it back byte-for-byte, and deletes it. Set
`OPEN_SCIENCE_PREFLIGHT_OBJECT_STORAGE=true` to make that off-host destination
mandatory for the production gate. The probe uses the standard AWS CLI
credential chain or workload identity and never prints the object URI. Install
the AWS CLI on the host that runs preflight, or set
`OPEN_SCIENCE_OBJECT_BACKUP_CLI` to an audited S3-compatible executable; run the
probe under the same workload identity used by scheduled backups.

After Compose is reachable through its real certificate and DNS route, run:

```bash
pnpm preflight:host --env-file deploy/web/.env --online
pnpm smoke:deployment
```

Online preflight verifies the frontend, TLS certificate, redirect boundary,
security headers, health/readiness, and release identity. With bundled monitoring
and `OPEN_SCIENCE_PREFLIGHT_ALERT_DELIVERY=true`, it also sends a bounded
synthetic resolved Alertmanager webhook payload to the exact private receiver
configured by `pnpm configure:monitoring`; any timeout or non-2xx response fails
the gate. Deployment smoke then performs authenticated project, upload, preview,
runtime/SSE, and cleanup checks. These automated probes do not replace
filesystem-level project quotas, confirmation that a human escalation path
received the notification, or an operator-owned restore drill.

## Run Locally

```bash
export OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE="$PWD/.openscience-local/bootstrap-password.txt"
pnpm configure:local-auth

OPEN_SCIENCE_DATA_DIR=.openscience-web-data \
OPEN_SCIENCE_STATIC_DIR=apps/web/dist \
OPEN_SCIENCE_AUTH_MODE=local \
OPEN_SCIENCE_DEV_AUTH=false \
OPEN_SCIENCE_BOOTSTRAP_USER=admin \
node apps/server/src/index.mjs
```

The generated local-development password remains in the private file named by
`OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE`; the command does not print it.

Build the frontend first:

```bash
VITE_OPEN_SCIENCE_API_URL=http://127.0.0.1:8787/api \
pnpm --filter @ai4s/web build
```

When the frontend is served by the same Node server, `/api` is enough:

```bash
VITE_OPEN_SCIENCE_API_URL=/api pnpm --filter @ai4s/web build
```

Useful runtime controls:

```bash
NODE_ENV=production
OPEN_SCIENCE_PUBLIC_URL=https://science.example.com
OPEN_SCIENCE_AUTH_MODE=local
OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE=./secrets/bootstrap-password.txt
OPEN_SCIENCE_MAX_CONCURRENT_COMMANDS=8
OPEN_SCIENCE_MAX_CONCURRENT_TASKS=2
OPEN_SCIENCE_MAX_CONCURRENT_TASKS_PER_PROJECT=1
OPEN_SCIENCE_MAX_QUEUED_TASKS=100
OPEN_SCIENCE_MAX_QUEUED_TASKS_PER_PROJECT=25
OPEN_SCIENCE_MAX_RUNNING_RUNTIMES=8
OPEN_SCIENCE_MAX_RUNNING_RUNTIMES_PER_USER=4
OPEN_SCIENCE_COMMAND_TIMEOUT_MS=120000
OPEN_SCIENCE_SESSIONS_FILE=.openscience-web-data/.openscience/sessions.json
OPEN_SCIENCE_SESSION_TTL_MS=604800000
OPEN_SCIENCE_OPERATOR_METRICS_TOKEN=replace-with-at-least-32-random-bytes
OPEN_SCIENCE_MAX_JSON_BYTES=12582912
OPEN_SCIENCE_MAX_FILE_BYTES=52428800
OPEN_SCIENCE_PROXY_MAX_BODY_SIZE=73408512
OPEN_SCIENCE_MAX_PROJECT_BYTES=1073741824
OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES=100000
OPEN_SCIENCE_MAX_ARCHIVE_ENTRIES=100000
OPEN_SCIENCE_MAX_ARCHIVE_BYTES=1073741824
OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES=100000
OPEN_SCIENCE_MAX_LOG_READ_BYTES=1048576
OPEN_SCIENCE_MAX_LOG_FILE_BYTES=10485760
OPEN_SCIENCE_CORS_ORIGINS=
OPEN_SCIENCE_RATE_LIMIT_WINDOW_MS=60000
OPEN_SCIENCE_RATE_LIMIT_MAX_REQUESTS=600
OPEN_SCIENCE_AUTH_RATE_LIMIT_WINDOW_MS=300000
OPEN_SCIENCE_AUTH_RATE_LIMIT_MAX_REQUESTS=20
OPEN_SCIENCE_COMMAND_RATE_LIMIT_WINDOW_MS=60000
OPEN_SCIENCE_COMMAND_RATE_LIMIT_MAX_REQUESTS=120
OPEN_SCIENCE_TRUST_PROXY=true
OPEN_SCIENCE_APP_VERSION=0.1.3
OPEN_SCIENCE_RELEASE_ID=replace-with-release-id
OPEN_SCIENCE_SOURCE_REVISION=replace-with-40-character-source-revision
OPEN_SCIENCE_BUILD_CREATED=replace-with-rfc3339-build-time
OPEN_SCIENCE_WEB_CONTAINER_IMAGE=open-science-web:0.1.3
OPEN_SCIENCE_RELEASE_MANIFEST_HOST_FILE=./release-manifest.json
OPEN_SCIENCE_DATA_VOLUME=open-science-data
OPEN_SCIENCE_DSH_VERSION=0.2.2-rc.1
OPEN_SCIENCE_DSH_CORDIS_VERSION=4.1.0
OPEN_SCIENCE_SOCKET_VERSION=0.1.0
OPEN_SCIENCE_NODE_VERSION=24.22.2
OPEN_SCIENCE_PNPM_VERSION=11.7.0
OPEN_SCIENCE_UV_VERSION=0.11.26
OPEN_SCIENCE_RUNTIME_PROXY_CONNECT_TIMEOUT_MS=30000
OPEN_SCIENCE_RUNTIME_PROXY_REQUEST_TIMEOUT_MS=120000
OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS=1800000
OPEN_SCIENCE_RUNTIME_QUOTA_CHECK_INTERVAL_MS=30000
OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS=64
OPEN_SCIENCE_MAX_RUNTIME_PROXY_CONNECTIONS_PER_PROJECT=8
OPEN_SCIENCE_RUNTIME_SANDBOX_MODE=docker
OPEN_SCIENCE_RUNTIME_CONTROLLER_MODE=socket
OPEN_SCIENCE_RUNTIME_CONTROLLER_SOCKET=/run/open-science-controller/controller.sock
OPEN_SCIENCE_RUNTIME_CONTROLLER_TIMEOUT_MS=10000
OPEN_SCIENCE_RUNTIME_CONTROLLER_POLL_MS=500
OPEN_SCIENCE_ALLOW_DIRECT_DOCKER_CONTROL=false
OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE=open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26
OPEN_SCIENCE_RUNTIME_REQUIRE_IMAGE_LOCAL=true
OPEN_SCIENCE_RUNTIME_TRANSPORT=unix
OPEN_SCIENCE_RUNTIME_NETWORK_MODE=none
OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS=false
OPEN_SCIENCE_RUNTIME_NETWORK_EGRESS_POLICY_ACK=false
OPEN_SCIENCE_RUNTIME_CPU_LIMIT=2
OPEN_SCIENCE_RUNTIME_MEMORY_LIMIT=8g
OPEN_SCIENCE_RUNTIME_PIDS_LIMIT=1024
OPEN_SCIENCE_RUNTIME_NO_NEW_PRIVILEGES=true
OPEN_SCIENCE_RUNTIME_CAP_DROP=ALL
OPEN_SCIENCE_RUNTIME_READ_ONLY_ROOT=true
OPEN_SCIENCE_RUNTIME_TMPFS=/tmp:rw,nosuid,nodev,size=64m
OPEN_SCIENCE_RUNTIME_CONTAINER_USER=
OPEN_SCIENCE_RUNTIME_SKILL_DIRS=runtime/skills/core
OPEN_SCIENCE_ALLOW_RUNTIME_HOST_NETWORK=false
OPEN_SCIENCE_ALLOW_UNSANDBOXED_RUNTIME=false
OPEN_SCIENCE_ALLOW_HOST_SHELL=false
OPEN_SCIENCE_ALLOW_DIRECT_SHELL=false
OPEN_SCIENCE_ALLOW_PERSISTENT_APPROVALS=false
OPEN_SCIENCE_ALLOW_FULL_APPROVAL=false
```

The Compose Web API service runs with a read-only root filesystem, all Linux
capabilities dropped, `no-new-privileges`, and a bounded non-executable `/tmp`
tmpfs controlled by `OPEN_SCIENCE_WEB_TMPFS_SIZE` (default `128m`). Its only
writable persistent mount is `/data`; backup and Runtime Controller mounts are
read-only.

When `NODE_ENV=production`, `/api/ready` fails unless
`OPEN_SCIENCE_PUBLIC_URL` is configured as an HTTPS origin such as
`https://science.example.com`; values with `http:`, paths, credentials, query
strings, or fragments are rejected. Production readiness also fails if
authentication resolves to `development`, and authenticated API routes reject
development auth with `dev_auth_enabled` instead of creating a shared dev user.
`OPEN_SCIENCE_DEV_AUTH` remains a legacy development/local selector when
`OPEN_SCIENCE_AUTH_MODE` is unset; deployments should set the explicit mode.
In local mode readiness fails until an existing user is present in
`OPEN_SCIENCE_USERS_FILE` or a bootstrap user can be created from
`OPEN_SCIENCE_BOOTSTRAP_USER` and `OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE`.
Production readiness rejects an environment-sourced bootstrap password; the
direct `OPEN_SCIENCE_BOOTSTRAP_PASSWORD` setting is retained only for
non-production compatibility and tests.
If that bootstrap account is later deleted through `DELETE /api/account`, the
file-backed user state records a deletion tombstone so the same bootstrap
identity does not reappear on the next restart; configure a new
bootstrap username or restore/create another login user before expecting
readiness to pass again.

## Existing EviMed Accounts

Use the EviMed account service when admitting existing EviMed users. It verifies
their current password or SMS code and provisions an individual Science identity
from the verified EviMed user id. Existing users do not register again or reset
their passwords. Registration and recovery use the same upstream account service;
Science does not copy its password database.

`UserProfileInfoVO` confirms `userId` is a string, `userName` is the nickname,
and `loginName` is the login account. The adapter uses that nickname unless it
is phone-shaped; login/contact fields, `accountName` and wallet/profile-progress
fields are not imported into the authentication identity. The original
`sys_user.user_id` is a BIGINT, so keep the profile's string representation.
The adapter also preserves legacy unquoted integer tokens exactly
and accepts `userId` or `user_id`; it refuses an already rounded numeric identity
instead of assigning another account. Explicit original `status=1` or
`del_flag=2` / `delFlag=2` profiles are refused. The supplied VO omits these flags,
so their enforcement remains the original account service's responsibility.
Database column names alone do not establish
the profile response shape or the `password`/`salt` algorithm; validate a redacted
success response and an ordinary account before claiming real login acceptance.

Persist these non-secret settings in the deployment's `.env` before preflight:

```dotenv
OPEN_SCIENCE_AUTH_MODE=evimed
OPEN_SCIENCE_DEV_AUTH=false
OPEN_SCIENCE_SELF_REGISTRATION_ENABLED=false
OPEN_SCIENCE_EVIMED_AUTH_ENABLED=true
OPEN_SCIENCE_EVIMED_ACCOUNT_API_BASE_URL=https://www.evimed.com/api-evimed/
OPEN_SCIENCE_EVIMED_USER_INTROSPECT_URL=https://www.evimed.com/api-evimed/system/v2/profile/info
```

Apply the EviMed overlay last:

```bash
docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.evimed-auth.yml \
  --profile tls up -d --no-build --pull never open-science-web
```

The final overlay selects `OPEN_SCIENCE_AUTH_MODE=evimed`, enables the account
adapter and clears local bootstrap credentials. Do not apply the local-auth
overlay after it. `/api/auth/methods` must report `mode: "evimed"` and the EviMed
account routes; `/api/auth/login` and local registration must remain disabled.
The default upstream is `https://www.evimed.com/api-evimed/`, with identity read
from `system/v2/profile/info`. Override both URLs together for another EviMed
installation; the adapter requires their HTTPS origins to agree.

For a manually managed container, persist the same environment settings in the
deployment's environment file before recreating only the web container. Back up
its private configuration and retain a rollback container. Switching login mode
does not revoke existing local sessions: revoke the retired demo account's browser
sessions during cutover, preserving its account and research data. Verify the
ordinary EviMed account's password login, identity and private project boundary,
and test SMS only with its owner's participation. A successful page response or
mock account test does not establish real upstream login acceptance.

## Production Local Authentication

Local password mode is intended only for a controlled single-node pilot. Keep
the password out of `deploy/web/.env`; that file should contain an empty
`OPEN_SCIENCE_BOOTSTRAP_PASSWORD` and the host path in
`OPEN_SCIENCE_BOOTSTRAP_PASSWORD_FILE`.

```bash
pnpm configure:local-auth
pnpm check:local-auth

docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.local-auth.yml \
  --profile tls up -d --no-build --pull never
```

The configuration command creates a random password in an owner-only regular
file, refuses symbolic-link paths, and never prints the password. The Compose
overlay clears the direct password environment value and mounts the file at
`/run/secrets/bootstrap-password` with mode `0400`. Host preflight selects this
overlay automatically when `OPEN_SCIENCE_AUTH_MODE=local`.

Bootstrap input is consumed only while the user store has no login account.
Replacing the secret file later does not change an existing account password,
and the current local mode has no self-service password-reset endpoint. Record
the initial value in an operator-owned password manager before admitting users;
use OIDC for provider-managed MFA, recovery, and broader access. Deleting the
bootstrap account creates a tombstone, so recovery requires a deliberately new
bootstrap username or a controlled user-state restore rather than a restart.

### Admitting other people

`OPEN_SCIENCE_AUTH_MODE=local` starts with exactly one account, the bootstrap
one, and there is no operator command that creates a second. The supported way
to admit anyone else is to open registration:

```bash
OPEN_SCIENCE_SELF_REGISTRATION_ENABLED=1
```

It is off by default, and it has one prerequisite that is a decision rather
than a setting: **set the spend caps first.** Registration without a cap means
any account that reaches the deployment can spend against the model gateway
without bound, and the caps are per account, so they only bound anything once
accounts stop being one.

```bash
OPEN_SCIENCE_USER_DAILY_SPEND_LIMIT=20     # in the price list's currency
OPEN_SCIENCE_USER_WEEKLY_SPEND_LIMIT=80
OPEN_SCIENCE_MAX_PROJECTS_PER_USER=20
```

Read a month of `/api/account/usage` before choosing the numbers. A cap nobody
chose from real usage fires at the worst possible moment, which is why the
default is no cap rather than a guess.

Registration does not make this deployment `individual-saas`-ready: readiness
keeps declaring `oidc-identity` unconfigured, because a local password store is
not a managed identity provider and declaring otherwise would be a claim the
deployment cannot back.

## Serving From the Host Platform's Hostname (the fusion topology)

The fusion plan puts EviMed Science behind the host platform's own public
hostname (written `platform.example.com` below), the Vue shell's name, so that a
reader sees one product and the session cookie never has to leave one host.
Nothing in the control plane changes for this; it is two reverse proxy rules on
the platform's front end, and three values here.

On the platform's front end:

```text
# The Java platform, unchanged. Its own API already lives under this prefix.
/api-evimed/*   ->  the Java gateway

# The control plane, same origin, so no CORS and no third-party cookie.
/api/*          ->  the Science control plane

# The conversation frame: the SAME hostname on its own port.
:8789           ->  the Science runtime-UI proxy
```

Then, in `deploy/web/.env`:

```bash
OPEN_SCIENCE_PUBLIC_URL=https://platform.example.com
OPEN_SCIENCE_RUNTIME_UI_PUBLIC_ORIGIN=https://platform.example.com:8789
```

**The frame port is not decoration.** `runtimeUiOrigins()` requires the shell and
the frame to share a protocol and a hostname and to differ in origin, which on
one hostname means the port. The tempting alternative — putting the frame on
`frame.platform.example.com` — only works if the login cookie is widened from
host-only to the parent domain, and that hands the Science session to every
other subdomain of the platform. It is refused in code, and
`apps/server/test/fusionFrameTopology.test.mjs` is what keeps it refused. If a
subdomain ever becomes necessary, the design is a one-time ticket issued with
the frame which the frame's own origin exchanges for a cookie of its own — a
separate change, with its own security review.

Same-origin cuts both ways: once the control plane answers on the platform's
hostname, script running in the platform's pages runs with the signed-in
user's access to Science's API. Switch `OPEN_SCIENCE_PUBLIC_URL` only after the
host platform's P0 security items have shipped and been confirmed in
production; they are prerequisites for this switch, not follow-ups to it.

The platform's own hostname is the only public name needed: the Science host does not
have to be reachable from the internet under a name of its own.

### Handing a question to deep research (「转为深度研究」)

Fusion plan §9.5: from a quick answer, the shell hands the question, the
sources already found and the premises assumed to a new research conversation
whose first message carries a 「来自 AI 搜索」 card. Off unless
`OPEN_SCIENCE_RESEARCH_HANDOFF_ENABLED=true` (it answers
`503 research_handoff_disabled` otherwise).

```text
POST /api/research/handoffs          session cookie + X-Open-Science-CSRF, like every write
{
  "question": "…",                   1–4000 characters
  "sources": [                       0–20
    { "title": "…",                  1–300
      "url": "https://…",            optional, http(s), no credentials
      "doi": "10.…/…",               optional
      "pmid": "12345678",            optional
      "quote": "…" }                 optional, 1–500: the sentence that supported the answer
  ],
  "premises": ["成人", "非妊娠"],     0–10, each 1–100
  "projectId": "…",                  optional: the person's chosen project (default: the request's)
  "capabilityId": "…"                optional: bind the conversation to this capability (e.g. the
}                                    one POST /api/routing/decision named); absent, the router decides
201 { "data": { "projectId", "sessionId", "draft", "binding", "card": { "title", "premises", "sources" } } }
400 research_handoff_invalid · research_handoff_capability_invalid   404 project_not_found
```

`draft` is the first message: the question, then the card as a Markdown
quote block — 「来自 AI 搜索」, the premises, and each source with its
identifiers and quoted sentence. The route binds the conversation
(`sessionId`, in `projectId`) and writes nothing else; nothing is dispatched.
The conversation opens the way every new one does, and the person's send starts
it through the one prompt path (`POST /api/agent-runs/dispatch`, with its
routing, spend limits and 灵豆 checks):

- **The Vue shell's own frame** (`useRuntimeFrame`): select `projectId`, then
  open a `create` intent with `sessionId` and `draft`.
- **The Science app**: navigate to `/app/handoff#<payload>`, where the fragment
  is the request body's JSON in base64url (`handoffFragment` in
  `apps/web/src/lib/researchHandoff.ts`). The page calls the endpoint, moves the
  shell to the project and opens the conversation with the card in its
  composer. The fragment never reaches a server log.

## Production OIDC

Register this exact redirect URI with the identity provider:

```text
https://science.example.com/api/auth/oidc/callback
```

Set the non-secret identity-provider values in `deploy/web/.env`:

```bash
OPEN_SCIENCE_AUTH_MODE=oidc
OPEN_SCIENCE_OIDC_ISSUER=https://id.example.com/realms/research
OPEN_SCIENCE_OIDC_CLIENT_ID=open-science
OPEN_SCIENCE_OIDC_CLIENT_AUTH_METHOD=client_secret_basic
OPEN_SCIENCE_OIDC_SCOPES="openid profile email"
OPEN_SCIENCE_OIDC_LABEL="Research SSO"
OPEN_SCIENCE_OIDC_ALLOWED_GROUPS=researchers
OPEN_SCIENCE_OIDC_GROUP_CLAIM=groups
OPEN_SCIENCE_OIDC_ALLOWED_EMAIL_DOMAINS=example.edu
```

`OPEN_SCIENCE_OIDC_ALLOWED_GROUPS` and
`OPEN_SCIENCE_OIDC_ALLOWED_EMAIL_DOMAINS` are optional admission controls. A
configured group list requires at least one exact value in the configured ID
Token claim. A configured email-domain list requires `email_verified=true` and
an exact domain match; suffix matching is not used.

Generate owner-only Docker secret files without writing secret values to the
Compose environment file or command output:

```bash
OPEN_SCIENCE_OIDC_CLIENT_SECRET="$(pass show open-science/oidc-client)" \
pnpm configure:oidc

pnpm check:oidc
```

The command creates separate `oidc-client-secret.txt` and
`oidc-flow-secret.txt` files under `OPEN_SCIENCE_OIDC_SECRETS_DIR`. The flow
secret protects a short-lived AES-256-GCM correlation cookie and must not equal
the provider client secret. Existing files are not overwritten unless the
operator deliberately uses `pnpm configure:oidc -- --rotate`; rotation
invalidates only OIDC flows currently between redirect and callback.

Start with the OIDC overlay:

```bash
docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.oidc.yml \
  --profile tls up -d --no-build --pull never
```

For the public individual-account technical profile, add the fail-closed SaaS
overlay. It requires external backup ownership and completed restore-drill
acknowledgements, and `/api/ready` verifies the complete profile:

```bash
docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.oidc.yml \
  -f deploy/web/docker-compose.saas.yml \
  --profile tls up -d --no-build --pull never
```

The hosted Settings page reads `/api/auth/methods` and presents only the
configured SSO action in OIDC mode; the local username/password form and local
login endpoint are disabled. Application logout revokes the Open Science
session but does not promise to terminate the identity provider's browser-wide
SSO session because provider tokens are intentionally not retained.

For target-host smoke testing, sign in through the browser, provide only the
short-lived `os_session=...` cookie through
`OPEN_SCIENCE_SMOKE_SESSION_COOKIE_FILE`, and run `pnpm smoke:deployment`.
The smoke tool fetches the CSRF token from `/api/me`, never prints the cookie,
and rejects values that are not an exact Open Science session cookie. Remove
the temporary cookie file immediately after the run.

For real DSH runtimes, readiness fails unless host mode is explicitly
allowed or Docker mode has a reachable, release-matched Runtime Controller and
a configured runtime image. In production Docker runtime mode, any
`OPEN_SCIENCE_RUNTIME_NETWORK_MODE`
other than `none` requires both
`OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS=true` and
`OPEN_SCIENCE_RUNTIME_NETWORK_EGRESS_POLICY_ACK=true`. The first is the
technical opt-in; the second confirms that outbound filtering, network logging,
data-flow risk, and incident-response ownership have been reviewed. The
acknowledgement is a deployment gate, not a substitute for firewall/proxy
controls or network telemetry. Production Docker readiness also
verifies the configured runtime image with `docker image inspect`. For
production, the inspected image ID and the image's
`io.open-science.runtime.version` / `io.open-science.uv.version` labels must
match the mounted deployment release manifest; only checking that a tag exists
is not sufficient. Those two labels are deliberately kernel-neutral: the gate
used to read `io.open-science.opencode.version`, which a DSH image does not
publish, so readiness failed `runtime_image_metadata_missing` on every DSH
deployment — a check that could not survive the kernel it was gating. Set
`OPEN_SCIENCE_RUNTIME_REQUIRE_IMAGE_LOCAL=false` only if the deployment
deliberately relies on Docker lazy-pulling the image at runtime. Production
readiness rejects `OPEN_SCIENCE_RUNTIME_MODE=mock` unless
`OPEN_SCIENCE_ALLOW_MOCK_RUNTIME=true` is set for an explicit smoke test.

## Docker

```bash
cp deploy/web/.env.example deploy/web/.env
# edit deploy/web/.env, including public URL, non-secret identity settings,
# immutable release id, exact source revision, RFC3339 build time, and images
pnpm configure:local-auth
pnpm check:local-auth

# On the isolated builder: reviewed plan, measured peak and source/base proofs.
pnpm release:images check-build --plan /absolute/release/build-plan.json
pnpm release:images build --plan /absolute/release/build-plan.json
# On the serving host, only after registry forwarding and release smoke exist:
pnpm release:images check-pull --plan /absolute/release/pull-plan.json
pnpm release:images pull --plan /absolute/release/pull-plan.json

# Export the same release/image values to the manifest generator. It inspects
# the two prepared images and writes deploy/web/release-manifest.json.
export OPEN_SCIENCE_RELEASE_ID="2026.07.10-release.1"
export OPEN_SCIENCE_SOURCE_REVISION="$(git rev-parse HEAD)"
export OPEN_SCIENCE_BUILD_CREATED="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
export OPEN_SCIENCE_WEB_CONTAINER_IMAGE="open-science-web:0.1.3"
export OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE="open-science-runtime:dsh-0.2.2-rc.1-uv-0.11.26"
pnpm release:manifest
pnpm verify:release-manifest
# Verify the deployment backup and restore-drill evidence before recreation.
pnpm preflight:host --env-file deploy/web/.env

docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.local-auth.yml \
  --profile tls up -d --no-build --pull never
```

On the production host the TLS edge is the host's own nginx, not the bundled
Caddy profile. Its two EviMed sites are recorded in `deploy/web/nginx/`:
`evimed-science.conf` (ports 80/443, the ACME webroot, gzip, the hour-long
proxy timeouts the event stream needs) and `evimed-runtime-ui.conf` (the kernel
browser application on an origin of its own). The host is shared, so other
products' `include` lines are theirs and appear only as comments.

### A delta release on the serving host

The current production host is released as a delta on its own live release:
`scripts/ops/host-delta-release.sh` seeds the new release directory from the
live one, overlays the files that changed (and applies the deletions an overlay
cannot: the archive is made by `scripts/ops/make-delta-archive.sh`, which writes the
`src/DELETED` list that `apply-release-deletions.sh` applies, and a delta made any other
way is refused), rewrites the release identity and builds both images — web in full,
the runtime through `deploy/runtime-dsh/Dockerfile.delta`, or in full through
the host's mirrors with `EVIMED_RUNTIME_BUILD=full` when the kernel profile's
composition changed (a delta refuses that by design). The release manifest
is then generated for the two image ids and copied into the release directory,
and `scripts/ops/host-release-switch.sh <rev>` puts it in front. The switch refuses a
release tree that links out of itself (`release_tree_link_leaves_tree`;
`release-tree-links.mjs materialize` makes such links real files), host ops scripts run
through `host-ops-run.mjs`, which prepares their dependency link or fails by name, the edge's
real-client-address trust is rendered from the tree by `render-nginx-real-ip.mjs`, and
`sweep-orphan-generations.mjs` (dry run first, then `--apply`) retires the personal-skill
generations of projects that no longer exist.

Three rules the switch holds, each from an incident (2026-09-14 to 09-17):

- **Compose runs through `/srv/evimed-science/current`**, which is moved to the
  new release first. Relative bind mounts then name `current/...`; Docker
  resolves the link when a container starts, so Prometheus, Grafana and the
  search proxy survive any number of later releases. Run from the release
  directory, they named one release by absolute path and kept running on files
  that a later cleanup had removed.
- **Only services whose config hash differs from their container are
  recreated.** PostgreSQL and the engines are left alone unless their
  definition changed; the four containers that carry release identity always
  differ.
- **Old releases leave through `release-retention.mjs`**, which keeps the
  newest two, whatever `current` names, and anything a container still mounts
  or was created from. A release directory is never removed by hand.

The exported release values and `deploy/web/.env` must be identical. In a
release pipeline, derive both from one immutable release context rather than
maintaining two independent copies. `pnpm release:manifest` refuses placeholder
release IDs, non-SHA source revisions, invalid timestamps, unversioned or
`latest` image references, missing image IDs, symbolic-link skill/input files,
and undeclared manifest fields. It records the actual Web and runtime Docker
image IDs, exact DSH/uv and monitoring versions, the core skill-pack
digest/file count, and SHA-256 digests of the package lock, package/build
configuration, complete hosted frontend/server/SDK/shared source trees,
Dockerfiles, runtime socket launcher, Compose/Caddy configuration, and
monitoring configuration. Source-tree digests include sorted relative paths,
file sizes, and file digests, so content changes and file additions or removals
all invalidate the manifest; symbolic links are rejected.
`pnpm verify:release-manifest` recomputes those source/skill digests and
re-inspects both images. The generated file is intentionally ignored by version
control and mounted read-only at `/run/open-science/release-manifest.json`.
Production readiness fails if it is missing, invalid, or inconsistent with
service configuration; runtime launch policy also rejects missing or
mismatched provenance when readiness is bypassed.

The Docker image builds the hosted frontend with
`VITE_OPEN_SCIENCE_API_URL=/api` by default. Override the build arg only when
the static frontend and API are intentionally served from different origins.
The Compose file explicitly passes request-body, upload, log-read, queue-depth,
and runtime-count limits from `deploy/web/.env` into the Node service. The
bundled Caddy TLS profile also applies `OPEN_SCIENCE_PROXY_MAX_BODY_SIZE`
before requests reach Node; keep it at least
`ceil(OPEN_SCIENCE_MAX_FILE_BYTES * 1.4) + 8192` for browser/base64 uploads and
align every reverse proxy with host capacity before opening a public endpoint.
The base Compose file publishes the Node API diagnostic socket only as
`127.0.0.1:${OPEN_SCIENCE_API_PORT:-8787}:8787`; Caddy reaches
`open-science-web:8787` over the private Compose network. Keep this mapping on
loopback and enable `--profile tls` on every production startup so public
clients can enter only through ports 80/443 and Caddy's TLS/security boundary.
Do not add a wildcard or host-address API mapping. Host preflight validates
`OPEN_SCIENCE_API_PORT` as a TCP port; change it only to avoid a host-local port
collision.

For a real containerized DSH runtime, build or supply an image named by
`OPEN_SCIENCE_RUNTIME_CONTAINER_IMAGE`. The Compose file defaults to
`OPEN_SCIENCE_RUNTIME_MODE=kernel` and
`OPEN_SCIENCE_RUNTIME_SANDBOX_MODE=docker`. `OPEN_SCIENCE_RUNTIME_MODE` takes
only `kernel` or `mock` now; a deployment still passing `opencode` is refused at
startup by name rather than starting with the value ignored. Only the unexposed
`open-science-runtime-controller` service mounts the host Docker socket. The Web
API mounts a read-only view of a separate control volume and calls the controller over
`/run/open-science-controller/controller.sock`; the controller mounts `/data`
writable (since 2026-10-03: it stages personal-skill validation inputs and keeps
render and validation recovery markers there, and a read-only mount failed both
with EROFS), keeps its own root filesystem read-only, publishes no port, drops
Linux capabilities, and joins only the numeric Docker-socket group verified by
host preflight. This preserves access
to the explicitly mounted socket without restoring broad filesystem
capabilities. The controller creates all runtime launch arguments from its own
deployment configuration. Treat the
controller and Docker host as trusted infrastructure, and do not expose or
proxy the controller socket. By default, production readiness requires the
controller protocol/release identity and runtime capacity limits to match the
API, and requires the runtime image to already exist on the Docker host.
The named-volume isolation requires Docker Engine 26 or newer because that is
when [`volume-subpath`](https://docs.docker.com/engine/release-notes/26.0/) was
added to `docker run --mount`; readiness and runtime launch both reject
older or unparseable daemon versions when `OPEN_SCIENCE_RUNTIME_DATA_VOLUME` is
configured.
Compose gives the application data volume the stable
`OPEN_SCIENCE_DATA_VOLUME` name and passes it as
`OPEN_SCIENCE_RUNTIME_DATA_VOLUME`. Runtime containers mount only the selected
project's existing `volume-subpath`; they do not pass the API
container's `/data/...` path to the host daemon and do not mount another user's
project subtree.
For an existing Compose installation, set `OPEN_SCIENCE_DATA_VOLUME` to its
current volume name or migrate the stopped data volume before first startup;
silently accepting the new default would select an empty volume.

`OPEN_SCIENCE_RUNTIME_TRANSPORT=unix` starts the kernel on container loopback
and uses `socat` to expose it through
`runtime/container-runtime/control/dsh.sock` inside that project's runtime
subpath. The socket file carries the kernel's name on purpose: two kernels speak
different protocols, and a stale socket that still accepts connections is a
runtime that looks alive and answers nothing the caller understands. The API connects to that socket through its own data-volume mount, so a
sibling runtime is not addressed through the API container's `127.0.0.1` and no
runtime TCP port is published. Production readiness rejects an invalid named
volume or a volume-backed runtime configured with the TCP transport.
The runtime's named `internal: true` network can reach the Web service but has
no public route. Model calls and approved public research-source GET requests
therefore use separate authenticated Web gateways. The public-source gateway
reuses the active runtime gateway token and has two modes. A source request
accepts only HTTPS URLs on its exact API allowlist, rejects redirects and
caller-supplied headers, and bounds time and response bytes. A web-read request
(`web_read`) names any public http(s) page: every hop, redirects included,
must resolve to a public address and is connected to exactly the address that
was checked; robots.txt is honoured, the user agent names the product, each
site is paced and all reads share one concurrency cap
(`OPEN_SCIENCE_WEB_READ_*`; `OPEN_SCIENCE_WEB_READ_ENABLED=false` turns the
mode off). A page that needs a browser is rendered only when
`OPEN_SCIENCE_WEB_RENDER_ENABLED=true`: in the deployment's own headless
Chromium when `OPEN_SCIENCE_WEB_RENDER_CDP_URL` names it
(`docker-compose.knowledge.yml` points it at `frontier-browser` over the
`web-render-internal` network), else in the AgentBay cloud browser when
`OPEN_SCIENCE_AGENTBAY_API_KEY_FILE` is set. A local render's browser context
resolves nothing itself: its every connection goes through a proxy the Web
service opens for that render alone, which refuses private addresses, connects
to the address it checked and stops at `OPEN_SCIENCE_WEB_RENDER_MAX_BYTES`. Keep
`OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS=false`; adding a source to the
catalog or mapping it to a Skill does not connect it through this gateway.
The repository includes a runtime image definition (`deploy/runtime-dsh/`) that
downloads the pinned Node and `uv` binaries for `linux/amd64` or `linux/arm64`,
installs the pinned DSH kernel from npm, and copies this repository's
`packages/socket` bundle in as the kernel's plugin composition. BuildKit supplies the target architecture, so a native ARM64 build cannot
silently fall back to AMD64 artifacts. Asset downloads use bounded
connection/low-speed timeouts, retry transient failures, and resume partial
release archives. The image verifies each archive against an
architecture-specific SHA-256 build argument before extraction, verifies the
selected uv MIT license text, and preserves those texts under
`/usr/share/licenses`. The npm install is additionally pinned in time by
`DSH_PUBLISHED_BEFORE`: since 0.1.7 `@deepseek-ai/dsh` declares its 73 kernel
subpackages exactly, but cordis, its loader plugins and schemastery are still
ranges, so naming an exact version still floats part of the tree — asking the
registry for the tree as it stood at that instant is the only way to install
what the pin was tested against. The cutoff is written once, as `dsh.publishedBefore`
in `deps-version.json`, and it is computed, never typed: `node scripts/ops/kernel-install.mjs
cutoff --write` resolves the closure with npm, reads each member's publish instant from the
registry and records the latest plus one minute (the rule it replaced, the CLI's own instant plus
an hour, fenced a re-published subpackage out of the first 0.2 candidate's closure).
`cutoff --check` — the `kernel-seams` workflow and `pnpm check:kernel-cutoff` — fails when the
recorded instant is not the computed one. Both runtime Dockerfiles and the nightly seam check
(`scripts/ops/kernel-install.mjs`) read the same instant. When changing any version, update every matching
archive and license digest in the same reviewed release change; a mismatched
asset fails the image build. For a production release, prepare it on the verified
isolated builder through `release:images`; do not run a Compose build here.

The image also installs the complete native LoopX bundle and its CLI/workflow
skills from the digest-bound `loopx` entry in `deps-version.json`. Use `/loopx`
in a conversation to start goal tracking; its native GoalBar supports pause and
resume. The control plane takes up a goal a release or a crash interrupted and
pauses one that leaves no file or reaches its spend limit (see the runbook's long
research goals section). `OPEN_SCIENCE_LOOPX_ENABLED=false` disables its hosted driver and skill
root after recreating the controller and project runtimes. Bootstrap is done
at build time; `/loopx-init` only verifies the installed tools. The published
driver needs the recorded DSH tool-result envelope adaptation in
`deploy/runtime-dsh/loopx-compat.mjs`; it is applied before sealing, with a
receipt, and never modifies a serving installation. The same small adaptation
passes a verified Pause action into the current model step as user context,
without waking an idle session or cancelling its checkpoint. The plugin release
declares a DSH range that ends below 0.2.1, and the kernel skips a bundle outside its
range at install and at every start: the build grants the kernel's own exact-version
exemption (`dsh plugin allow-version … --accept-risk`) for exactly the pair recorded in
`loopx.compatibility.dshVersionExemption`, only for the archive whose sha256 is the pin
(`loopx-compat.mjs --grant-exemption`); the profile's `compatibility.json` is sealed with
the seed and synced to every project volume. Moving either pin fails the build by name
until the pair has been run again and recorded. GoalBar requests retain
project/session authorization and automatic turns enter the existing run and
usage ledgers with `loopx-continuation` provenance. Goal state stays in the
project's `.loopx` registry and `.codex/goals/` workspace files. Calendar agendas, research memory, evidence and
statistical engines retain their existing owners. Optional upstream Explore
and Reward Memory commands are installed; they do not provision another model
provider or another research-memory store. Pause prevents later continuations;
the current turn may finish its checkpoint. The normal conversation Stop action
cancels the running turn.

The model's skill catalogue keeps LoopX's entry skill and `loopx-project` only; the build drops the CLI's six
repository-management workflows and names them in `installation.json` (R19, CLI 1.4.0), and takes out of the kept `loopx-project` the three pointers
it has to `loopx-doc-registry`, one of the dropped six (`loopx.compatibility.skillEdit` in `deps-version.json`: a digest-bound edit of that one file,
written back to the CLI's readback manifest, recorded in `installation.json` as `edits`; R19.2). The 「循证 GEO」 method
pack is a skill root of a GEO project's runtime alone: the control plane decides per project and sends
`geoSkills` to the runtime controller, whose protocol is **17** (the project's disabled platform skills and client bundles derived from the verified manifest since 2026-10-25; public attendance verification at 16; the OpenViking compile observation at 15; GEO scope since protocol 14) — a control plane and a controller of
different protocol versions refuse each other at the first health call, so a release recreates the web service
and `open-science-runtime-controller` together (the switch does: both images change). The web image carries the
pack's **index** only (`runtime/skills/geo-private/geo-pack-index.json`, names and one sentence each), which a
public CI build writes empty; the release step that lays the owner's pack over the runtime image also writes the
index to `<dataDir>/.openscience/geo-pack-index.json`, which the skills page reads where the image's lists none.

Two levers of R19, both off by default:

| Variable | Default | What it is |
|---|---|---|
| `OPEN_SCIENCE_RUNTIME_ASK_USER_MODE` | `attended` | How the question tool waits: `attended` holds the turn until the person answers or the run stops; `timed` returns "pending" after the wait the model chose (120 s by default), lets it carry on with work that does not depend on the answer, and takes a late answer as a message of its own kind (`user-question-reply`). One-way door: a conversation that took a timed answer cannot be read below the 0.2.0-rc.2 pin. Recreate the controller and project runtimes after changing it. Measured on 21 live samples (r19-upstream2a): equal when the person answers, better only when nobody does, 50–60% more requests otherwise — so `attended` stays the default. |
| `OPEN_SCIENCE_VCR_STEPS_IN_STUDY_SESSION` | `false` | A 虚拟临床研究 step that runs while the researcher's runtime is open is a turn of the study's own conversation (the sentence they read, the assistant's work, the result) instead of a hidden programme session; a closed runtime, a missing conversation or something waiting in it keeps the hidden session. Production sets it `true` from R19 (accepted on the real 0.2.1-rc.2 kernel by the integrated acceptance, 2026-10-17); the code default stays off for a deployment that has not walked it. |
| `OPEN_SCIENCE_VCR_EVIDENCE_SECOND_READ_ENABLED` | `true` | A second, independent reading of the passage an extracted number was read from (虚拟临床研究, algorithm round E1): Flash through the control plane's model client under the purpose `vcr` is given the same preserved text and told what to look for, not what the first reading found; code compares the two, an agreement is silent and a disagreement is a warning on the card with both numbers and the quotation. The first value stands whatever the second says; a reading that fails, times out or has nothing to read changes nothing. About 1,500 input and 80 output tokens per stored value (about CNY 0.002). `OPEN_SCIENCE_VCR_EVIDENCE_SECOND_READ_TIMEOUT_MS` (3000–120000, default 20000) is the deadline of one reading. |

The annotation bundle chooses its interface language by an exact match of the kernel's
locale id (`zh`, `en`, `ru`; anything else is English), and the product's locale id is
`zh-x-evimed`. One byte-verified, build-time edit of the pinned bundle's `client.js`
(`deploy/runtime-dsh/annotation-compat.mjs`, recorded with its digest, reason and end
date as `dsh.annotationCompatibility` in `deps-version.json`) makes it choose by the
primary language subtag, so the toolbar, the editor and the block written into the
prompt stay Chinese. A changed upstream byte fails the image build by name; the edit is
re-applied over its own output without change and leaves a receipt next to the file.

Prepare and verify the image before marking the service healthy, or set
`OPEN_SCIENCE_RUNTIME_REQUIRE_IMAGE_LOCAL=false` if your deployment policy
allows runtime lazy pulls. For local API smoke tests without a real agent image
or TLS endpoint, set `NODE_ENV=development`, `OPEN_SCIENCE_PUBLIC_URL` to the
local HTTP origin, `OPEN_SCIENCE_RUNTIME_MODE=mock`, and
`OPEN_SCIENCE_ALLOW_MOCK_RUNTIME=true` in `deploy/web/.env`.

After the service is running, execute the deployment smoke test from a trusted
operator machine. It validates `/api/health`, `/api/ready`, the readiness
security and observability sub-checks, protected `/api/ops/metrics`, login, CSRF,
project creation, file upload/read/preview/download, and can optionally start
the runtime, verify proxied SSE, and stop the runtime cleanly:

```bash
OPEN_SCIENCE_SMOKE_BASE_URL=https://science.example.com \
OPEN_SCIENCE_SMOKE_USERNAME=admin \
OPEN_SCIENCE_SMOKE_PASSWORD="$(pass show open-science/admin-password)" \
OPEN_SCIENCE_SMOKE_METRICS_TOKEN="$(pass show open-science/metrics-token)" \
pnpm smoke:deployment
```

To include runtime startup, proxied SSE, and runtime stop verification, set
`OPEN_SCIENCE_SMOKE_RUNTIME=true`. In production this should only be run after
the DSH runtime image has been built or pulled on the Docker host and the
runtime is using the intended transport and network policy. The default smoke
does not send a model prompt and therefore runs with `--network none`.

The smoke script requires HTTPS for non-local targets unless
`OPEN_SCIENCE_SMOKE_ALLOW_HTTP=true` is set for a controlled development
endpoint.

The runtime manager names containers as `open-science-...`, labels them with
`open-science.web.runtime=true`, removes previously attached stale containers
during server startup, and removes a stale same-project container before a new
runtime launch and on `stop_runtime`/`restart_runtime`. Server-start cleanup
records `startup_orphan_cleanup` or `startup_orphan_cleanup_failed` in the
selected project's runtime log; per-launch cleanup failures still stop startup
with `runtime_cleanup_failed` and record `cleanup_failed`. It also schedules an
idle stop after
`OPEN_SCIENCE_RUNTIME_IDLE_TIMEOUT_MS` when no browser proxy request or SSE
stream is active, so abandoned project runtimes do not remain attached
indefinitely. Each attached runtime also gets a non-overlapping periodic project
usage scan controlled by `OPEN_SCIENCE_RUNTIME_QUOTA_CHECK_INTERVAL_MS`;
over-quota runtimes are stopped, and scan failures stop the runtime with a
sanitized `quota_check_failed` event. When an active workspace changes, the
current project runtime is stopped, including an in-flight start once it
finishes. The next start recreates the container with the new workspace mounted at
`/workspace`. Under Compose this is a project-only named-volume subpath; a host-
launched API can still use a bind mount. Docker runtimes also set
`no-new-privileges`, drop
Linux capabilities by default, apply a pids limit, run with a read-only root
filesystem, provide a bounded tmpfs at `/tmp`, and reject `host` or
`container:*` networking unless
`OPEN_SCIENCE_ALLOW_RUNTIME_HOST_NETWORK=true`. In production, `bridge`,
custom, host, or shared-container Docker networks also require
`OPEN_SCIENCE_ALLOW_RUNTIME_NETWORK_EGRESS=true` and
`OPEN_SCIENCE_RUNTIME_NETWORK_EGRESS_POLICY_ACK=true`. The supplied Compose and
Linux CI profiles use `OPEN_SCIENCE_RUNTIME_NETWORK_MODE=none`; HTTP/SSE remains
reachable over the Unix socket. Do not use the bridge escape hatch for untrusted
workloads until outbound destinations are restricted or independently logged.
The writable container paths
are the selected project workspace, `/runtime` for kernel state, and the
configured tmpfs. `OPEN_SCIENCE_RUNTIME_PROXY_CONNECT_TIMEOUT_MS` bounds the
initial upstream connection. Non-streaming runtime responses are buffered
only up to `OPEN_SCIENCE_MAX_JSON_BYTES` and must complete within
`OPEN_SCIENCE_RUNTIME_PROXY_REQUEST_TIMEOUT_MS`; SSE event streams remain
long-lived and are controlled by browser disconnects plus the runtime idle
timer. Browser-direct shell proxying to `/session/:id/shell` is
disabled unless `OPEN_SCIENCE_ALLOW_DIRECT_SHELL=true`; host-mode runtimes also
require `OPEN_SCIENCE_ALLOW_HOST_SHELL=true`, so direct shell cannot be enabled
by a browser-side UI change alone. `OPEN_SCIENCE_RUNTIME_CONTAINER_USER` can
run the runtime container as a non-root UID/GID after the mounted data volume
permissions have been verified for that identity.
The runtime image bakes its skill roots in at build time, so there is no
per-project copy step to disable. `OPEN_SCIENCE_RUNTIME_SKILL_DIRS` is a
comma-separated allowlist of reviewed skill-pack directories, and it now feeds
only the release manifest's skill-pack digests — the record a deployment is
verified against. **Emptying it does not disable a deployment path; it blanks
those digests**, which is why the earlier instruction to clear it has been
removed rather than reworded. Do not add external skill packs to that list until
their hosted-use license and notices have been reviewed.

Host-mode runtime is for trusted development or explicitly accepted
single-host deployments only. When host mode is enabled, startup reads
`.openscience/runtime-state.json` and attempts to terminate a stale same-project
kernel PID only if the process command line still matches the configured kernel
command. This is a cleanup aid, not a replacement for a
container or worker sandbox.

### The memory dashboard (记忆胶囊 总览)

`/app/memory/overview` is where 记忆胶囊 lands: one data page of what the platform remembers and knows about a researcher — five
counts (关于你, 项目, 做法, 收到的, 知识), a chart of what changed over time with the table of changes under it, and, when there is
enough to see, the relation graph and the topics. The memory map's own address, `/app/memory/map`, only redirects to it. Everything
the page draws of memory comes from one read-only document, `GET /api/memory/map?include=summary,facets,nodes,edges,buckets,events`,
derived when read from the memory store, the knowledge base and the learned methods; it writes nothing, and it holds only what a
card, the graph or the chart reads (no radar, no lineage and no activity calendar are computed). It follows
`OPEN_SCIENCE_MEMORY_ENABLED` unless `OPEN_SCIENCE_MEMORY_MAP_ENABLED` is set; off, its routes answer 503 `memory_map_disabled` and
the page is hidden. A source that cannot be read costs its own part of the document and is named in `missing`; the page then says
that part was not read and never draws it as zero.

The topics are the one part that calls a model: one Flash call (charged to the account as memory extraction, caps included)
groups the account's memories into topics when they changed. `OPEN_SCIENCE_MEMORY_TOPICS_ENABLED` switches that off,
`OPEN_SCIENCE_MEMORY_TOPICS_DAILY_RUNS` (default 4) is the most groupings one account may have made in a day, and
`OPEN_SCIENCE_MEMORY_TOPICS_MIN_MEMORIES` (default 12) is how many memories there must be before there is anything to group. A
researcher's rename, merge or dismissal of a topic costs no call and is kept through every regrouping; the grouping lives in
`evimed_memory.topic_sets` and goes with the account and with a memory reset.

### OpenViking as an engine (v0.5.3)

Until 2026-10-13 the `evimed-openviking` service was a derived recall index and nothing else. It is now also an engine: it
extracts an account's memory from sessions with its own templates, holds the documents pushed to it as resources, and compiles
them into pages and a graph with the two official skills. What it holds for those is original — see "The OpenViking volume" under
Data Backup and Restore. The records PostgreSQL owns (research memory, capsule facts) are still only indexed there.

What the deployment adds to the service (`deploy/web/docker-compose.yml`, `deploy/web/openviking/`):

- **The bot.** `OPENVIKING_WITH_BOT=1` starts the built-in VikingBot, the runtime of Compile, bound to the container's loopback,
  and the image's own entrypoint starts it. Since v0.5.1 the server forwards the caller's account and user to it itself, so the
  identity shim, its entrypoint wrapper and `compile_api.base_url` of the v0.5.0 pin are gone and the rendered `ov.conf` has no
  `compile_api` section. Left out, the server polls its local Compile endpoint every 30 s: a finished compile is seen up to 30 s
  late, which a round that takes minutes does not notice (`compile_api.base_url` on the bot's loopback with
  `poll_interval_ms: 5000` would make it 5 s; it has not been probed). A compile that names another user's root is refused by the
  engine (403); one that names the account-shared `viking://resources/…` or `viking://agent/…` roots is not, so
  `OpenVikingResources.submitCompile` refuses every root outside the acting user's own resources.
- **The memory templates.** `deploy/web/openviking/memory-templates/` — ten types, the platform's keep / never-keep policy
  written in the engine's template language — is bind-mounted read-only at `/app/memory-templates`. A missing mount is silent
  upstream (the server falls back to its built-in types), which is why the control plane checks it.
  `OPEN_SCIENCE_MEMORY_TEMPLATES_DIR` selects that default, `memory-templates-extraction-v2`, or
  the opt-in `memory-templates-next`. In this release the first two retain the production bytes.
  Only `next` carries the November 17 history, optional project stage, preference scope,
  passing-detail, forget-request and profile-heading rules. Do not make it default before an
  attribution comparison against the production templates on the same sessions; higher retention
  alone is insufficient, because assistant suggestions must not become user rules or preferences.
- **The model path.** The engine's `vlm` is this deployment's own model gateway (`http://open-science-web:8787/internal/model/v1`),
  reached over `memory-recall-internal` with a service bearer; the DeepSeek key stays in the control plane. Extraction and
  summaries are booked under the usage purpose `memory-extraction`, Compile rounds under `knowledge`, both to the platform
  account's internal project `evimed-openviking`, never to a researcher.

| Variable | Default | What it is |
|---|---|---|
| `OPEN_SCIENCE_OPENVIKING_MODEL_KEY_HOST_FILE` | `./secrets/openviking-model-key.txt` (required) | The service bearer, generated by `pnpm configure:production-state`; rendered into `ov.conf` and copied into the secrets volume as `model-key`. |
| `OPEN_SCIENCE_OPENVIKING_MODEL_KEY_FILE` | `/run/openviking-secrets/model-key` (set by compose) | Where the control plane reads it. Unreadable or absent, the caller is off and `memoryIndex.engine.facts.modelKey` names why. |
| `OPEN_SCIENCE_OPENVIKING_MODEL_DAILY_BUDGET_CNY` | `50` | The platform's money for the engine's model calls per rolling 24 hours, for each purpose on its own (extraction, Compile), so a compile cannot stop memory; `0` is no cap. A refused call answers 402 with the body code `insufficient_quota`, which the engine reads as an exhausted quota and does not retry (any other refusal it does not recognise it retries): a commit refused here is extracted only if it is replayed. Counted in `open_science_openviking_model_requests_total` and `open_science_openviking_model_budget_cny`. |
| `OPEN_SCIENCE_OPENVIKING_ENGINE_CHECK_MS` | `1800000` | How often the engine's facts are re-read (five minutes while one is failing). |
| `OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED` | on when the engine is the deployment's index | Resources, Compile, the wiki and the graph. |
| `OPEN_SCIENCE_KNOWLEDGE_PAGES_MIN_SOURCES`, `OPEN_SCIENCE_KNOWLEDGE_PAGES_DEBOUNCE_MS` | `1`, `600000` | When a project is compiled: after its documents changed and stayed quiet this long, once this many of them are readable. |
| `OPEN_SCIENCE_KNOWLEDGE_PAGES_DAILY_LIMIT_CNY`, `OPEN_SCIENCE_KNOWLEDGE_PAGES_WEEKLY_LIMIT_CNY` | `10`, `40` | The account's `knowledge` caps: what its compile tasks used, from the tokens the engine reports when each ends; `0` is no cap. A round is not started past them. |
| `OPEN_SCIENCE_KNOWLEDGE_PAGES_TASK_TIMEOUT_MS` | `1800000` | How long one compile task may run before the engine is asked to cancel it (one minute to two hours). |
| `OPEN_SCIENCE_KNOWLEDGE_PAGES_POLL_MS`, `OPEN_SCIENCE_KNOWLEDGE_PAGES_LEASE_MS` | `5000`, `900000` | How often a running compile task is asked how far it is, and how long the page worker holds a project's compile job before another worker may take it over. |
| `OPEN_SCIENCE_KNOWLEDGE_GRAPH_ENABLED` | `true` | Whether the `knowledge-graph` compile follows the wiki's; off compiles the wiki only. |
| `OPEN_SCIENCE_KNOWLEDGE_SOURCE_SYNC_RECONCILE_MS` | `900000` | How often every project's readable documents are compared with the engine's copies and repaired. One changed document is pushed at once by its own job; this is the net under that. |
| `OPEN_SCIENCE_DOCUMENT_MEMORY_ENABLED` | `false` | Whether each readable document's summary and key claims are written into the memory capsule's `sources` layer. Off since 2026-10-13; off stops new writes only. |
| `OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_ENABLED` | `true` | The control plane commits a native account's engine session a few seconds after an attended turn (`nativeTurnCommit.mjs`), through the memory gateway's own commit path. The plugin commits only at 20000 pending tokens or when its session is disposed, so without this a short conversation reaches extraction when the engine's idle commit fires (15 to 20 minutes of silence) or the runtime is released. Automated, scheduled, LoopX and sub-agent turns never start one. A commit that finds something pending is one extraction call under `memory-extraction`. |
| `OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_DEBOUNCE_MS`, `_SETTLE_MS`, `_ATTEMPTS` | `8000`, `2000`, `4` | The quiet before the commit (the plugin's writes of the turn are asynchronous; a person who writes again within it makes one commit of two turns), then up to `_ATTEMPTS` reads of the engine's session `_SETTLE_MS` apart until two agree; nothing pending after all of them is "nothing pending". |
| `OPEN_SCIENCE_NATIVE_MEMORY_TURN_COMMIT_CONCURRENCY`, `_MAX_SCHEDULED` | `2`, `1000` | Commits in flight at once, and conversations waiting for their quiet; a conversation over the bound is not scheduled and is counted `dropped` (the engine's idle commit still takes it). Counted in `open_science_native_memory_turn_commits_total{outcome}`. |
| `OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_ENABLED`, `OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_INTERVAL_DAYS` | `true`, `7` | The native 重读旧记忆: the engine's own `compile --skill memory` over an account's memories root, at most once per interval and only after the account's files changed, recorded as overlay revisions of actor `engine` (undoable). On since the lab probe of 2026-10-24; each run is model calls of the engine's, booked as `memory-extraction` on the engine's daily budget (`docs/WEB_OPERATIONS_RUNBOOK.md`, "Memory, the capsule and the learning loop"). |
| `OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_ENABLED`, `OPEN_SCIENCE_NATIVE_MEMORY_REJECTION_JUDGE_DAILY_CALLS` | `true`, `40` | Whether one Flash call per commit judges if a line the engine wrote again says what the person had removed, in other words, and how many such judgements an account may have per UTC day. Off, only a line that contains a removed one is refused; the removed line's normalised words stay on its rejection row either way. |
| `OPEN_SCIENCE_MEMORY_IMPORT_OFFERS_PER_HOUR` | `5` | 「从其他 AI 导入」 on the memory page (`nativeMemoryImport.mjs`): the person pastes what another assistant remembered (8,000 characters), one Flash call (`memory-extraction`, thinking off, charged to the account) splits it into first-person statements and names each one's sensitivity tier by `MEMORY_NEVER_KEPT_TEXT`, code drops what carries a credential or cannot be traced to a line of the text, the person reviews the list, and the engine writes what they keep under its own templates. The offers an account may ask for in an hour bound the call (0 refuses every import); counted in `open_science_native_memory_imports_total{outcome}`. |
| `OPEN_SCIENCE_MEMORY_RESIDENT_CARD_TIMEOUT_MS` | `1500` | How long the opening block waits for the project's card (100–30000); past it the conversation starts without the card and the read counts `timeout`. |
| `OPEN_SCIENCE_CAPSULE_SHARE_ENABLED` | `true` (the API-only overlay: `false`) | Sharing a capsule between accounts: deliveries, share links and sealed files, and the 待收下的分享 shelf. The method pack and the plain file export are not behind it. A private override that pins it `false` wins. |
| `OPEN_SCIENCE_OPENVIKING_BACKUP_STATE_FILE` | `/run/openviking-backup-status/state.json` (set by the backup overlay) | The host's receipt of the engine volume's last capture ("The OpenViking volume", below). Unset, nothing is reported. |
| `OPEN_SCIENCE_OPENVIKING_BACKUP_MAX_AGE_SECONDS` | `90000` | How old the last verified capture may be before `checks.backup.openviking` says `openviking_backup_stale` (a notice). |

`/api/ready` reports the engine under `checks.memoryIndex.engine`: `facts.version` (the answering server is the pin),
`facts.modelKey`, `facts.memoryTemplates` (the template directory is loaded and a user's settings read back the ten types),
`facts.skills` (`llm-wiki` and `knowledge-graph` are installed with the pinned bytes; a missing one is installed at start) and
`facts.compileIdentity` (`GET /api/v1/compile/capabilities` says Compile is configured, and one real submission whose source is an
empty directory ends, about 30 s later, with "Compile sources contain no files": the bot ran the task as the caller, and no model was
called). A failed fact is named, lists the feature it degrades under `degraded`, and never fails readiness or a conversation.

A change of the memory layout is a change of `ov.conf` too: `server.user_config_defaults.memory_policy.memory_types` is the
layout's list, rendered by `pnpm configure:production-state`, and an engine left on the old list answers a registered user's settings
with it, so the engine check reads `memoryTemplates=openviking_memory_types_mismatch` and native memory is off behind a green readiness
(2026-11-08, `people` and `notes`). `host-release-switch.sh` therefore runs `configure-production-state.mjs --check` before `current`
moves and stops by name; move the stored file aside, run `configure-production-state.mjs` from the new release (every secret is reused,
only the rendering changes) and switch again.

Moving v0.5.0 to v0.5.1.1 (the pin PR of 2026-10-23; the engine's task store has no migration code, and a volume written by v0.5.1.1
is not readable by v0.5.0, so the way back is the backup and the previous pin, never a downgrade in place): take a verified backup of
the volume (`scripts/ops/openviking-backup.mjs`, engine frozen, restore drilled); drain before the switch — no knowledge round running
(the page worker's queue empty) and `GET /api/v1/observer/queue` reporting nothing pending or in progress — because a task in
flight is the one thing nothing converts; delete `secrets/openviking-ov.conf` and re-run `pnpm configure:production-state` (the stored file is compared byte for byte
and the new rendering has no `compile_api` section: a file left as it was points Compile at the dead shim port and every compile fails; the
generated keys are kept); release through the normal path (the release's compose has no `entrypoint:` override and no shim mounts, so
`evimed-openviking-init` and `evimed-openviking` are recreated from the new image); wait for
`checks.memoryIndex.engine.ok` (the `version` fact says `v0.5.3` on the new pin; `compileIdentity` takes about 30 s and `memoryTemplates` may say
`openviking_registration_pending` for up to ten minutes on a volume the engine registers anew); watch
`open_science_native_memory_turn_commits_total{outcome}` and the `memory-extraction` and `knowledge` spend for 24 h; keep the
pre-upgrade volume copy for seven days.

Moving v0.5.1.1 to v0.5.3 (the pin of 2026-11-05; the rehearsal on a copy of the production volume comes first, and the way back is the backup, as above): the
same steps apply, and the stored `ov.conf` stays valid (its rendering did not change, so it is not deleted). Two differences to expect: the `version` fact says
`v0.5.3` only if the image was built with that tag as its version argument (the rehearsal reads it), and the first start copies the packaged compile skills and memory
templates into each account's `viking://system/` and records a manifest, which takes a moment per account. A write-back to a knowledge page is still refused when the
page is no longer the one that was read, but it is the control plane that decides: v0.5.3 removed the engine's `expected_sha256`, so the page is read again just
before the write and the short window between the two is not closed by the engine any more.

Moving an existing deployment to v0.5.0: back up the volume first (a v0.5.0 write is not readable by v0.4.x; the way back is
the backup), add `OPEN_SCIENCE_OPENVIKING_MODEL_KEY_HOST_FILE` to `.env`, delete `secrets/openviking-ov.conf` and re-run
`pnpm configure:production-state` (it renders the new configuration and generates the model key), then recreate
`evimed-openviking-init`, `evimed-openviking` and `open-science-web`.

### The terminology file (`term_normalize`)

`term_normalize` meets a Chinese diagnosis in a record and an English one in a trial's criteria at the same entity when the deployment holds a
terminology file; without it the tool keeps its built-in table and says so in its answer, so the file is optional and nothing fails for its
absence. It is built once from public sources (pins and digests in `deps-version.json` `terminology`) and the operator's own vocabularies, outside
the repository, and then put into the data volume:

```bash
node scripts/ops/build-terminology.mjs --out /var/lib/evimed/terminology.sqlite --public-dir DIR --fetch --lexicon-dir DIR ...   # inputs: the script's header
node scripts/ops/install-terminology.mjs --file /var/lib/evimed/terminology.sqlite --dry-run                                     # inspect: release, entities, digest
node scripts/ops/install-terminology.mjs --file /var/lib/evimed/terminology.sqlite --container <open-science-web container>      # into open-science-data:/data
node scripts/ops/install-terminology.mjs --status --adapter-url http://127.0.0.1:8026                                              # is it loaded?
```

The install copies through the web container (which writes the volume) beside the name, compares the digest that arrived with the digest sent and
renames; it never makes a hard link. The evidence adapter mounts the volume read-only and reads `/data/terminology.sqlite`
(`EVIMED_TERMINOLOGY_DB`), so it needs no restart. Whether the file is loaded is a readiness fact, `checks.terminology`
(`loaded`, `release`, `entities`, or `reason`; the adapter's `/health` carries the same under `terminology`); it is always `ok`, because a deployment
without the file serves every other workflow. A host runtime reads the file by `OPEN_SCIENCE_TERMINOLOGY_DB` instead (development only).

## Data Backup and Restore

For the current single-node hosted slice, all durable server state is under
`OPEN_SCIENCE_DATA_DIR`. The recommended Compose profile runs the immutable Web
image as a separate backup service. Generate its owner-only secret, validate it,
and enable the overlay:

```bash
pnpm configure:backup
pnpm check:backup

docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.local-auth.yml \
  -f deploy/web/docker-compose.backup.yml \
  --profile backup --profile tls up -d --no-build --pull never
```

The API sees `/backups` read-only and never receives the passphrase. The backup
service sees `/data` read-only, `/backups` read-write, and the passphrase as a
mode-`0400` secret. It publishes no port, drops capabilities, uses a read-only
root filesystem, and records health in
`/backups/.open-science-backup-state.json`. The API waits for the backup
service to be started, not healthy: a backup problem never keeps the site from
starting (on 2026-09-26 and 09-27 a failed start-up backup left the recreated
web container in `Created` and the site answering 502). The API reads the
scheduler's state instead — readiness check `backup` fails with
`backup_scheduler_unhealthy`/`backup_scheduler_stale` and raises
`OpenScienceReadinessCheckFailed` — and `host-release-switch.sh` reports an
unhealthy backup without holding the release.

The scheduler runs every `OPEN_SCIENCE_BACKUP_INTERVAL_SECONDS` and retries after
`OPEN_SCIENCE_BACKUP_RETRY_SECONDS`; after `OPEN_SCIENCE_BACKUP_MAX_FAILURES`
consecutive failures it stays up but waits a full interval before the next
attempt, with its health still failed so readiness and monitoring surface the
outage. It performs a disposable restore
drill every `OPEN_SCIENCE_BACKUP_RESTORE_DRILL_EVERY` successful backups. Size
`OPEN_SCIENCE_BACKUP_TMPFS_SIZE` above the largest decrypted archive and restore
working set; drill plaintext exists only in that container tmpfs.

The scripts can also be run manually before upgrades:

```bash
OPEN_SCIENCE_DATA_DIR=/var/lib/open-science \
OPEN_SCIENCE_BACKUP_DIR=/var/backups/open-science \
OPEN_SCIENCE_BACKUP_RETENTION_DAYS=30 \
scripts/ops/backup-data.sh
```

Production `/api/ready` treats backup ownership as a deployment gate. Use
`OPEN_SCIENCE_BACKUP_MODE=local` when this service runs the provided backup
script. In that mode, set an absolute `OPEN_SCIENCE_BACKUP_DIR` outside
`OPEN_SCIENCE_DATA_DIR`, a positive `OPEN_SCIENCE_BACKUP_RETENTION_DAYS`,
`OPEN_SCIENCE_BACKUP_ENCRYPTION_ACK=true`, and
`OPEN_SCIENCE_RESTORE_DRILL_ACK=true` after the scheduler and restore drills are
owned. The backup overlay sets those two acknowledgements because the scheduler
it adds validates the file-backed passphrase and runs the drill, and readiness
reads the result.
Use `OPEN_SCIENCE_BACKUP_MODE=external` only when platform/object-store backup
and restore drills are managed outside the service container; then set
`OPEN_SCIENCE_BACKUP_EXTERNAL_ACK=true` and
`OPEN_SCIENCE_RESTORE_DRILL_ACK=true`.

The backup script never follows a symbolic link. A link a run made strictly
inside its own workspace (`users/*/projects/*/workspace/…`, the tree a run
works in) is recorded rather than refused: its path and target text go
into the archive's integrity manifest (`links`), the backup prints one
`backup note: workspace symbolic links recorded, not followed: {"count":…,"paths":[…]}`
line, and the scheduler state carries `lastLinksRecorded` and
`lastLinksSample`. The link is not an archive member and is never restored;
whatever it names inside the tree is archived under its own name. A link
anywhere else — the data root, a user or project root, the workspace directory
itself, the native session journals — still refuses the whole backup.

The other entries a run can make there that an archive cannot carry are
recorded the same way, in the manifest's `omitted` list, and left out: a FIFO,
socket or device node (`fifo`, `socket`, `character-device`, `block-device`);
a file or directory the backup may not read (`unreadable`); a name that is not
UTF-8, such as an unzipped GBK archive leaves (`non-utf8-name`, by parent and
the name's bytes in hex; a directory's whole subtree is left out); and a
hard-linked file. A hard-linked file whose every name is inside one workspace
is that workspace's bytes: it is archived once, under the first of its names,
and each other name is recorded as `hardlink` with `of` naming it. One with a
name anywhere else — another project, the runtime's package cache — is not
archived at all, and each of its workspace names is recorded as
`hardlink-dropped`. The backup prints one
`backup note: workspace entries left out of the archive: {"count":…,"kinds":{…},"contentNotArchived":…,"paths":[…]}`
line — `contentNotArchived` counts the `unreadable`, `hardlink-dropped` and
`non-utf8-name` records, whose bytes the archive holds under no name — and the
scheduler state carries `lastOmittedRecorded`, `lastOmittedKinds` and
`lastOmittedSample`. Outside a workspace each of these still refuses the
backup (a socket there is skipped, as it always was). The script writes both a
`.tar.gz` archive and a `.sha256` checksum sidecar. When
`OPEN_SCIENCE_BACKUP_RETENTION_DAYS` is set, it also prunes local
`open-science-data-*.tar.gz` and `open-science-data-*.tar.gz.enc` archives older
than that many days, plus their checksum sidecars. The pruner refuses
symbolic-link backup directories and symbolic-link backup artifacts. Restore
into an empty target directory by default:

```bash
scripts/ops/restore-data.sh \
  /var/backups/open-science/open-science-data-YYYYMMDDTHHMMSSZ.tar.gz \
  /var/lib/open-science
```

Set `OPEN_SCIENCE_BACKUP_PASSPHRASE_FILE` to an owner-only file, or provide
`OPEN_SCIENCE_BACKUP_PASSPHRASE` only to a trusted one-shot process, to produce an encrypted
`.tar.gz.enc` archive. The encryption path uses Node.js `aes-256-gcm` with a
scrypt-derived key, deletes the plaintext archive after encryption succeeds,
and writes the checksum for the encrypted file:

```bash
OPEN_SCIENCE_BACKUP_PASSPHRASE="$(pass show open-science/backup)" \
OPEN_SCIENCE_DATA_DIR=/var/lib/open-science \
OPEN_SCIENCE_BACKUP_DIR=/var/backups/open-science \
OPEN_SCIENCE_BACKUP_RETENTION_DAYS=30 \
scripts/ops/backup-data.sh

OPEN_SCIENCE_BACKUP_PASSPHRASE="$(pass show open-science/backup)" \
scripts/ops/restore-data.sh \
  /var/backups/open-science/open-science-data-YYYYMMDDTHHMMSSZ.tar.gz.enc \
  /var/lib/open-science
```

Encrypted archive/checksum pairs can be copied to S3-compatible object storage.
`object-backup.mjs` defaults to the `aws` executable; override only its executable
path with `OPEN_SCIENCE_OBJECT_BACKUP_CLI`. Supply credentials through the CLI's
standard credential chain, workload identity, or an owner-only process
environment. Credentials, signed query strings, and userinfo are forbidden in
the `s3://` URI and are never added to command arguments by this tool.

Set `OPEN_SCIENCE_OBJECT_BACKUP_URI` to make `backup-data.sh` upload the newly
created archive and `.sha256` sidecar after local verification:

```bash
OPEN_SCIENCE_BACKUP_PASSPHRASE="$(pass show open-science/backup)" \
OPEN_SCIENCE_OBJECT_BACKUP_URI=s3://research-backups/open-science/production \
OPEN_SCIENCE_OBJECT_BACKUP_SSE=aws:kms \
OPEN_SCIENCE_OBJECT_BACKUP_KMS_KEY_ID="$(pass show open-science/backup-kms-key-id)" \
scripts/ops/backup-data.sh /var/lib/open-science /var/backups/open-science
```

The object tool rejects plaintext archives by default, validates every URI/key
segment, refuses symbolic-link/non-regular local artifacts, verifies SHA-256
before upload and after download, caps CLI output, and invokes the CLI with an
argument array rather than a shell. `AES256` and `aws:kms` server-side encryption
flags are supported in addition to the required client-side encrypted archive.
Configure bucket versioning/object lock and lifecycle retention in the object
store; the local retention pruner does not delete remote objects.

Download into an operator-only directory, then use the normal restore or restore
drill so archive traversal/symlink checks still run:

```bash
pnpm restore:object -- \
  s3://research-backups/open-science/production/open-science-data-YYYYMMDDTHHMMSSZ.tar.gz.enc \
  /var/backups/open-science/downloaded

OPEN_SCIENCE_BACKUP_PASSPHRASE="$(pass show open-science/backup)" \
scripts/ops/restore-drill.sh \
  /var/backups/open-science/downloaded/open-science-data-YYYYMMDDTHHMMSSZ.tar.gz.enc
```

The supplied Compose scheduler provides timing, retries, health, encrypted
archive creation, local retention, optional object upload, and restore drills.
The operator still owns workload identity, bucket policy and object lock,
off-host lifecycle, alert routing, and passphrase escrow.

Run restore drills on a schedule without touching production data. The drill
restores into a temporary directory, relies on the same checksum/decryption and
archive-safety checks as normal restore, then deletes the temporary copy:

```bash
OPEN_SCIENCE_BACKUP_PASSPHRASE="$(pass show open-science/backup)" \
OPEN_SCIENCE_RESTORE_DRILL_DIR=/var/tmp/open-science-restore-drills \
scripts/ops/restore-drill.sh \
  /var/backups/open-science/open-science-data-YYYYMMDDTHHMMSSZ.tar.gz.enc
```

To replace an existing non-empty target, stop the Web service first and opt in
explicitly:

```bash
OPEN_SCIENCE_RESTORE_REPLACE=true \
scripts/ops/restore-data.sh BACKUP_ARCHIVE /var/lib/open-science
```

The restore script verifies the checksum when present, decrypts encrypted
archives only after checksum verification, and rejects archive entries with
absolute paths, traversal segments, or symbolic links. It verifies the recorded
workspace links and omitted entries as records and creates none of them (the
restore receipt and the drill report how many); to recreate an alias or a
hard link's other name by hand, read them from the decrypted archive with
`tar -xOzf archive.tar.gz .open-science-backup-manifest.json | jq '.links, .omitted'`. These scripts are a
file-volume recovery path for controlled deployments; production operators
still need to enable the off-host workflow (or an equivalent platform backup),
passphrase custody, and access controls appropriate to their data policy.

To move `OPEN_SCIENCE_DATA_DIR` to a new local path or mounted volume, stop the
Web service first, run the migration against an empty target, then point
`OPEN_SCIENCE_DATA_DIR`, `OPEN_SCIENCE_USERS_FILE`, and
`OPEN_SCIENCE_SESSIONS_FILE` at the new location:

```bash
pnpm migrate:data /var/lib/open-science /mnt/open-science-data
```

The migration script refuses symbolic links in either tree, rejects source and
target path overlap, copies into a temporary directory, verifies the migrated
copy with `diff -qr`, then atomically moves it into place. Existing non-empty
targets are rejected unless the operator has stopped the service and explicitly
opts in:

```bash
OPEN_SCIENCE_MIGRATE_REPLACE=true \
pnpm migrate:data /var/lib/open-science /mnt/open-science-data
```

For TLS through Caddy:

```bash
OPEN_SCIENCE_DOMAIN=science.example.com \
OPEN_SCIENCE_CADDY_VERSION=2.11.4-alpine \
OPEN_SCIENCE_PUBLIC_URL=https://science.example.com \
docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.local-auth.yml \
  --profile tls up --no-build --pull never
```

When raising upload limits in the Caddy profile, raise
`OPEN_SCIENCE_PROXY_MAX_BODY_SIZE` with `OPEN_SCIENCE_MAX_FILE_BYTES`; the
default `73408512` supports the default 50 MiB decoded file limit plus the JSON
base64 envelope.

### The OpenViking volume

The engine's volume is not under `OPEN_SCIENCE_DATA_DIR` and the backup service above never sees it: since v0.5.0 it holds
native memory and compiled knowledge that exist nowhere else, and a consistent copy needs the engine frozen for the moment it
is read, which takes Docker authority no container of this stack holds. So it is captured on the host, by
`scripts/ops/openviking-backup.mjs` run after the platform database's dump by the same timer
(`deploy/host/evimed-postgres-backup-openviking.conf`): `docker pause` for the copy (about a second), an archive encrypted
with the same passphrase and checked file by file against the digests taken while frozen, the newest fourteen kept, each
uploaded with the others when `OPEN_SCIENCE_OBJECT_BACKUP_URI` is set. The backup overlay mounts only its receipt's
directory into the web container (`OPEN_SCIENCE_OPENVIKING_BACKUP_STATUS_DIR`, read-only), and `/api/ready` reports it under
`checks.backup.openviking` as a notice. The host's settings (`OPEN_SCIENCE_OPENVIKING_BACKUP_ENABLED`, `_DIR`, `_MAX_SETS`,
`_MAX_PAUSE_SECONDS`, `OPEN_SCIENCE_OPENVIKING_DATA_VOLUME`, `OPEN_SCIENCE_OPENVIKING_CONTAINER`) are in `.env.example`; the
installation, the restore and its drill are in `docs/WEB_OPERATIONS_RUNBOOK.md` under "Evidence and Recovery".

## Important Boundaries

- Database-backed users, projects, provider keys, and task history are still
  deferred. The current hosted slice uses file-backed `users.json`, a
  file-backed hashed session index, and an in-process task queue with
  file-backed task state; the default user/session state paths reject symbolic
  links and use temporary-file writes before atomic rename. Deleted file-backed
  users are retained as non-secret tombstones to prevent accidental bootstrap
  recreation. This is enough for a controlled MVP, but should be moved behind a
  real identity provider and durable queue before broad public multi-tenant use.
- Hosted privacy, retention, and license readiness are separate go-live gates.
  In particular, do not redistribute bundled third-party skills or runtime
  images until their exact licenses and notices are verified. See
  [`WEB_PRIVACY_AND_COMPLIANCE.md`](./WEB_PRIVACY_AND_COMPLIANCE.md).
- Project isolation is selected by the frontend through `X-Open-Science-Project`.
  Workspaces and runtime roots stay under the authenticated user's data root.
  File APIs scope `root=base` to the current project's workspace root, not to
  every project owned by that user. Non-default projects must be created with
  `POST /api/projects` before commands, file APIs, or the runtime routes can
  use them. `OPEN_SCIENCE_DATA_DIR`, user roots, per-user project containers,
  project roots, project metadata files, project JSONL logs, task/runtime state
  files, active workspace directories, and hosted file APIs do not follow
  symbolic links, including during artifact auto-resolution.
- Container runtime launch is implemented as a Docker sandbox plan with a
  repository runtime-image Dockerfile, but it still requires building or pulling
  the runtime image on a Docker-capable deployment host.
- Real model use requires configuring a server-managed kernel profile and key
  storage. The hosted Settings UI hides provider key, OAuth, custom endpoint,
  and provider-removal controls until encrypted server-side key management is
  implemented. In hosted mode it also treats MCP tooling as
  deployment-managed: users can see sanitized server-managed MCP status, but
  browser-side provisioning/removal controls and local command strings are not
  exposed. The hosted Skills page likewise treats skills as deployment-managed:
  users can inspect the runtime catalog, but cannot install custom skills or
  trigger local tool detection from the browser or command API. The mock runtime is only for
  UI/API verification and is rejected in production unless explicitly allowed
  for a smoke test.
- Back up the `OPEN_SCIENCE_DATA_DIR` volume with `scripts/ops/backup-data.sh`
  or an equivalent encrypted off-host backup process; it contains workspaces,
  provenance, project audit logs, task logs, task state indexes, runtime logs,
  security audit logs, server error logs, and runtime state. The runtime state
  file intentionally omits runtime URLs, passwords, absolute paths, browser
  credentials, and request bodies. Runtime lifecycle audit rows use the same
  privacy boundary and store lifecycle metadata only, not runtime connection
  secrets or host paths.
- Run `pnpm audit:hosted-compliance` before publishing a hosted image or
  changing `OPEN_SCIENCE_RUNTIME_SKILL_DIRS`. The audit verifies the default Web
  image excludes external skills, runtime tool versions are pinned, required
  privacy/license docs exist, and configured runtime skill directories do not
  include locally detected restrictive license files.
- Treat runtime proxy logs as operational metadata only: they include sanitized
  route patterns, status/duration fields, and request/response byte counts, not
  auth headers, cookies, `auth_token` query values, workspace `directory` paths,
  prompts, request bodies, or response bodies. Runtime response headers are not
  treated as trusted browser headers; cookies, auth challenges, hop-by-hop
  headers, and direct runtime redirects are stripped or rewritten by the proxy.
  Built-in log APIs are intentionally bounded tail readers, not full archive
  readers. Uploaded or generated HTML previews are embedded by the
  hosted frontend without `allow-scripts`, so browser-side fallback rendering
  does not re-enable script execution when the server CSP is not the only
  active boundary. Browser file actions download directly through
  `/api/files/download` with the selected project context rather than invoking
  local OS file openers or buffering files in frontend memory.
- Runtime proxy write requests are bounded by `OPEN_SCIENCE_MAX_JSON_BYTES`,
  the same size guard used for non-upload command and task JSON APIs. Browser
  upload bodies and the `upload_file` command are bounded by a JSON envelope
  limit derived from `OPEN_SCIENCE_MAX_FILE_BYTES`; this includes queued
  `upload_file` tasks and uploads targeting either `workspace` or `base` roots.
  These write routes resolve the authenticated user/project context before
  reading upload-sized request bodies. Uploads are then checked again against
  the decoded file size and project quota. Workspace directory listings and
  artifact auto-resolution are bounded by
  `OPEN_SCIENCE_MAX_WORKSPACE_SCAN_ENTRIES` to prevent unbounded file-count
  scans. Project and account archive exports are bounded by
  `OPEN_SCIENCE_MAX_ARCHIVE_ENTRIES` and `OPEN_SCIENCE_MAX_ARCHIVE_BYTES`;
  they return `archive_too_large` before streaming a tarball when the scoped
  export would collect too many entries or too many uncompressed file bytes.
  Project quota usage scans are separately bounded by
  `OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES`; writes, runtime startup, and
  post-runtime quota checks return `project_scan_too_large` if a project tree
  is too large to scan within that guard. `/api/metrics` still responds in that
  case with `project.storage.scanLimited=true`.
  In the bundled Caddy profile, `OPEN_SCIENCE_PROXY_MAX_BODY_SIZE` is the outer
  body limit and defaults to `73408512`, enough for the default 50 MiB decoded
  upload limit plus the JSON base64 envelope. Increase either service-side
  limit only alongside reverse-proxy body limits and monitoring.
- Non-streaming runtime proxy responses are also capped by
  `OPEN_SCIENCE_MAX_JSON_BYTES` and
  `OPEN_SCIENCE_RUNTIME_PROXY_REQUEST_TIMEOUT_MS`, so a stalled or oversized
  upstream kernel JSON response returns a structured proxy error instead of
  holding an API worker connection indefinitely. SSE responses are excluded from
  this request timeout and remain controlled by connection close, proxy
  connection limits, and the runtime idle timer.
- `OPEN_SCIENCE_MAX_PROJECT_BYTES` is enforced for browser/API writes and as a
  runtime quota guard before startup, after proxied runtime requests, and on a
  periodic timer while each runtime remains attached. These quota scans are capped by
  `OPEN_SCIENCE_MAX_PROJECT_USAGE_SCAN_ENTRIES` to keep high-file-count project
  trees from tying up the API process. Periodic runtime scans fail closed when
  this bound is exceeded, but this is still not a kernel-level filesystem quota
  for container writes; production worker hosts should still use volume
  quotas, project-specific filesystems, or an equivalent storage controller to
  hard-stop single-request disk exhaustion.
- The built-in rate limiter is per-process memory. Keep it for the MVP, but add
  reverse-proxy or gateway limits before horizontally scaling the API. The
  bundled production profile requires `OPEN_SCIENCE_TRUST_PROXY=true`; Caddy
  replaces any incoming `X-Forwarded-For` value with its observed remote IP,
  and Node accepts only a valid IPv4 or IPv6 value for the per-client limit key.
  Custom proxies must provide the same overwrite guarantee. Keep the API port
  unreachable to public clients and treat host-loopback diagnostics as a trusted
  operator path.
- Production readiness rejects invalid or disabled resource controls for upload
  size, project quota, workspace/archive/log scan bounds, API/auth/command rate
  limits, command/task/runtime-proxy timeouts, task queue depth, active task
  limits, runtime proxy connection limits, the runtime quota-monitor interval,
  attached-runtime limits, and Docker runtime CPU/memory/pids limits. It also rejects obvious inconsistencies such as
  `OPEN_SCIENCE_MAX_FILE_BYTES` exceeding `OPEN_SCIENCE_MAX_PROJECT_BYTES`.
- Production readiness rejects missing backup ownership. Local backups must use
  an absolute backup directory outside `OPEN_SCIENCE_DATA_DIR`, positive
  retention days, encrypted archives, and restore-drill acknowledgement;
  externally managed backups require explicit external-backup and restore-drill
  acknowledgements.
- CORS is exact-origin allowlisted. With no `OPEN_SCIENCE_CORS_ORIGINS`,
  development mode allows localhost frontends and production mode only allows
  the origin from `OPEN_SCIENCE_PUBLIC_URL`. If static assets and API are split
  across domains, set `OPEN_SCIENCE_CORS_ORIGINS` to the frontend origin list;
  do not use a wildcard with cookie sessions. In production, each entry must be
  an exact HTTPS origin such as `https://app.example.com`; entries with paths,
  trailing slashes, `http://`, `localhost`, `null`, or `*` are readiness
  failures. The same list is the set of frontends that may sign a visitor in
  (`/api/auth/login`, `/api/auth/register`, the EviMed session exchange): a page
  on any other site is refused with `csrf_required`.
- The built-in metrics endpoint is request/response only. For production
  operations, scrape `/api/ops/metrics` with a deployment-owned bearer token and
  connect it to monitoring retention, alerts, and dashboards that do not ingest
  research file contents. In addition to readiness/process/task/runtime gauges,
  the endpoint emits counters by normalized route/method/status/error code and
  route-level request-duration histograms. Concrete project IDs, file paths,
  query strings, bodies, prompts, users, and credentials are not metric labels.
  Production `/api/ready` rejects a missing, shorter than 32-byte,
  whitespace-padded, obvious placeholder, conflicting token source, unreadable
  token file, or symbolic-link token file. Configure exactly one of
  `OPEN_SCIENCE_OPERATOR_METRICS_TOKEN` and
  `OPEN_SCIENCE_OPERATOR_METRICS_TOKEN_FILE`; the deployment smoke test accepts
  `OPEN_SCIENCE_SMOKE_METRICS_TOKEN_FILE` as well as a direct smoke token.

### Bundled monitoring profile

`deploy/web/docker-compose.monitoring.yml` adds version-pinned Prometheus,
Blackbox Exporter, Alertmanager, and Grafana services. Prometheus scrapes the
protected metrics endpoint, probes `/api/health` and `/api/ready`, evaluates the
rules in `deploy/web/monitoring/open-science.rules.json`, and Alertmanager
delivers every alert to the Web service's own receiver
(`/api/ops/alerts`, over the compose network, with a bearer credential of its
own), which writes it into the inbox of each account in
`OPEN_SCIENCE_OPERATOR_USERS` — and to Feishu for an operator who bound it —
firing and resolved folded into one item per incident. An operator-owned HTTPS
webhook (`OPEN_SCIENCE_ALERT_WEBHOOK_URL`) is optional and receives the same
alerts beside it. `configure-monitoring.mjs --alert-receiver` writes the
credential pair and the route without asking for the other monitoring secrets,
touches nothing that would not change, and the release switch runs it on every
release. Grafana provisions the
`Open Science Operations` dashboard. Prometheus, Alertmanager, and Grafana
consoles bind to `127.0.0.1` by default; expose them only through an authenticated
operator path such as a VPN or SSH tunnel.

Generate the Compose secret files without storing the Grafana password or alert
webhook URL in `deploy/web/.env`:

```bash
export OPEN_SCIENCE_OPERATOR_METRICS_TOKEN="$(openssl rand -base64 48)"
read -rsp "Grafana admin password: " OPEN_SCIENCE_GRAFANA_ADMIN_PASSWORD; echo
export OPEN_SCIENCE_GRAFANA_ADMIN_PASSWORD
read -rsp "HTTPS Alertmanager webhook URL: " OPEN_SCIENCE_ALERT_WEBHOOK_URL; echo
export OPEN_SCIENCE_ALERT_WEBHOOK_URL
(
  cd deploy/web
  sudo -E env "PATH=$PATH" "$(command -v node)" --env-file=.env ../../scripts/ops/configure-monitoring.mjs
)
unset OPEN_SCIENCE_OPERATOR_METRICS_TOKEN \
  OPEN_SCIENCE_GRAFANA_ADMIN_PASSWORD OPEN_SCIENCE_ALERT_WEBHOOK_URL
(
  cd deploy/web
  sudo "$(command -v node)" --env-file=.env ../../scripts/ops/configure-monitoring.mjs --prepare-container-secrets
  sudo "$(command -v node)" --env-file=.env ../../scripts/ops/configure-monitoring.mjs --check
)
```

The same run writes `monitoring/targets/tls.json`, the certificate-expiry
probe list, from `OPEN_SCIENCE_PUBLIC_HEALTH_URL` (the public origin's
`/api/health`, https), which `--env-file=.env` supplies. Rewrite the list alone, without the three secrets, with
`--targets`; `--check` fails with `tls_targets_stale` when the list does not
probe a URL the environment names, and the release switch rewrites it from the
release's `.env` every time:

```bash
(cd deploy/web && sudo "$(command -v node)" --env-file=.env ../../scripts/ops/configure-monitoring.mjs --targets)
```

The generator creates only owner-readable files under
`OPEN_SCIENCE_MONITORING_SECRETS_DIR` (default
`deploy/web/secrets`, ignored by version control). It refuses symbolic-link
directories/files, weak or placeholder secrets, non-HTTPS/local webhooks, and
group/world-readable files during validation. On a Linux Docker host, the
explicit preparation step preserves 0600 permissions and assigns each file to
its container reader (Web UID 0, Prometheus/Alertmanager UID 65534, Grafana UID
472). Generate the other UID 0 service secrets from the same root operator
context so the capability-restricted services can read them. Start the base
and monitoring stacks together:

```bash
docker compose --env-file deploy/web/.env \
  -f deploy/web/docker-compose.yml \
  -f deploy/web/docker-compose.local-auth.yml \
  -f deploy/web/docker-compose.monitoring.yml \
  --profile monitoring --profile tls up -d --no-build --pull never
```

The examples above use local identity. For OIDC, replace
`docker-compose.local-auth.yml` with `docker-compose.oidc.yml`; never load both
identity overlays in the same Compose invocation. Add
`docker-compose.saas.yml` only for an individual-account public profile after
the external recovery and target-host evidence exists.

The default alert set covers metrics loss, health/readiness failure, readiness
sub-checks, sustained API errors, high error ratio, rate-limit pressure, task
queue saturation, runtime capacity, and missing runtime quota monitors. See
`docs/WEB_OPERATIONS_RUNBOOK.md` for response and rotation procedures. The
bundled profile is a single-host baseline, not an independent external monitor:
for public service, send alerts and retained telemetry off-host and add an
outside-in probe that survives total host/network loss.

Example Prometheus scrape configuration:

```yaml
scrape_configs:
  - job_name: open-science-web
    metrics_path: /api/ops/metrics
    scheme: https
    static_configs:
      - targets: ["science.example.com"]
    authorization:
      type: Bearer
      credentials_file: /run/secrets/open_science_metrics_token
```

## Verification

Local checks:

```bash
CI=true pnpm ci:web
pnpm audit:hosted-compliance
pnpm check:local-auth
OPEN_SCIENCE_SMOKE_BASE_URL=https://science.example.com \
OPEN_SCIENCE_SMOKE_USERNAME=admin \
OPEN_SCIENCE_SMOKE_PASSWORD="$(pass show open-science/admin-password)" \
pnpm smoke:deployment
CI=true pnpm --filter @ai4s/server test
pnpm --filter @ai4s/server test:e2e
pnpm --filter @ai4s/web typecheck
CI=true pnpm --filter @ai4s/web test
CI=true VITE_OPEN_SCIENCE_API_URL=/api pnpm --filter @ai4s/web build
```

Root-level shortcuts:

```bash
pnpm test:web
pnpm test:web:e2e
pnpm ci:web
pnpm check:tauri
```

`.github/workflows/web.yml` runs the hosted API tests, frontend typecheck,
frontend tests, hosted frontend build, and a Tauri backend compile check on
pull requests, pushes to `main`/`master`, and manual dispatch. Its dependent
`docker-hosted` job also builds both release-labelled images on Linux, generates
and verifies the deployment manifest from actual image IDs, starts the API and
monitoring Compose profiles, exercises the real hosted DSH connection
boundary with deployment smoke, verifies runtime cleanup, and tears down the
stack. This complements but does
not replace target-host TLS, storage, network, backup, and external
alert-delivery verification.
