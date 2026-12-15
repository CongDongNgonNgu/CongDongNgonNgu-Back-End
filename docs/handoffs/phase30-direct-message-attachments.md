# Phase30 canonical direct-message attachments

Optional ordered attachmentIds bind only during the existing canonical DM send. Existing text/context requirements remain, and attachment-only messages are rejected. New additive migration0042 stores the original ordered UUID array with bounded one-dimensional/no-null/unique constraints and an immutable update guard, independent of live bindings. No Production/shared TEST apply occurs here.

Lock order is canonical users/pair/conversation, sorted attachment drafts, then the existing send counters. A rate-denied send still commits both original counters and creates no message, binding, sequence, version or notification change. After admission, the existing bindNewParent port receives only a trusted same-client INSERT callback; it revalidates the new parent and already-held files. No standalone bind surface, Redis, new queue or numeric-policy change exists.

Matching retries observe the original IDs even after file removal, return current safe references and never rebind. Changed IDs/order conflict. Enabled history returns only id/format/caption/alt after current pair/block and exact-parent authorization; file/status routes retain their own quotas. Disabled text-only paths do not require the new column or attachment queries.

The actual PostgreSQL suite is explicitly registered in the closed proof allowlist. Required proof includes binding order/minimal projection, retry after real lifecycle removal, committed denied counters, no mutation on owner/generation/format denial, current block privacy, legacy semantics/array immutability and an actual counter-lock contest proving attachments are locked first. Local input/TypeScript checks are not SQL, provider, deployed or browser acceptance.
