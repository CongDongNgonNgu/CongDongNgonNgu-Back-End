# TEST provider closure observation

An expired, closed diagnostic run previously had no independent log of its final native SDK counters. `DIAGNOSTIC_PROVIDER_CLOSED` now records a finite provider-only snapshot immediately after the existing genuine R2 receipt inspection. It precedes the existing upload-observer confirmation and does not imply application/SQL closure, remote object absence or request acceptance.

The frame contains only `kind`, `runId`, `sourceSha`, `manifestSha256`, `scope: PROVIDER_ONLY_NOT_APPLICATION_SQL_OR_REMOTE_ABSENCE`, `originalClosureInspected: true`, `state: CLOSED`, and these native snapshot fields:

- `sdk`: `total`, `put`, `head`, `get`, `delete`, `other`, `overflow: false`, `unknown: false`.
- `operations`: `state: KNOWN_OPERATION_TASKS_SETTLED`, `pendingTasks: 0`, `pendingBodies: 0`.
- `transport`: `state: CLOSED`, `pendingOriginalTasks: 0`, `requestsCreated`, `socketsCreated`, `liveRequests: 0`, `liveSockets: 0`.

All exported counts must be integers within 0..65536 and SDK total must equal the sum of command-kind counters. Saturated-overflow, unknown, malformed, non-closed, proxy, accessor and extra-field snapshots are omitted, never converted to zero. Identity is the fixed application's original capsule identity, projected into three typed data fields. No timestamp, expiry, object key, URL, credential or arbitrary error is logged. A missing frame proves nothing about SDK use.

Emission requires the exact existing TEST/service/dev environment tuple. There is deliberately no liveness or expiry check: closure normally follows expiry. Existing receipt inspection stays outside the inert observation `try`; its failure still prevents the frame and preserves unknown shutdown. Snapshot, module-loading, formatting and logging failures cannot change the original outcome. The existing memoized `stopTask` gives at most one observation attempt, including when logging throws; the helper does not grant authority or retry. There are no added SDK, SQL, provider, network or file-validation operations. Loading the observation module is normal JavaScript module loading.

Verification uses hostile-value unit tests and the actual fixed promotion/stop composition with the genuine zero-use native provider owner. Its combined settlement promise is deliberately held by a boundary double, and receipt inspection/snapshot/logger failures are modeled explicitly. Repeated stop does not attempt another frame. The failed-inspection model retains unknown-owner debt; each added provider scenario gets a fresh module lifetime rather than clearing debt. These tests do not execute a real provider or establish deployed SDK-zero evidence. Existing native SDK-counter/send, provider-owner, owned-transport, HTTP runtime and upload-observer suites separately cover their underlying original-resource semantics.

No runtime deployment, acceptance, changed timeout, resource grant or provider authority follows from this change. A finite negative-accounting operator must still match the exact deployed identity and genuine closure frame before claiming zero SDK use.
