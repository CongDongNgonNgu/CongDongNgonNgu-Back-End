# Single original diagnostic HTTP server — constructor contract

SPEC_ONLY / runtime implementation awaits root contract acknowledgement. This
corrects the earlier after-ACTIVE new-server/UNBOUND-attach proposal in the HTTP
custody spec. Native hook/delegate source and metadata fix57d46a8 stay unchanged.

## One lifetime and fixed public surface

Proposed public entry at the startup reader's original private ownership boundary:
`startDiagnosticRuntime(options?: StartupExpectationOptions):
Promise<DiagnosticRuntimeObservation | null>`.

Absent activation returns null before PORT/Pool/UUID/timer/listener work. After
full genuine cold reader validation, the lexical wrapper privately mints one
StartupRuntimeCapsule for that original reader, same PG owner/SQL, waiting nonce,
signal and original nonrenewing deadline. It passes that original only to a fixed
internal Runtime constructor; the capsule is never returned. No caller server,
app, adapter, module, handler, port, host, factory or publisher is accepted.

The Runtime creates ONE actual Server, enrolls original connection/request/
response refs before acceptance, installs ONE fixed request listener with a
private handler slot, and listens internally on validated actual process PORT
and fixed 0.0.0.0. Existing main/start/deployment settings are untouched. Only an
explicit reviewed invocation will eventually select this runtime; source code
alone does not establish Render launch/public-ingress approval.

Before ACTIVE the same listener serves only the existing fixed health route and
denies attachment namespace/aliases before accounting/parser/auth/services.
Health establishes process liveness, not activation. No manifest/control receiver
or new endpoint is added. Actual startup health/keepalive sockets stay owned
across the later transition. Caller-selected paths cannot reach Express early.

Return only frozen identity/snapshot/original-closure observation/receipt
inspection and terminal stop methods; no public listen, publish, raw app/server,
SQL, hooks, task writer or completion capability. Resolve startup only after the
actual original listen ACK; failure/stop retains original construction/listen/
transport tasks through actual close or UNKNOWN. Error is never close.

## Same-server promotion

Private non-overlapping bounded polling uses that SAME original reader. Its
validated row and independent processor digest feed StartupBootBinding tied to
the SAME Runtime/Server owner. Fixed normalized39 migration preflight then
captured Boot.start run on the SAME pg.sql. Activation consumes only the original
boot ticket; it cannot construct a replacement server, pool, tuple or window.

Internally construct a fixed stock ExpressAdapter subclass with the original
StartupServerBinding (never a caller adapter). Installed Nest12's normal
initHttpServer unconditionally creates another server; override it privately to
validate the exact original binding and setHttpServer(existingServer) once,
without calling super or adding another request listener. Nest then sees that
same server through getHttpServer. Do not call app.listen or rebind its port.

Nest create/init/configure operates on its actual private Express instance while
the original request handler slot remains empty. Preserve existing decorated
native classes and fixed captured hook delegates. After complete binding/init,
recheck actual ACTIVE process/window/signal and private owner identity, then make
one synchronous private handler-slot publication. Stop before publication leaves
it empty; late create/init success is retirement-only. Partial failure retains
original adapter/app/provider tasks and references, never a replacement attempt.

## Stop and proof boundaries

Stop clears the slot/seals admission first, stops polling and aborts forward.
Adapter close requests shutdown through the SAME transport owner. Stock adapter
openConnections cannot prove custody: it starts tracking only after Nest setup
and deletes sockets when destroy is requested. Retain all original health and
attachment refs until actual close plus all original task settlements. Final PG
closure belongs to the lexical wrapper only AFTER genuine HTTP/task/provider/
native/manager joins. Receipt scope cannot promote a component to global QUIET.

Connected proofs must keep an initial health socket alive across ACTIVE and show
same Server identity, one listen and one request listener; pre-ACTIVE attachment
traffic starts no parser/auth/service work. Stop during listen/create/init/final
publication must prevent late dispatch and retain originals. Error-before-close,
unknown refs, pending guard/controller/SQL/provider/native tasks, copied binding/
receipt and private publication reuse fail closed. Loopback test substitutions
are test-only and never a public runtime port/platform/factory override.

Implementation still needs the reviewed original StartupRuntimeCapsule/
StartupBootBinding/StartupServerBinding provenance and fixed resource/drain API.
This removes the circular ownership issue and the unservable-after-ACTIVE port
conflict; it does not attest actual Render delivery, SQL history, private provider
approval, processor packaging/headroom or complete runtime drain acceptance.

## Private promotion boundary and close ordering

The Server binding registry, fixed ExpressAdapter subclass and adapter construction stay module-private inside the original HTTP owner. A public getAdapter/getServerBinding/getServer API would expose raw Server through stock getHttpServer; a read-only assertion cannot replace private provenance. Do not add an unused exported adapter registry. Only the fixed internal promotion consumer may construct the adapter and actual leaf Nest module, after the lexical startup wrapper has validated the original Boot binding/ticket and preflight. No app, adapter, handler, server binding or publication capability is returned.

Keep private transport-only closure separate from aggregate application stop. The adapter close implementation joins only original transport shutdown. Otherwise aggregate stop -> app.close -> adapter.close -> aggregate stop awaits itself forever. Outer shutdown seals dispatch/handler publication, joins original app.close, guard/controller/provider/manager/native tasks and transport closure; only the lexical original owner may then request final PG closure. Pending original SQL cleanup must not be preemptively sealed while admitted operations still need COMMIT/ROLLBACK/release.

Future integrated proofs must demonstrate this close ordering with actual Nest app.close and stock adapter lifecycle, not a caller-provided promise. Keep original startup health sockets across publication and assert same actual Server, sole request listener and one listen. This is the next implementation contract, not evidence that promotion or aggregate drainage exists.
