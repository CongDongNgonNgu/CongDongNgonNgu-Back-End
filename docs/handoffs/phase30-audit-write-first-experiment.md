# Isolated audit write-first experiment

This batch adds Linux measurement and fault tests only. Production native C, its source pins, processor/package descriptors and deployment remain unchanged. The candidate exists only in owned temporary copies compiled by the experiment.

The hypothesis is that audit write_all can preserve fresh checks, nonblocking I/O, offsets and error handling while polling only after EAGAIN/EWOULDBLOCK. Native output=true handling is unchanged. The current 65536-byte chunk, independent Node hash of sealed readonly bytes, EOF, seals, identity, original lifetime, KEEP_FREE and full VIDEO15s requirements remain intact.

## Run and evidence

Existing quality CI packages checksum-pinned processors first, then runs scripts/phase30-native-broker/audit-write-first-cost.test.cjs and audit-write-first-cost.cjs. No new service, database, credentials or paid runner is introduced. The script requires Linux x64, explicit PHASE30_PROCESSOR_DIR and RUNNER_TEMP. It compiles with the exact exported production FLAGS and records compiler/source/wrapper/binary hashes. It never executes the native FF binaries; they are pinned byte inputs for sealed_image only.

The artifact isolated-audit-write-first-evidence contains the bounded JSON receipt. Missing prerequisites, incomplete cases, unexercised faults, incorrect bytes or unclosed original descriptors/process fail the step. Failed/incomplete runs preserve completed samples and the first failure. A two-minute CI watchdog bounds the batch; each child has a five-second ownership watchdog and each compiler invocation ten seconds.

## Measurements and fault proofs

ABBA order is canonical/candidate/candidate/canonical for each of two pinned tools and regular/pipe intake: 16 samples. The canonical unconditional-poll assertion must fail after a correct full audit, while the candidate must have no audit poll without an earlier EAGAIN. Wall/CPU/RSS and syscall counters are recorded; the receipt does not impose or claim a speedup.

Both variants execute 28 total fault observations: forced partial writes with regular and pipe intake; actual paused-consumer backpressure; paced slow drain; stalled consumer and original expiry; injected write EINTR; actual signal-interrupted readiness poll; actual peer closure/EPIPE under the production SIGPIPE-ignore prerequisite; partial progress followed by shortened test-only expiry; short/extra/unclosed input; withheld audit EOF; and zero write. All successful cases require exact full hash, bytes, EOF and original closure. Candidate backpressure must exercise real EAGAIN. Baseline poll-first may wait without ever attempting a write that returns EAGAIN, so its proof requires the observed wait/timeout instead.

Expiry fixtures only shorten the test wrapper guard. UNKNOWN remains uncertainty, not native success: its exact reason and forked=false must be observed, followed by explicit termination/join of the same original wrapper and every original pipe. The complete-byte/no-audit-EOF snapshot must precede termination. Test wrapper signals, syscall injections and receipt collection are absent from product code.

## Validation state

Windows syntax and focused receipt/transform tests are run before review. Linux C compilation, ABBA samples and real fault observations remain NOT_RUN until actual PR CI executes. This uncommitted batch is reviewable preparation, not an accepted C optimization or VIDEO15s fix. Adoption needs actual Linux evidence, independent review, separate production-source/pin changes and the existing full native custody/package gates. Runner performance does not establish Render throughput, headroom or whole-pipeline acceptance.

## First Linux run and closure-order regression

PR191 head f7d66ca, CI48704246889/job149711254279 compiled both variants using the exact production flags. The first canonical and candidate samples had correct complete bytes/hash/EOF and exit0; the candidate failed because the harness sampled its per-stream close Set inside child.close before the final stream listener ran. Artifact16481589296 (ZIP SHA256 3b83d7a3e5d2a8a13cb3b684e54129710ece26cae987529548c66369dd6271f6) retains the failed two-sample/zero-fault receipt.

The targeted correction joins the actual child close and every original stream close before producing a receipt; it does not infer FD closure from child.close. Two deterministic event-order regressions fail with the old snapshot and pass with the explicit join. Closure requirements, 16/28 matrix, guards, candidate C and production source remain unchanged. A new complete Linux run is still required.
