# Version preflight and execution budgets

Status: candidate source, actual Linux and TEST acceptance pending. Phase30-002 remains REMEDIATE_AND_RETEST;003-006 and31 are not complete.

Actual TEST source634fb1a / run7e29e06e-826e-4ef4-831d-5cce8c60ed1f passed initiation201/upload200 for the project-owned360p5s clip. Finalize returned500 in9,383ms. The original observer reported FFMPEG_VERSION / PROCESSING_TIMEOUT / ISSUED / elapsedMs999 / expiredfalse, with brokerSpawnIntent, commandPermitIntent and nativeStarted allfalse. TIME_VERSION had already passed its result/original-closure boundary. This identifies preparation before native dispatch, rather than video decoding. The rounded999ms/expiredfalse record also exposed an early timer callback.

## Limits and ownership

- Whole VIDEO preparation/processing retains the same original absolute15s job limit. Operator windows, SQL leases, auth/ACL gates, artifact pins and processing resource caps are unchanged.
- Version verification previously consumed its1s budget on file/distribution verification, fresh SQL admission and broker audit. It now admits preparation within the existing remaining job deadline, at most15s from the original invocation. This changes the version admission allowance; it does not extend the whole job.
- The raw fresh-gate result must still pass checkLimit before taking any minimum. A widening/nonfinite/expired grant is rejected even when the later1s cap would hide it.
- After the final fresh gate, the original parent deadline/timer and nativeLimit narrow to min(previous admitted limit, now+1s). C independently narrows its existing version-only guard to at most1s immediately before fork. Source/decode/normalize command limits are unchanged.
- A broker-local15s admission guard starts at broker launch, not at original job creation. It alone does not prove the earlier job limit. Parent expiry/abort seals original control; no late permit may start a native command. Blocked preparation remains owned until original transport/child closure, or retained UNKNOWN. Namespace teardown is containment, never an original quiet receipt.
- Early timer callbacks rearm against the same immutable absolute admitted deadline instead of rejecting before it. No deadline is renewed.

## Clock mapping

Store one private parent receipt sample for the authenticated original C challenge. The permit limit is the minimum of the original broker guard and brokerSampleUs + floor((finalParentLimitMs-parentReceiptMs)*1000)-2000. Later admission waiting and permit delivery consume time against that fixed absolute mapping. Do not resample the challenge, compare process-relative clocks directly, or grant a fresh TTL on delivery. FinalParentLimit remains no later than the original job limit.

This uses the same-host/time-namespace compatible monotonic-rate assumptions described by the Workspace LINUX-FIXED-COMMAND-PROBE-CONTRACT-20261201.md. It is a supported-runtime inference requiring actual Linux proofs, not a universal clock API guarantee.

## Verification and remaining gates

Portable regressions reproduced three old failures: premature1s preparation expiry, an early timer callback closing before its absolute deadline, and binding truncating the remaining job limit. A test-fixture TypeScript error was corrected before the binding RED was captured. Candidate GREEN:36tests/5suites,8static mapping checks, typecheck/build/diff checks. These are not actual Linux/Render acceptance.

Linux cases exercise original compiled observers/brokers with modeled slow broker/command gates, original expiry during those gates, delayed challenge delivery, event-loop starvation, widening/nonfinite gate denial, and real native execution cap. Copy/audit transport is held through parent expiry or abort: foreground fails while original receipt remains pending and successor admission is denied; releasing the same original transport must produce NO_COMMAND_FORK and genuine closure. Raw C receives a5s permit for a held child yet must terminate near1s (700-2000ms observation window), so an immediate kill cannot satisfy the test. Input/audit-never-EOF fault cases now allow the actual15s local preparation guard to reach retained UNKNOWN under a separately bounded22s namespace supervisor.

Actual Linux CI and then exact-source TEST baseline/boundary, authorized bound-parent reads, resource/headroom, adversarial and browser gates remain required. No VIDEO capability or Phase30 completion is claimed from this source change.

Initial PR168 Linux CI47468275994 failed at explicit broker packaging: the changed C header still had its old committed source pin. A local canonical-source regression reproduced BROKER_SOURCE_PIN (1failed/13passed). Update only the reviewed header byte length/SHA256; retain strict pin/ASCII-LF/ABI validation. This is a packaging correction, not a native runtime PASS.

Linux CI47468646459 passed strict packaging and raw-C timing/custody tests, then original-parent proof returned35passed/2failed: both held-audit cases observed retainedAfterForeground=false. The harness paused the original audit Readable before production attached its data listener; that listener could auto-resume it. Hold only that same original stream resume until explicit release, then restore/call its original resume. Do not synthesize EOF/closure or change production retirement. Actual Linux rerun is still required.
