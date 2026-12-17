# Diagnostic Nest entry — proposed source contract

SPEC_ONLY / ROOT_REVIEW_REQUIRED. No implementation or launch is authorized by
this document. Evidence: boot coordinator73fa061; service-authority proposal in
the separate authority worktree; READ/METADATA source5cbc259. Later integration
must use their reviewed final trees, including READ147 binder hardening. This
does not establish deployed TEST, private-provider or complete Phase30 acceptance.

## Objective and cold boundary

Create one explicitly invoked diagnostic entry/application with genuine existing
attachment routes. Never import it from ordinary `main.ts`, and never instantiate
AppModule, AttachmentModule/AttachmentRuntime, AuthModule/IdentityModule,
AuthController, OAuth/email services or namespace workers. Raw and effective
attachment flags remain false. No fabricated true capability record is permitted.
No new auth/activation/debug endpoint, bearer grant or HTTP receipt acceptor exists.

Before explicit launch, import/absent-activation is inert: no socket, manifest
file, Pool, identity repository, SDK client, processor, UUID, polling or listener.
After pure local identity/pin checks, bounded approved-target/migration identity
reads are allowed; fixture/provider/native work still requires confirmed ACTIVE.

## Closed startup and unresolved launch provenance

The entry accepts only three independently approved nonsecret pins (source SHA,
literal manifest SHA256, expected deployment ID), plus an internally constructed
resource binding. No env/platform/clock/boot-ID/receipt override, arbitrary module,
callback, transport, argv, config-file path or manifest-path option is accepted.
Use a fixed deployment-relative packaged manifest; inspect its original opened
identity and bound bytes before use. External expected hashes must not be derived
from that artifact's own manifest or a binary discovered on PATH.

Secrets come solely from the existing approved process environment/configuration:
DATABASE_URL, existing JWT access/refresh secrets, native session TTL/cookie names,
and existing R2 endpoint/bucket/access credentials. Capture only required fields;
never log/serialize URLs with credentials, keys, tokens or full configuration.
Do not import AppConfigModule's automatic ConfigModule.forRoot/.env discovery or
copy the SQL runner's `.env` fallback. No secret CLI arguments/new credentials.
Provide ConfigService only the required validated namespaces, preserving actual
four-false values; Swagger stays explicitly disabled by diagnostic policy.

Use `validatedTestTarget` as the pure exact DB guard; actual Render TEST uses its
approved original remote target, not an automatic direct-host/localhost fallback.
The local CI target is exclusively a labelled owned-CI proof. One controlled pool
serves boot, native PostgresIdentityRepository and all attachment services; do not
import IdentityModule's independent Pool factory. Provider startup must additionally
pin the canonical existing account endpoint and bucket from AttachmentRuntime;
R2AttachmentStorage's generic 32-hex endpoint test is insufficient approval.
Private ACL/credential scope needs independent existing-provider evidence, not a
locally supplied `classification: approved-test` string. Construct the genuine SDK
adapter without a caller transport override, after activation. IMAGE/VIDEO startup
uses the already approved canonical graph/native pins and genuine processors;
missing or incompatible artifacts deny that configured composition, with no tool
download, compiler, ordinary NativeVideoProcessor or format fallback.

**Open operator gate:** boot currently needs independently expectedDeploymentId
before emitting its tuple. There is no reviewed product loader/channel for this
input. It cannot be copied from self-report or solved by a receipt environment
edit that redeploys. A closed nonsecret descriptor supplied by an independently
approved operator launch is a prospective source input, not evidence that such
launch/delivery/public ingress already exists. An exact TEST start-command,
listener/port and pin-delivery plan must be reviewed separately. A clean loopback
proof cannot be promoted to public-route acceptance, nor may the entry silently
replace the original disabled service start command or occupy its existing port.

Two source paths remain assessed, not selected: (a) explicit operator launch in
an already independently observed Live process/container using that closed
nonsecret descriptor, with actual public-listener binding evidence; or (b) cold
diagnostic startup waiting for one closed one-shot trusted launch input delivered
after independent Live observation. Path (b) needs an explicit original owned-file
or FD trust/lifetime design and real platform capability evidence. Neither path
implicitly approves a new input channel, env redeployment or loopback-only scope.
The coordinator will review official Render/public-ingress/current authorized
account capabilities before choosing any concrete launch mechanism.

Official Render constraints already narrow that review: a web service forwards
inbound traffic to only one HTTP port; additional ports are private, and public
binding requires `0.0.0.0` with `PORT` recommended. A separate loopback/private
diagnostic listener therefore does not satisfy public HTTP acceptance.
([Web services](https://render.com/docs/web-services))

Documented default identity variables include `RENDER_INSTANCE_ID`,
`RENDER_GIT_COMMIT` and `RENDER_SERVICE_ID`, but no deployment ID. Unlisted
`RENDER_*` variables are internal and may change; neither a presumed
`RENDER_DEPLOY_ID` nor agreement between process-supplied strings establishes an
independent deployment pin.
([Environment variables](https://render.com/docs/environment-variables))
Render's save-only environment edits take effect at the next deployment; applying
an edit requires deployment. An environment update cannot pin the resulting new
deployment ID without rotating the deployment again.
([Configure environment variables](https://render.com/docs/configure-environment-variables))
SSH eligibility and current authorized-account capabilities remain unverified;
do not assume paid/free access or a usable execution channel. The public listener
and trusted descriptor-delivery gate remains open despite these documented facts.

## Boot and atomic publication

1. Construct one original DiagnosticProcessBoot using its actual-process capture.
   Await its original prepare ACK, then emit its sanitized exact identity once in
   a fixed structured log. Identity is correlation, never a capability.
2. Poll only `boot.activate()` against that same tuple. Use one non-overlapping
   fixed one-second wait, bounded by the original ten-minute maximum/window and
   boot signal; no retry of uncertain activation or replacement boot/tuple. Null
   means not ready, not permission. The entry never calls arm/storeReceipt.
3. Redeem the single original composition ticket once. Claim its proposed service
   authority using the exact required original processor references only after
   that seam is implemented/reviewed. Use the same ledger/active/declarations/
   lowering/source manager throughout. Readiness of that authority is not assumed
   from its current specification or from a lookalike object.
4. Build one complete frozen private bundle: accounting, binders, controlled
   services, processors and lifetime owners. Validate every required route/fence
   before one synchronous publication assignment with a final current boot/signal
   check. A private app-owned slot has one writer and no exported publish/register
   or arbitrary adapter callback. Failure/stop never exposes a partial bundle or
   reconstructs a consumed ticket.

An outer exact attachment-namespace gate is installed before configureApp/CORS.
Before publication and after stop it denies all attachment traffic. Once active,
delegate to the original RequestAccounting middleware BEFORE the explicit
diagnostic body parser (`NestFactory.create(...,{bodyParser:false})`). Preserve
alias-denial detection; do not normalize a path into an allowed selection. No body
inspection, resource IDs or principal assertion may bypass coarse reservation.

Immutable startup input capture must finish before any asynchronous construction:
closed primitive pin/config records reject getters/proxies/extra keys; original
manifest bytes use the existing intrinsic capture; approved pool/provider/native
objects retain exact original identity and method ownership, not serialized or
duck-typed replacements. Secrets remain private primitive data. The resource
binding cannot mint its own independent approval or accept arbitrary factories.
Publication consumes exactly one original boot claim and all required immutable
bundle references in one operation; the reader-facing slot exposes no writer.

## Native Nest graph and route contract

Register only AttachmentController, HealthModule, actual SessionService,
AccessTokenService, native guards and PostgresIdentityRepository with the approved
shared pool/token. Import-audit SessionService's IdentityModule token edge: loading
module definitions must not execute its factory; do not import that module into
the Nest imports graph. Reuse configureApp security/CSRF/filter/parser behavior and
explicit private-cache/Vary middleware. Health is process liveness, not ACTIVE
admission or resource acceptance. Swagger/docs/root redirects stay absent.

| Route family | Original controlled ownership |
| --- | --- |
| INITIATE | Existing post-native binder, original ledger context and all four repository/rate/projection stages |
| PUT source/replay | Same ledger source/replay managers, original supervised PUT/spool/late-result custody |
| Finalize | Trusted mixed producer selector and exact genuine TEXT/IMAGE/VIDEO contexts; authority replaces only their disabled capability predicate |
| STATUS | Same original status manager; zero allocations/processing, no producer lookup/start |
| GET/HEAD content/preview | Genuine READ manager, exact variant/full-cap/range/HEAD→GET/header permit and local bounded stream |
| GET metadata | Genuine distinct METADATA context/DTO/6141-byte schema permit; zero binary egress/resource charges |
| PATCH/DELETE/unsupported paths | Explicit fail closed; no ordinary service fallback or public fixture/control endpoint |

Every reached service uses current native session/ACL and original SQL stage
fences. Propagate boot+request cancellation to all issuers and continuations; do
not return a reusable freshness token. Existing service-authority admission is
once at entry, then its private consumed-running invocation closure rechecks the
original process/window at forward stages. Bindings/reads keep their own actual
proofs. No random allocation fallback, allocating replay or renewed deadline.

## Stop ownership and concrete missing ports

Stopping first seals publication/new dispatch and aborts original signals. Track
actual accepted socket/request/response references from acceptance, original native
guard/session/service tasks, pool connect/query/client-release tasks, SDK sends and
bodies, PUT supervisions, READ/METADATA handoffs, processor invocations and file/
scratch retirement. Register originals before their first asynchronous gate.
Stop listening/destroy sockets as needed, but observe actual close separately.
No server.close callback, response finish alone, grace expiry, active-controller
count, PID absence or zero retry-map count establishes aggregate quiet.

The actual ports still missing are: app-owned original guard/service task tracking;
query/connect/client tracking for the one pool; a read-only R2 original-send/body
join (its current active-controller set drops on foreground abort); owner-bound
manager/processor original-retirement joins; and a boot stop receipt distinguishing
exported composition ownership from uncertain SQL. Do not add a public debt-clear
writer or reinterpret boot's current DEBT-after-export as STOPPED. A sealed exact
registry can join known originals; unknown bodies, lost ACK, pending cleanup/native
removal or callbacks retain DEBT and owned history. End pool/storage only after
their original users settle. Cleanup-only retries remain purpose/identity bound;
no global worker, scan, refund, forced lease release or automatic reactivation.
Drain inputs are the original owners/receipts/tasks from that exact published
bundle and actual accepted transport, never caller-selected promise lists or
`quiet: true` data. A proposed sanitized stop result distinguishes STOPPING,
QUIET and DEBT; only genuine complete original joins permit QUIET. Graceful
termination or container loss with missing evidence leaves debt/history unresolved.

## Proof and file plan before implementation approval

Proposed new narrow files: diagnostic-main/diagnostic Nest module, closed startup
resource binding, app-owned admission publication and original-lifetime registry.
Reuse boot/authority, configureApp, health/auth leaf providers and existing policy
binders/services. Add only demonstrated lifecycle observer seams to boot/pool/R2/
managers; no generic runtime framework or second manifest compiler.

Required proof: cold imports/no I/O and forbidden import graph; real clean compiled
Node (no Jest platform/argv monkeypatch, NODE_OPTIONS/loader injection denied);
absent/foreign/stale receipt and lost ACK never publish; stop during assembly never
publishes; parser/auth/query/alias/budget exhaustion conserves original charges;
same-run supported routes under four-false config; copied/foreign/consumed contexts
deny; stop at each original HTTP/SQL/SDK/native/body/close boundary retains custody;
late originals close only through their own observations. Clean Linux/owned-SQL
tests label synthetic deployment/operator/provider inputs honestly. Actual TEST
launch/private R2/native/resource/API interference, natural seven-day history and
exact physical cleanup remain distinct unexecuted acceptance gates.

After implementation approval, use existing focused Jest/typecheck/build commands
and a fixed clean-Node harness; no deploy/DB/provider commands are prescribed by
this spec. This worktree contains documentation only and inspected no secret
values, environment file or live service.
