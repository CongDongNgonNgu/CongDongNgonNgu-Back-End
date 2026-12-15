# Phase30 Group attachment integration

Group text send accepts optional ordered attachmentIds through the existing text/context rules. Only READY same-actor/scope/generation files bind inside the original READ COMMITTED transaction. Denial rolls back text, sequence and binding; text-only clients remain unchanged. Original ordered IDs are stored independently of live bindings so retries after removal cannot restore files. Identical retry returns the original text; changed IDs/order conflict.

Prepared migration0040 adds bounded unique one-dimensional UUID-array send identity with immutable update guard and no UPDATE backfill. Do not apply to Production/shared TEST automatically; down is disposable-schema only.

Enabled list/sync projections use the existing ordered UPDATE domain locks to avoid SHARE-to-UPDATE upgrades. They return only id/format/caption/alt, with fresh membership, hidden-role and archive checks. Disabled/non-projecting reads keep their previous locks. Actual file/status endpoints keep their existing quota and authorization boundaries.

The actual PostgreSQL fixture is registered in the closed proof allowlist; it must pass mandatory CI for atomic creation, idempotency after real removal, generation/owner/format denial, array constraints, revocation concurrency and hidden/archive privacy. Local TypeScript/input/target checks do not replace SQL or deployed/browser acceptance. Capabilities remain disabled by default.

Integration checkpoint: canonical Group, DM and Community edit branches retain their original commits. The strict diagnostic source catalogue includes all prepared migrations0040/0041/0042 in order, and the closed SQL proof list retains both new parent suites plus existing Community binding proofs. Local integrated TypeScript,84focused tests and6target/native guards pass. Full combined CI and real API/browser acceptance remain required; no shared TEST/Production migration or media activation.
