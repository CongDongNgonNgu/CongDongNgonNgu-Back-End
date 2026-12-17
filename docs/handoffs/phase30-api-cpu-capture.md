# Phase 30 optional API-isolate CPU attribution

The source181 reader-only observer measured 40 calls in run29 at 199301us wall,
23143us user + 201us system CPU, with no incomplete calls. That does not explain
the longer asynchronous forward-gate intervals. This change adds one optional
main-isolate sampling capture around the genuine diagnostic VIDEO producer.
It does not change the original SQL, source/hash validation, admission, native
ownership, deadlines, worker graph, public reader or CLOSED receipt shapes.
Phase30-002 remains REMEDIATE; this is observation, not performance acceptance.

`PHASE30_API_CPU_CAPTURE=true` is optional and captured during original application
assembly. Missing/false leaves the helper unloaded. It is never an application or
authorization prerequisite. Capture additionally requires the genuine private
application capsule, exact TEST service `srv-dahnerh594qs73fp3420` / `dev`, and all
four attachment environment flags explicitly `false`. The operator must archive
whether a run opted in; ordinary acceptance can run the same revision without it.

The lexical application owner consumes one attempt before constructing a Session.
The finalizer awaits observation setup, directly calls its existing original
manager exactly once, and awaits the finish hook in `finally` after settlement.
Setup/finish errors preserve original fulfillment/rejection. Existing reader-cost
observation still brackets the manager, excluding this added setup/tail.
IMAGE/TEXT/STATUS/ordinary finalization never invokes CPU capture.

Only `Profiler.enable`, `Profiler.setSamplingInterval` (10000us), `Profiler.start`,
and `Profiler.stop` are posted; the same Session is disconnected. There is no
listener, inspector.open, retry/reconnect, Runtime/heap command, async_hooks or
Profiler.disable. Stop is posted only after manager settlement. A 1000ms setup
budget, 2000ms tail budget, and 20000ms ceiling from setup entry are capped by the
capsule deadline. Tail starts at the post-manager finish-hook entry, after the
existing synchronous freshness snapshot/log step; it is an observation budget,
not a processing deadline. Actual monotonic deadlines are checked before every
post and after awaited commands. If JS resumes after the capture ceiling, finish
disconnects without posting stop, even if the timer has not run yet.
During manager work, ceiling/abort only disconnects. These are
responsive-loop cancellation/abandonment budgets, not hard native settlement,
real-time, or memory guarantees. Synchronous/native/event-loop starvation can
delay timers and disconnect itself.

The existing application task set owns capture coordination before Session use.
Separate lexical facts retain up to four actual command callbacks. Abandonment
can finish coordination but cannot fake native completion. Original callback
wrappers record settlement synchronously and never throw outward; duplicates,
post throws after registration, disconnect throws, or missing native callbacks
latch debt. Application stop seals/disconnects before joining tasks/resources.
Unknown native facts prevent CLOSED, including after a late real callback.

Pinned [Node24.14.1 inspector.js](https://raw.githubusercontent.com/nodejs/node/v24.14.1/lib/inspector.js)
disconnect closes the native connection, nulls it, queues pending callbacks with
`process.nextTick`, then clears its callback map. The helper enqueues its own
checkpoint immediately after a successful disconnect return, before any await.
Pending facts remaining at that checkpoint are diagnostic debt, never synthetic
completion. A thrown disconnect has no successful-return guarantee. Callback
settlement and remaining JS continuations are accounted for separately.

The pinned [session implementation](https://raw.githubusercontent.com/nodejs/node/v24.14.1/deps/v8/src/inspector/v8-inspector-session-impl.cc)
and [profiler agent](https://raw.githubusercontent.com/nodejs/node/v24.14.1/deps/v8/src/inspector/v8-profiler-agent-impl.cc)
give sessions separate agents/state/profile IDs/CpuProfiler instances. The
[isolate profiler infrastructure](https://raw.githubusercontent.com/nodejs/node/v24.14.1/deps/v8/src/profiler/cpu-profiler.cc)
is shared. There is no exclusivity or zero-interference claim. A separate CI job
uses actual TEST Node24.14.1 and built-in TS stripping, without npm/DB/network
services, to verify a pre-existing Session remains stoppable after this helper's
normal completion and abort/disconnect. Existing CI Node24.18.1 jobs are unchanged.

Reduction starts only after successful stop callback, while unsealed and outside
manager timing. Raw profile references are transient and never logged, cloned,
serialized, sorted, or retained in the ledger. Late sealed payloads are discarded.
Caps before traversal: 20000 nodes, 4096 samples, 40000 edges,
2048-character frame strings, 16 static categories, 32 buckets per category.
All-node iterative ancestry validation and memoized categories bound graph/sample
work by these counts; valid deep stacks no longer have a separate depth32 cutoff.
Invalid/over-limit data yields DROPPED with a fixed reason enum; unsuccessful
captures UNAVAILABLE. See [reducer revision](phase30-api-cpu-reduction.md).

Fixed labels are FINALIZE, AUTH_IDENTITY, BOOT_FRESHNESS, SQL_OWNER_ADMISSION,
NATIVE_ARTIFACT_PROTOCOL, HTTP_TRANSPORT, PG_CLIENT_POOL, PG_PARSER, PG_SASL,
NODE_CRYPTO, NODE_TLS, NODE_FS, GC, IDLE, OTHER_JS, UNATTRIBUTED. Classification uses
curated exact trusted file suffixes/builtin URLs or exact GC/idle names. No raw
function names, paths, script IDs, errors, stacks, request/actor data or arbitrary
strings are emitted. Each label has unweighted sample counts and elapsed delta
weights, including 32 time buckets. `timeDeltas` are elapsed sampling attribution,
not CPU microseconds. They include descheduling and unrelated main-isolate work.
Process user/system CPU deltas are separate for manager/setup/tail/reduction;
reduction is included in tail cost, and surrounding diagnostic bookkeeping can
contribute to the manager interval. No sampled duration is subtracted to infer
native CPU. Setup and tail add service-return latency.

V8 native allocation precedes JS reduction caps. Inspector/console retention is
not memory-bounded by these caps; this is one short session with no raw-object
logging. No resource or performance acceptance, deployment, DB/UAT, paid-host,
AUTH_PERSISTENCE prerequisite, or seven-day gate is introduced.

Validation before fresh review (local Node24.18.0):

- Final affected-path Jest run: 59 tests in three suites, using
  `node --experimental-vm-modules node_modules/jest/bin/jest.js --runInBand --runTestsByPath`
  with `diagnostic-api-cpu-capture.spec.ts`, `attachment-finalize-freshness.spec.ts`,
  and `diagnostic-http-promotion.spec.ts` at their source paths.
- Earlier five-suite run: 71 tests, also covering unchanged waiting-transport
  `diagnostic-http-runtime.spec.ts` and `freshness-cost-observer.spec.ts` regressions.
- `node --test scripts/phase30-api-cpu-capture.node-spec.cjs`: one passing real
  child-process test, two coexistence scenarios, no raw profiles in output.
- `npm run typecheck`, `npm run build`, `git diff --check`, final diff inspection;
  primary Backend worktree remains clean. No commit or remote/DB/UAT action.

Local24.18.0 smoke is preliminary. The Node24.14.1 CI smoke must pass before
deployment; post-review/pinned results belong in the PR evidence.
