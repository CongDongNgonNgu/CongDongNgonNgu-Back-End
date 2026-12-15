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
