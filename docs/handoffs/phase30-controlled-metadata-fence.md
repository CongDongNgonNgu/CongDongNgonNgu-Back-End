# Controlled METADATA projection contract

Extend the original controlled read manager and its exact SQL-stage validator;
do not create another activation, matching, budget or provider framework. One
genuine matched METADATA operation owns a distinct one-use context and projection
permit. Existing READ contexts, provider tickets and header permits stay distinct.

METADATA remains authenticated and uses the existing consumeRead plus
selectAttachmentMetadata projection, preserving current parent authorization and
own unbound-draft behavior. Fresh stages validate original session, complete
consumed run/control/boot/deployment tuple, request/candidate/operation and database
time after lock waits. Bounded own-data validation and at most 6141 bytes of pure
JSON serialization run inside the projection stage while locks are held; no
provider or response I/O or custom serialization callback runs there. Locks release
before the one-use response handoff and actual headers/body output.
The exact original context and immutable DTO must correlate at one-use handoff.

Canonical METADATA ingress/egress/processing/slots are all zero; only its existing
authenticated request is charged. Nonempty JSON is not binary derivative egress.
There is no manifest JSON byte-cap field. Instead, an immutable trusted schema
output limit derives from existing metadata field lengths, fixed DTO scalars and
the actual ApiSuccess envelope (`success`, `data`, `message: "OK"`). The maximum
JSON escape uses six UTF-8 bytes per codepoint; original caption/alt values,
including null where projected, remain unchanged. The actual serialized envelope
is checked and handed directly to the response so the bytes checked are sent.

Failures retain original asynchronous projection/response tasks until settlement;
no foreground rejection implies quiet. No provider/processor/resource admission
exists. Ordinary metadata and cold ordinary runtime behavior remain compatible;
unsupported or foreign controlled contexts fail closed. No SQL/provider/deployed
DDL/runtime flags or external activation is performed locally. Actual owned
SQL/HTTP proof is prepared for CI only, NOT_RUN locally.

Verification: projection RED was a missing module, then three schema/byte/getter
tests passed. Original-manager RED was two missing `issueMetadata` cases, then
genuine one-use context/DTO, current identity/run/deadline, changed projection,
pending original projection and response continuation cases passed. Final focused
verification passed 76 tests in eight suites with `--detectOpenHandles`; strict
typecheck and Nest build passed. Real Nest model tests observe exactly the checked
6141-byte-ceiling payload and response finish. An error event alone does not retire
response custody: failure aborts forwarding but the original response task remains
pending until its actual finish/close, with a delayed-close regression.

The shared HTTP fixture prepares six owned PostgreSQL cases in
`attachment-controlled-metadata-http.sql-spec.ts`: own draft with all metadata
resource/egress fields zero, bound current-parent projection, native session
revocation, committed run/projection changes before headers, and HTTP cancellation
during the original SQL projection callback. The runner path must be registered
by the integrating coordinator; these SQL cases were NOT_RUN locally.

Integration must preserve READ147's later binder hardening (missing manager denies
after original reservation validation; genuine issue before publishing the bound
handle; falsy context denial). This branch starts at READ94227b1 and does not edit
the root-owned READ branch. No deployment/boot, private-provider, resource,
retention, physical-cleanup or complete Phase30 acceptance is claimed.
