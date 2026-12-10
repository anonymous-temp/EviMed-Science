# EviMed membership migration

2026-11-09. Local implementation; settlement and production acceptance are separate.

The original Vue membership center is available at `/app/membership`, reached from
the sidebar account name, account settings, and a search download's missing-balance
or incomplete-profile recovery. The user explicitly chose to keep DSH AI allowance
unchanged. Membership and bean balances belong to the existing EviMed account service;
they are not a second local wallet and are not converted into AI credits.

## Functional scope

| Area | Migrated behavior |
| --- | --- |
| Account | Existing member identity, edition, expiration, function grants, free uses, download quota and bean balance; unavailable values stay unknown |
| Membership | Monthly/yearly catalogue, current edition, renewal, checkout review, authoritative order amount and validity preview |
| Beans | Real catalogue packages, bonus quantities, the original custom-amount product, balance and paginated change history |
| Payment | WeChat raster QR, verified Alipay form, provider return, pending-order resume and explicit status refresh |
| Orders | Status filtering, pagination, paid-order selection and retained reads during refresh |
| Invoices | Selected paid orders, business-title lookup, company/personal headers, optional bank/address fields and server-computed total |
| Profile | Original editable identity fields, institution/school search and manual province/city entry, avatar crop/upload; phone/email bindings remain read-only |
| Agreements | Original Vue membership and bean agreements, plus original enterprise-contact QR |

There is no refund, coupon, cancellation or redemption operation in the source UI/API
contract. No such financial action is invented here. Commercial benefit descriptions
are migrated source copy, not a permission engine. Existing EviMed retrieval/download
services continue enforcing their actual permissions and charges. No extra download
consume call was added.

## Request boundary

`MembershipPage` and the membership components call `evimedMembershipClient.ts`, which
uses the existing hosted session, CSRF transport and account-generation fence. Only
the control plane reads the sealed EviMed credential. Browser input cannot choose an
upstream host, path, token, account identity or invoice total.

The server dispatches fixed POST operations under `/api/evimed-membership/`:

| Operation | Existing provider path or purpose |
| --- | --- |
| `overview` | Aggregates `system/v2/membership/info`, `system/user/myself`, `system/v2/profile/info`, `system/v2/pay/agent/free-count`, `system/v2/membership/download/remaining` with per-source availability |
| `vip-products` | `pay/goods/vip/list` |
| `bean-products` | `system/balance/lingdou/get`, plus the original fixed custom amount operation `9999` |
| `bean-balance` | `system/v2/membership/bean/balance` |
| `bean-records` | `system/balance/lingdou/detailed` |
| `orders`, `order` | `pay/order/list`, `pay/order/get` |
| `create-order` | `pay/order/generate`, after catalogue validation |
| `wechat`, `alipay` | `pay/wechat/orcode/create`, `pay/alipay/getAlipayHtml`, after owned pending-order validation |
| `invoice`, `invoice-companies` | `system/balance/fillOut/invoice`, `system/business/background` |
| `profile`, `quota` | Existing profile information and download quota |
| Profile and institution operations | Fixed mappings in `evimedMembershipProfile.mjs`; existing text/image moderation precedes edits |

The avatar GET route serves only purpose- and session-bound references. Its fetch
omits account credentials, checks the allowlisted public host and raster bytes, pins
public DNS resolution and refuses redirects.

## Payment and mutation semantics

An order is created only after explicit review and agreement acceptance. The server
re-reads the product and validates quantity/custom amount. A request ID coalesces
repeated order-creation clicks. Order ownership is checked using the account-scoped
order list, then the order detail; invoice selections are re-read and summed in cents.
Unknown writes are never automatically retried. Upstream has no documented durable
idempotency contract: current replay receipts are process-local for 30 minutes and do
not provide cross-restart or multi-replica exactly-once execution. On an uncertain
result, inspect the existing orders instead of creating another purchase.

Payment-return parameters do not establish success. Only confirmed owned order status
does. Polling is sequential, suspended when hidden, bounded and manually recoverable.
Terminal states cannot regress when an older request returns. Switching payment methods
keeps the order. Alipay HTML is parsed into a single allowlisted native form with bound
order, amount and return URL; provider scripts are never executed.

## Verification and limits

Unit/component and full local HTTP integration tests use synthetic providers. They cover
session/CSRF boundaries, ownership, exact totals, duplicate intent, unknown outcomes,
payment races, returning without payment, invoice validation, profile restrictions and
media safety. Responsive isolated-browser receipts under the local acceptance directory
use the actual React components with mocked APIs and block all mutation endpoints.
These checks do not prove a real WeChat/Alipay settlement or real invoice issuance.
Local application readiness is checked separately. Existing production acceptance and
remote publication remain outside this local migration.

On 2026-11-09 the user confirmed that their real account membership and bean balance
display correctly in the local membership center. This is user-reported display
acceptance; no real payment, invoice or profile-write acceptance was performed.
