# PAY-005 purchased AI credit candidate

Status: domain-only candidate; NOT an enabled product.

Units are AI service tokens, not VND, wallet funds, reputation, or contribution credit.
The free daily quota and membership entitlements remain unchanged.

The reducer is pure and is not registered in AiModule. The current runtime uses
in-memory quotas and fail-closed AI provider adapters. Do not sell credits or expose
grant/reserve endpoints until the following are proven:

- explicit approved pack sizes/prices and an immutable order snapshot;
- separate AI-credit order fulfillment from membership activation, verified PayOS
  settlement and owner binding, unique provider settlement across both products;
- PostgreSQL ledger and per-owner transaction locking, globally unique settlement grant,
  durable reservations per request, idempotent actual-use settlement or release;
- transactional runtime integration before provider calls, conservative handling
  of uncertain provider usage/timeouts, and restart/replay/concurrency testing;
- rate limit, spend cap, no conversion/cash withdrawal, refund and reversal policy;
- account history, Admin reconciliation and audited balance corrections;
- isolated TEST and independent review, then explicit go-live approval.

No migration number reserved while Phase 30 migration work is active. No database,
provider configuration, or production change is authorized by this candidate.

## Persistence candidate

The isolated SQL at `database/candidates/pay324_ai_credit.sql` and repository
implement owner-row locking, unique purchase grants and request reservation
transitions. They are not applied or registered in the runtime. The integration
PR targets dev in draft mode so the existing dev/main-only CI can evaluate the
combined source. Do not merge until all gates are satisfied. A separate actual
PostgreSQL proof and cross-product settlement identity are still required.

## Credit order binding candidate

Apply `database/candidates/pay324_ai_credit_orders.sql` only after the ledger
candidate, within a dedicated transaction. It adds pack/order snapshots, binds
verified purchase rows to exact order facts, and claims provider link IDs across
membership and AI orders, including existing membership link IDs. It has no live
checkout dispatch or public controller. Numeric PayOS order-code collision
prevention before dispatch, lost-response recovery, approved pack prices and
refund policy remain required. Synthetic provider proof is not live PayOS acceptance.
