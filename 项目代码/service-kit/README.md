# evimed-service-kit

Unified access for EviMed's Python services: one sign-in, one token, one permission
policy, one audit trail. The authority is the control plane
(`OpenScience/apps/server/src/serviceAccess.mjs`, `serviceAudit.mjs`); this package is
what each service runs.

## How a request is authorised

1. The user signs in to the platform as usual. The client then calls
   `POST /api/service-auth/token` (session cookie + CSRF header) and receives a
   short-lived access token (Ed25519-signed JWT, 15 minutes by default).
2. The client sends `Authorization: Bearer <token>` to any service (for a WebSocket,
   the first message is `{"type": "auth", "token": "<token>"}`).
3. The service verifies the signature locally (`EVIMED_AUTH_PUBLIC_KEY_FILE` or the
   key set at `EVIMED_AUTH_JWKS_URL`). When `EVIMED_AUTH_INTROSPECT_URL` is set it
   also asks the control plane whether the login that minted the token still exists
   (cached `EVIMED_AUTH_INTROSPECT_CACHE_SECONDS`, 30 by default): signing out ends
   every token from that login, and a role taken away narrows the token.
4. The route's permission is checked (`require("peer-review.submit")`), then the job's
   owner (`ensure_owner`): a job of another user answers 404 unless the caller holds
   `jobs.read.any` / `jobs.delete.any`.
5. Every operation and every refusal is written to the audit trail: first to a local
   outbox, then delivered in batches to `EVIMED_AUDIT_URL`. Nothing is lost while the
   control plane is unreachable.

## Configuration (environment)

| Variable | Meaning |
| --- | --- |
| `EVIMED_SERVICE_ID` | This service: `peer-review`, `bibliometric`, `mendelian-randomization`, `topic-selection`, `drug-safety`, `meta-analysis` |
| `EVIMED_AUTH_PUBLIC_KEY_FILE` / `EVIMED_AUTH_JWKS_URL` | Where the token public key comes from (one of them is required) |
| `EVIMED_AUTH_INTROSPECT_URL` | `http://open-science-web:8787/internal/service-auth/v1/introspect` |
| `EVIMED_SERVICE_SECRET_FILE` | This service's credential (mode 600), for introspection and audit delivery |
| `EVIMED_AUDIT_URL` | `http://open-science-web:8787/internal/service-audit/v1/events`; unset keeps the trail in local daily files |
| `EVIMED_AUDIT_SPOOL_DIR` | Outbox directory (default `/tmp/evimed-audit/<service>`; mount a volume in production) |
| `EVIMED_TRUSTED_PROXY_HOPS` | Proxies in front of the service, for the client address in the trail (default 0) |
| `EVIMED_CORS_ALLOW_ORIGINS` | Comma-separated origins; default any (no credentials are ever allowed) |
| `EVIMED_FETCH_ALLOWED_HOSTS` | Hosts a service may download client-named files from; empty means none |
| `EVIMED_AUTH_MODE` | `enforce` (default) or `disabled` for local development only |

`pnpm configure:service-auth` (in `OpenScience/`) writes the signing key, the public
key, each service's credential and the digest file the control plane reads.

## File ownership bindings

`evimed_file_user_bindings` is a separate MongoDB collection; it does not add
user fields to `share_search_file`. `FileBindingStore` reads active bindings
and `ensure_indexes()` creates the lookup index and a unique `(user_id,
file_id, source, resource_id)` index. A binding has `user_id`, `file_id`, `state`, `source`, and
`resource_id`; only `state: "active"` permits a read. `user_id` is the exact
canonical decimal string of the original EviMed `sys_user.user_id` signed
BIGINT, and `file_id` is the exact string representation of the MongoDB file
ID. A file can be bound to several users, and a user can be bound to several
files. Independently verified feature evidence is kept as a separate binding
for each source and resource; revoking one binding does not remove another
still-active grant for the same user and file.

The service must obtain the original EviMed ID from a trusted mapping of the
verified Science principal. The Science token subject is a distinct ID and a
request body or file URL is not proof of ownership. Only a trusted upload or
feature service that has verified its own user/file association may provision
bindings; this package deliberately exposes no client self-claim or binding
write API. Existing files must be imported only from verified feature records,
not inferred from file IDs, storage paths, or filenames. Unknown, revoked,
malformed, or unavailable bindings refuse access. Before using a raw URL, the
caller must also resolve it to the authorized file record; a host allowlist is
not a file ownership check.

This is a read-side building block, not an automatic historical migration or a
complete upload integration. The operator must arrange the trusted mapping and
provisioning path before relying on it for production authorization. Use a
read-only database role for service reads and a separate restricted role for
trusted provisioning; do not allow end users to write this collection.

### Restricted operator import

After an authorized operator has independently verified each feature record
and translated its owner to the original EviMed ID, prepare a private UTF-8
JSON array. Each item must have exactly `user_id`, `file_id`, `source`, and
`resource_id`, all strings. No CSV inference, client self-claim, raw URLs,
or automatic import from `share_search_file` is supported. On POSIX the export
and URI files must be owned by the invoking user and mode 0600 or stricter.

```bash
# No database connection or writes; validates the entire export first.
python -m evimed_service_kit.file_bindings_admin --input /private/verified-bindings.json

# An operator with an isolated provisioning role initializes the indexes and
# inserts absent grants. The URI is read from the private file, not an argument.
export EVIMED_FILE_BINDINGS_MONGO_URI_FILE=/private/bindings-mongo-uri
export EVIMED_FILE_BINDINGS_MONGO_DB=evimed_test
python -m evimed_service_kit.file_bindings_admin --input /private/verified-bindings.json --apply
```

The operator environment needs `pymongo`. `--apply` without `--input` only
creates indexes. Import is idempotent and preserves every existing state,
including revoked grants; it does not automatically reinstate one. If an import
fails partway through, some new grants may have been inserted: inspect and rerun
the same verified export. Duplicate existing `(user_id, file_id, source,
resource_id)` records prevent unique-index creation and require an operator to
reconcile the real source records; never silently choose a grant.

## Use in a FastAPI app

```python
from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from evimed_service_kit import Principal, ServiceAuth
from evimed_service_kit.web import audit, cors_options, ensure_owner, install, require

app = FastAPI()
app.add_middleware(CORSMiddleware, **cors_options())
auth = install(app, ServiceAuth.from_env("drug-safety"))

@app.get("/api/v1/jobs/{job_id}")
async def read(job_id: str, request: Request, principal: Principal = Depends(require("drug-safety.read"))):
    job = jobs[job_id]
    ensure_owner(request, principal, job.owner, any_permission="jobs.read.any", resource_type="job", resource_id=job_id)
    audit(request, principal, "drug-safety.report.read", "success", resource_type="job", resource_id=job_id)
    ...
```

## Tests

```bash
cd 项目代码/service-kit && python -m pytest
```

## Job progress and bounded retries (`job_runtime.py`)

`evimed_service_kit/job_runtime.py` is standard library only and has no relative imports.
`write_job_progress(phase, counts=None, message="", first_look=None, percent=None)` writes the
`{"stage", "percent"}` file the specialist adapter polls (`EVIMED_JOB_PROGRESS_FILE`: stage at most
200 printable characters, at most 4 KiB, replaced atomically through a fresh `O_EXCL|O_NOFOLLOW`
name) plus `counts`, `message` and `firstLook` (a relative file name the reader can already open).
It never raises, returns False when nothing was written, and never moves `percent` backwards for
one file. `retry_until_deadline(operation, deadline_seconds=...)` retries a read inside a total
budget, hands the remaining seconds to `operation`, and never sleeps past the deadline.

An engine image holds only its own directory, so the module is copied verbatim into each engine that
needs it (`文献剂量分析/src/bibliometric/`, `药物安全分析agent/safety_agent/`, `论文审稿/src/utils/`);
`tests/test_job_runtime.py` fails when a copy differs from this file. Edit here, then `cp` it over the copies.

