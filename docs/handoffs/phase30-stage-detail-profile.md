# TEST VIDEO gate stage detail

The previous TRANSACTION_STAGE_INCLUDING_REFRESH bucket is replaced by four static boundaries on the private stage helper, supplied only by the original VIDEO native-gate callback as an optional fourth argument:

- PG_CONNECTION_SETUP: original check, connect, BEGIN and both SET LOCAL queries.
- PIN_LOCKS_ENTRIES_AND_FRESHNESS: original run/control/request/operation/slot locks, entries and initial freshness check.
- DRAFT_AUTH_AND_LEASE: original callback, draft authorization and lease checks.
- FINAL_FRESHNESS_COMMIT: final freshness check, COMMIT, final check and release; failures retain rollback in their active bucket.

SESSION_BOOT_REFRESH remains first. Original SQL, statement order, checks, callbacks, timers, deadlines, authority and promise joins are unchanged. Other stage callers leave the private argument undefined. This is observation of API process wall/CPU usage including concurrent work, not exclusive task or SQL CPU and not a speedup. Exact TEST identity, 22-record/16-sample bounds, originalClosureObserved=false, archiveObservation=NOT_APPLICABLE, and inert observation failures remain.

TDD RED: 3 failures/52 passed across the consumer and profile suites, establishing the missing setup-failure and ordered-success phase coverage. GREEN: 55 passed. Actual consumer regressions preserve original refresh failure with no SQL and original BEGIN SessionFailure with BEGIN then ROLLBACK despite a throwing logger. Success uses the existing ledger projection and a separately-covered draft-authorization stub; it exercises the real private stage/locks/freshness/lease/settlement and all five ordered completed phases. This driver model does not prove real SQL/native behavior.

Focused verification: controlled-text-finalize, controlled-image-finalize, diagnostic-parent-profile and whole-video-job: 83 tests/4 suites passed with detectOpenHandles (9.106s). TypeScript noEmit and Nest build passed; diff check passed. Linux/native runtime remains CI-only and was not run locally. No provider/database/deployment actions occurred. The initial edit anchor failed on CRLF before writing implementation; corrected with line-ending preservation.
