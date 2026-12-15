# Community initial attachment binding

Source-only development. Attachment capabilities stay default off; this change does not enable media or grant processor/provider/deployment acceptance.

POST /api/v1/community/posts accepts optional ordered attachmentIds (at most four unique UUIDv4 IDs). Omitted/empty arrays preserve the existing parent create path. Nonempty arrays require server-enabled attachment capabilities; the memory adapter refuses binding rather than pretending success.

PostgreSQL creation uses the existing READ COMMITTED transaction helper and bindNewParent. Active verified author and active language locks precede INSERT; the parent, ordered bindings and format-capability decision commit together. Ownership, READY/unexpired state, immutable intent, first-bind and parent-budget checks remain in the shared binding port. A denial rolls back every mutation. Existing text, rate and post normalization policies remain unchanged.

When formats are enabled, post detail and list responses add attachments containing only {id, format, caption, alt}, a Pick of the existing AttachmentDraftStatus projection. Each selection authorizes the current exact parent and binding under domain-before-attachment locks. Anonymous viewers can receive references only for currently public-eligible Community posts, as frozen CONTRACT-001 lines50/80 require. Private/hidden/deleted or revoked selections do not expose IDs. Filenames, expiry, provider keys, source locators and signed URLs are excluded. These four fields are bounded parent-JSON references, not the full metadata/status API. Full attachment metadata/status/content/HEAD/preview requests remain the existing protected routes, with their own fresh admission, rates and egress. No attachment quota or read grant is inferred from receiving a parent reference. Projection is bounded by the existing post-page limit and four attachments per post; it performs no provider I/O.

GET /api/v1/languages and /languages/:slug add the actual catalog id UUID. Existing code and slug remain unchanged; clients must never substitute a language code for an attachment languageId.

This increment supports initial create only. Attachment retention/reorder/removal during Community edit, bound metadata editing and Group/DM send integration require their separate atomic domain operations. Existing text editing remains unchanged.

Validation: 52 affected Community/profile unit tests and 15 Community HTTP/security tests passed, as did full TypeScript checks. Additional focused reference-projection tests and five actual PostgreSQL repository cases cover the new reference/binding boundary. Actual SQL execution requires the approved isolated PostgreSQL18 harness; Windows local unit results are not SQL proof.

Decorator semantics follow the official class-validator documentation for [conditional validation](https://github.com/typestack/class-validator#conditional-validation) and [array validation](https://github.com/typestack/class-validator#validating-arrays). Undefined is omitted; null is rejected.

Community edits accept the complete ordered optional attachmentIds set: omission retains files, [] removes all, and current-author authorization, current parent type/privacy, server format/budget checks and cleanup tombstones commit with the parent edit. Unbound additions must match the final parent intent; removed bindings cannot be revived or rebound. Group/DM sends never use this edit operation.

Migration0041 replaces only Community live-position uniqueness with an equivalent generated-column DEFERRABLE constraint so four occupied positions can be permuted atomically. The 0..3 bound, removal immutability and Group/DM unique indexes stay intact. The constraint remains immediate by default and is deferred only inside the trusted Community transaction. Review and isolated PostgreSQL proof are required; no shared TEST or Production application is performed by this change.
