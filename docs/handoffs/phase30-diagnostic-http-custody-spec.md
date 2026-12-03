# Diagnostic original HTTP/task custody — closed next-slice contract

SPEC_ONLY. Base origin/dev b3af1ca (merged boot/service authority151). No HTTP
owner, execution grant, publication slot, server listener or test is implemented
by this document. Parent explicitly permits stopping here if a safe connected
slice requires an as-yet absent private assembly boundary.

## Decision and source evidence

Keep HTTP transport/task evidence separate from aggregate runtime QUIET. First
provide an app-owned private constructor closure that creates the original
server-side attachment boundary and binds the exact native guards/controller.
Until that closure exists, do not ship an independently exported registry or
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

- RequestAccounting.middleware awaits original reserveRequest at lines81–114.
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

Because this private constructor and its genuine binding do not yet exist in
current dev, this increment stops at this reviewed contract and test plan. No
unused generic registry or fabricated production owner is added. Root can next
approve the exact constructor/resource boundary alongside connected source hooks.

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
8. Seal during construction or final awaited binding prevents publication. One
   original boot claim cannot be reconstructed/retried; partial instances stay
   privately owned for retirement. Atomic bundle publication is a later joined
   constructor concern, not established by this HTTP receipt alone.

Future focused verification: meaningful RED/GREEN lifecycle unit/native HTTP
cases, exact clean compiled Node proof, typecheck/build and diff review. Actual
owned SQL/native resource tests and public Render ingress remain distinct gates.
No database, network/provider, deployment or flags were touched in this spec task.
