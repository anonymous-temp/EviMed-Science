# Evidence-zone creation and personal directory unification

Owner request: 2026-11-09; personal destinations separated on 2026-11-10. This changes the local product composition; it is not a
database migration or a synchronization job for historical records.

## Product behavior

- Recommended, Created, Following and Zone Square use the same creation drawer. Existing topic
  readers use it for "create from this topic"; editing a topic retains its existing editor.
- A sentence can produce an editable draft and a recent-match preview. Manual entry
  remains available without an AI call. Keywords, scope, topic type, sample feedback
  and public visibility retain their native behavior.
- Optional square publication keeps all original identities, avatar moderation,
  description generation, role fields, company access review/exemptions, participation
  permissions and related-article settings. Publication creates one native topic and
  one original account-service topic, then associates their ids for the creator.
- Created and Following read both systems in separate destinations (`owned` and `mine`).
  Created lists only account-owned zones. Following lists only followed non-owned zones,
  excluding provider ownership flags and ids returned by the owned endpoint. Native tracking
  and original evidence-zone groups preserve their actions;
  an associated external row is omitted only when its corresponding native row is
  actually visible. Unassociated historical records remain independently readable.
- Zone Square keeps discovery rankings and search, excluding account-owned
  records; personal scopes are separate navigation destinations. Legacy personal square URLs
  resolve to Created or Following, retaining search. Ownership read failures remain retryable
  and never mean an empty ownership list.
- Search applies to both groups. Specialty filtering belongs only to Recommended; personal and square URLs discard retired
  category filters. The tracking count remains scoped to native topics. Read errors remain local and distinguish unknown from empty.

## Boundary and persistence

`POST /api/evidence-zone-create` accepts a stable request id, the native zone payload
and optional original publication fields. `GET /api/evidence-zone-create/:id` is
read-only. `/resume` continues safely recoverable creation/association work;
`/:id/publication` accepts corrected publication fields against the existing topic.
All routes retain authenticated session, CSRF, feature and account checks.

The native topic continues to use its platform database and deterministic create id.
The original service continues to own evidence cards and its publication permissions.
An explicit per-account association joins their reading experience; it does not copy
card content, merge accounts, synchronize follows, or grant other users source access.

ProductDocuments stores a per-account durable creation receipt with hashes, stage,
record ids and the native draft needed for idempotent recovery. No original publication
profile, avatar, credential or provider response is stored in that receipt. CAS admits
one non-idempotent provider create across processes. Known pre-write rejections may
be corrected; ambiguous outcomes never trigger a second provider create. An already
known topic id resumes association without publication. Neither a lost response nor
a later deleted topic is grounds to create a replacement automatically.

The browser retains only an opaque attempt id in sessionStorage, clearing it at an
account boundary. In-memory publication fields can be corrected after a known
rejection. After reload, the user re-enters fields needed for any publication retry;
native setup and successful writes retain their original identities.

## Acceptance boundary

Tests exercise both entry points, complete form preservation, combined-list identity,
session changes, permission failure, partial writes, duplicate/concurrent requests,
restart recovery and corrected publication. Isolated browser checks render the real
components with mocked APIs and no existing account cookies. They do not prove a
real external publication or alter the user's existing zones. The task's latest
PROGRESS entry records the checks actually completed.
