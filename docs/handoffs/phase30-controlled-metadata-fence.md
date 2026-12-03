# Controlled METADATA projection contract

Extend the original controlled read manager and its exact SQL-stage validator;
do not create another activation, matching, budget or provider framework. One
genuine matched METADATA operation owns a distinct one-use context and projection
permit. Existing READ contexts, provider tickets and header permits stay distinct.

METADATA remains authenticated and uses the existing consumeRead plus
selectAttachmentMetadata projection, preserving current parent authorization and
own unbound-draft behavior. Fresh stages validate original session, complete
consumed run/control/boot/deployment tuple, request/candidate/operation and database
time after lock waits; locks release before response serialization or headers.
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
