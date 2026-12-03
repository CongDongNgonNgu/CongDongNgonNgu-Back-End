# Diagnostic original HTTP/task custody � closed next-slice contract

SPEC_ONLY. Base origin/dev b3af1ca (merged boot/service authority151). No HTTP
owner, execution grant, publication slot, server listener or test is implemented
by this document. Parent explicitly permits stopping here if a safe connected
slice requires an as-yet absent private assembly boundary.

## Decision and source evidence

Keep HTTP transport/task evidence separate from aggregate runtime QUIET. Use the
private two-stage assembly below to create the original server-side attachment
boundary and bind the exact native guards/controller. This resolves the earlier
apparent owner-before-Nest/server dependency without a public registry. Do not ship
`observe(promise)`, `run(work)`, callback/factory list or manual completion port.

The existing boot composition contains ledger, active run, declarations,
lowering and signal only (`diagnostic-process-boot.ts`, DiagnosticComposition).
It owns neither Server nor guard/controller instances. Actual guard constructors
accept a SessionService; AttachmentController accepts application and policy
providers. Neither binds an original private application owner. The shared
controlled-media HTTP fixture uses Test.createTestingModule with caller adapter
and useValue policy callbacks; it is test composition, not production provenance.

A transport-only observer could be built now, but claiming the requested complete
HTTP/native-task slice from it would miss the following actual work:

- RequestAccounting.middleware awaits original reserveRequest at lines81�114.
- AccessTokenGuard.canActivate and OptionalAccessTokenGuard.canActivate await
  native SessionService.authenticate before assigning request.user/returning.
- AttachmentController.metadata owns exact serialized handoff/send completion;
  the READ route owns pipeline(result.body,response) after application.read.
- SessionService.authenticate starts two repository operations with Promise.all;
  guard rejection alone does not settle a sibling SQL operation. The original
  pool observer must retain that independently.

A Nest interceptor begins after guard execution and its unsubscribe/finalize is
not proof an underlying Promise settled. A service-facade observer misses later
controller stream/send work. Replacing instance route methods risks losing the
method-level Nest metadata/guards. None is an acceptable substitute.

## Required private assembly seam, without a launch mechanism

The next implementation must first name one closed internal constructor that
owns actual server acceptance and the exact native guard/controller instances.
It must construct these itself from genuine original resource bindings, not take
caller servers, handlers, classes, factories or arbitrary task lists. This is a
local ownership constructor, not main.ts, public listener/route, Render channel,
new startup descriptor delivery mechanism or public publish API.

Within that closure only, native/accounting/controller hook writers may be bound
to a genuine private owner and exact original request. Hooks dispatch a fixed
captured original method/category; callers cannot supply a promise/callback or
mark a category complete. Their registration occurs synchronously before the
method's first asynchronous continuation. A pure leaf hook boundary must avoid
boot?READ?service circular imports. Ordinary constructors without this private
binding preserve existing behavior and cold public capabilities.

### Viable private two-stage Nest12 constructor

Installed nest-factory.js awaits initialize/providers before constructing
NestApplication; nest-application.js constructor registers/creates its HTTP
server. create() then awaits preloadLazyPackages and returns without listen.
Therefore the owner can exist before providers without fabricating a server:

1. The sole internal assembly constructor accepts only genuine original claimed
   boot composition/authority and reviewed original resource bindings. It closes
   over an owner in UNBOUND state, one private assembly task, exact provider
   registrations and an unpublished slot. UNBOUND can neither dispatch nor emit a
   closure receipt. Import creates none of these objects.
2. Construct the fixed local DynamicModule with leaf providers only. Its own
   provider factories create the actual SessionService/native guards/controller
   from exact approved original instances and register those references privately
   as constructed. No arbitrary caller module/provider/factory or useValue
   replacement is accepted. Provider construction must not start child/provider
   I/O; any asynchronous owned construction is enrolled before invocation.
3. Native guard and controller classes keep their original decorated methods and
   route/parameter/guard metadata. Add optional opaque private diagnostic binding
   only; ordinary no-binding behavior stays unchanged. Their source entry hooks
   associate the actual instance, actual accepted request and fixed category,
   then enroll the actual original method task before its first await. Completion
   follows that exact task, never a public completion callback. Private binding
   writers cannot escape through exported observer methods or DI service APIs.
   No wrapper replaces prototype/instance route methods and no interceptor
   unsubscribe substitutes for the original controller Promise.
4. Call the original NestFactory.create with this fixed module, bodyParser:false
   and abortOnError:false. Keep its original create task until actual settlement,
   even if the app foreground stop wins. Once it resolves, privately attachOnce
   to its actual original self-created server BEFORE app.init/listen. Validate
   original guard/controller references against private registrations. Attach
   all connection/request/error/close listeners synchronously. UNBOUND/foreign
   or unregistered request hooks fail closed; a pre-serving server cannot attach.
5. Stop before/during create seals forward immediately and prohibits publication.
   Late create success still attaches for retirement only; it never listens or
   publishes. Register and await original app/server/provider teardown tasks,
   retaining exact transport close separately from app.close acknowledgement.
6. Rejection from create is not absence of partial resources: Nest constructs its
   server before awaited preloadLazyPackages. A concrete implementation may
   privately construct/retain the genuine stock ExpressAdapter BEFORE create
   (never accept a caller adapter) so that its original server remains reachable
   even on late create failure. Otherwise unobservable partial app/server state
   remains UNKNOWN/DEBT. Original resource/provider registrations survive failed
   creation; an inaccessible container cannot be declared closed from rejection.
7. After successful attach/configure/init, bind all fixed accounting/parser/
   policies/application references locally, recheck original boot/window/signal
   and owner state, then make ONE synchronous private publication assignment.
   No caller publisher exists. Publication is not implicit in Nest create/init.
   Stop before that assignment keeps the slot empty; stop afterward clears it
   first and aborts forward. A consumed boot claim/failed assembly cannot retry.

This is a viable next source seam, not implemented by this docs increment. It
needs no Render pin-delivery channel, main/module export, public listener or
activation endpoint. The fixed DynamicModule may be internal implementation of
the ownership constructor; it is not ordinary AppModule or arbitrary plugin
assembly. Resource binding details remain dependent on the reviewed PG/R2 owners.
The HTTP receipt must not claim their separate task/transport/global joins.

## Fixed native hook and DI refinement

The concrete hook leaf may export only a TYPE-only DiagnosticHttpHooks interface
and a constant DI token. It imports guard/controller/ExecutionContext/Express
classes as types only; it never imports the assembly factory or registers an
owner. There is no exported register, run(callback), observe(promise), task list,
completion writer or publisher. Only the private assembly creates the closed hook
object and provides it under that token. Ordinary no-token construction follows
the original behavior, without pulling the factory/import graph.

Required original class delegates are:

- AccessTokenGuard.originalCanActivate(context) and
  OptionalAccessTokenGuard.originalCanActivate(context), preserving each actual
  native authentication body. Existing canActivate remains the native decorated
  class entry and synchronously returns either the fixed hook dispatch or its
  original delegate task.
- AttachmentController.originalInitiate(req,input,query,response),
  originalMetadata(req,id,query,response?), originalMetadataPatch(req,id,input,query),
  originalRemove(req,id,query), originalUpload(req,response,id,query),
  originalFinalize(req,response,id,query), originalHeadContent(req,res,id,query),
  originalGetContent(req,res,id,query), originalHeadPreview(req,res,id,query) and
  originalGetPreview(req,res,id,query). Move bodies only; keep every existing
  method/parameter/route/guard decorator on the existing entry method. READ
  delegates retain the current private bytes helper and its awaited pipeline.
  Unsupported PATCH/DELETE stay fail-closed at the outer diagnostic selection;
  extracting a native delegate does not enable them.

Hooks have closed per-method tuples or an equivalent finite discriminated map;
never a callback, caller-selected method name, executable or generic any[] route.
The private factory captures the original prototype delegates before exposing any
instance. Hooks require exact privately registered instance and accepted original
request. For guards, the actual ExecutionContext's HTTP request must match that
request; controller response arguments must match its exact original response.
Enroll an invocation placeholder before invoking the captured delegate, bind the
exact returned original Promise and retire only on its settlement. Synchronous
throws retire only that invocation. A rejected foreground race never substitutes
for the registered original task. Returning the existing Promise directly avoids
an untracked outer async adoption continuation.

Derive hook return types from the original delegates, not from hooked entry
methods; otherwise inference can recurse through DiagnosticHttpHooks. Add explicit
compatible return annotations when needed. Named delegates are internal source
methods, not alternate routes/authority APIs; the private app/instances/hooks never
escape the ownership constructor. Captured delegates prevent instance method
replacement from becoming an execution override.

The fixed DynamicModule provides actual classes and exact leaf dependencies with
internally owned provider registration. The optional hook token is the sole new
DI seam on both guard constructors and AttachmentController. No test useValue
adapter/factory becomes a production input. Accounting/parser remain fixed private
constructor closures around genuine original implementations, preserving charge
and callback behavior. Their original tasks are enrolled just as early.

Constructor input must be one genuine original StartupBootBinding and original
composition ticket, redeemed once by a private fixed function into the same
owned pg.sql and approved processor/provider bindings. It accepts neither caller
resources nor arbitrary factories. SQL consumer ports now permit that same facade
without full Pool casts. Resource binding/redeem API must be finalized before
product edits; actual Render launch/delivery is not required to implement and
prove this local constructor. No public listener, main entry, deployment or
aggregate drain claim is implied by that source implementation.

## Exact original observation rules

Only the closure can register original accepted Server/Socket/IncomingMessage/
ServerResponse identities, from original connection/request acceptance before
namespace routing, accounting and parsing. Late attachment to an already serving
server cannot reconstruct missed acceptance; it must fail closed.

Per-request fixed categories are ACCOUNTING, PARSER, REQUIRED_NATIVE_GUARD,
OPTIONAL_NATIVE_GUARD and CONTROLLER_ROUTE. Preserve exact route identity and
original return task/callback closure. Enrollment placeholders precede invocation;
synchronous throw retires only its actual invocation. Abort/timeout/race rejection
never retires another original task. Fixed parser callback records completion
while its actual input/socket closure remains separately observed. No request
counter refund, extra reservation or SQL lock across external I/O is introduced.

Stop seals forward admission first and aborts the app-owned request signal. It
may request server/socket/response shutdown, but error, finish, EOF, destroy
requested, server.close callback, controller count or grace expiry never replace
actual required original close/task events. An accepted keepalive socket remains
owned after a completed request. Unrecognized references, missed lifecycle events,
listener failures or ownership ambiguity retain UNKNOWN; there is no clear-debt
method. No new task can enter after a final original closure receipt is issued.

Only a read-only observer escapes the private closure: terminal seal/abort,
sanitary snapshot, original join and same-owner receipt inspection. Snapshot
states are OPEN, SEALED_PENDING, UNKNOWN and KNOWN_HTTP_TASKS_AND_TRANSPORT_CLOSED;
zero counts while OPEN grant nothing. Copies/foreign receipts fail. Error before
close records failure and keeps custody. Receipt scope excludes SQL pool, SDK
agent/provider, processors/files, durable retirement and full runtime QUIET.

Cleanup-only provider/native retirement remains governed by its existing genuine
purpose/identity authority; HTTP forward sealing does not invent a cleanup bypass
or prematurely terminally seal resource observers before original users finish.

## Connected proof plan before implementation completion

Use an actual fixed loopback Node/Nest server owned by the test's closed assembly;
label external boot/operator/deployment/provider inputs synthetic. No caller path,
endpoint, factory or platform override becomes a production API. Required cases:

1. No activation/import creates listener, UUID, Pool, SDK or task/timer work;
   ordinary app constructors and public four-false flags remain unchanged.
2. Keepalive response finish with socket open keeps original join pending;
   socket close plus all original tasks alone permits component receipt.
3. Hold original accounting reserve ACK; abort/stop before it returns; no late
   parser/guard/service dispatch or coarse refund, and original ACK stays retained.
4. Malformed JSON, auth rejection and parser/input abort retain exact accepted
   refs and original tasks; response finish/error never fabricates socket close.
5. Hold actual native authenticate/guard work; close request/response first;
   original join stays pending until actual guard task settles. SQL sibling work
   remains pool debt if Promise.all rejects early.
6. READ pipeline and METADATA exact send completion are owned beyond service
   result. Stop at each boundary; late close/error preserves original identity.
7. Reentrant/late errors, unknown references, copied/foreign/reused owner receipts
   fail closed; no public completion writer or task-list injection exists.
8. Seal before attach, during create, on late create success/failure, after attach
   and during final awaited binding prevents publication. A real failed create
   after server construction retains that exact adapter/server or honest debt. One
   original boot claim cannot be reconstructed/retried; partial instances stay
   privately owned for retirement. Atomic bundle publication is a later joined
   constructor concern, not established by this HTTP receipt alone.

Future focused verification: meaningful RED/GREEN lifecycle unit/native HTTP
cases, exact clean compiled Node proof, typecheck/build and diff review. Actual
owned SQL/native resource tests and public Render ingress remain distinct gates.
No database, network/provider, deployment or flags were touched in this spec task.
