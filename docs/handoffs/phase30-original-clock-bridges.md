# Original worker/source deadlines

Status: candidate; actual Linux GREEN and exact-source TEST retest pending. Phase30-002 remains REMEDIATE_AND_RETEST;003-006/31 are not complete.

## Evidence

Actual run12 c58f7436-8a4e-42bf-9c5e-bea1955eecf7 on merged8713057 / Render dep-dc9o0vnlk1mc73fu9re0 passed VIDEO init201/upload200, then finalize500 in16,857ms. All three version commands and SOURCE_PROBE passed their original result/closure boundaries. Original logs report worker WORKER_EXECUTION14,004ms/uncertainfalse and job NATIVE_COMMAND sequence4/SOURCE_DECODE14,097ms. The original source failure category was not captured; these records do not establish a decoding error or the clock bug as its cause. Five baseline and20overlap health observations all returned200; full memory/API headroom acceptance is not claimed.

Original aggregate closed03:18:01Z. Native cleanup03:18:51.880Z confirmed3exact absent locators/no unresolved jobs; independent readback03:19:11.514Z confirms CLOSED, revoked/expired session, DELETED/physically_clean and no producer lease. Product TTLs unchanged. Ordinary TEST restored Live8713057/dep-dc9o6217lnhs73986hi0, health200/security headers03:24:50.623Z. PR168 final/postmerge CI and reproduction passed; remote/local temporary branch removed.

## Correction

The worker and source observers repeated the old mapping of challengeClock + remainingTimeAtLaterAdmission. Map from one private original parent-receipt sample instead: min(originalGuard, challengeClock + floor((admittedAbsoluteLimit-originalReceipt)*1000)-2000). Gate waiting and transport delay consume the same existing absolute lifetime. Preserve raw finite/nonwidening gate checks, original15s/parent-artifact bounds, signal cancellation, executable/resource pins and genuine closure ownership. This is the frozen same-host/time-namespace monotonic-rate inference, not a universal clock equivalence guarantee.

Source timers recheck the same absolute deadline before retirement. Worker timers use the current minimum bound and reschedule after narrowing; old queued callbacks cannot retire early or resurrect a settled/retired invocation. Explicit abort remains immediate. No runtime budget or operator window is extended.

TEST-only observations classify an original source failure once using fixed enums/timing/expired/intent/STARTED facts, and report at most10original command closures after receipt/resource verification. Combined worker+serialized-native peaks are labelled as such, excluding aggregate API headroom. No error/input/config/identifier/path serialization; logging exceptions cannot alter authority, outcome or custody.

## Verification

Portable RED captured three failures: source early timer closed before deadline, worker permit1048000 instead of1098000 after50ms modeled admission, and a queued early worker timer retiring a live original. Telemetry RED4failed/24passed. Candidate GREEN70tests/4suites; typecheck/build/syntax/diff PASS. Synthetic I/O remains distinct from actual Linux proof.

Actual regression-only commit a61ff1a / CI47473651650 ran old production bridges: original source suite45passed/1failed at delayed-admission success(false vs true); expiry/custody case passed. Worker Linux proof was not reached. New source test uses original8s,3.5s admission plus the existing per-loop1100ms late-completion fault, and verifies actual admission>=3.4s/after-admission>=2s. The initial4s/1.8s proposal was corrected before this Linux run because that C fault delays every loop, not once. Worker test uses original4s,1.8s admission and a genuine1000ms staged worker-exit hold; negative cases retain original custody through expiry then deny late fork. Linux final-head GREEN and deployed TEST evidence remain required.
