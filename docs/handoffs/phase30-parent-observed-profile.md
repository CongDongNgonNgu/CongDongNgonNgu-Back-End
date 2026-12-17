# Phase 30 parent-observed video profile

Phase 30 task 002 remains remediate. Actual Render run 16 (4f6c4274-e971-4e34-8d16-c62e59336308), source 93e9a0c94cc7d11e6f3dd4071fe7b196b5c4e68d, closed commands 0-5 (through NORMALIZE at 14,292 ms). OUTPUT_PROBE admission expired at cumulative 15,296 ms without broker dispatch or native execution. The original job budget remains 15,000 ms. Normalized private bytes are not published media acceptance.

This change adds bounded observation only on NODE_ENV=test, the canonical TEST Render service srv-dahnerh594qs73fp3420, and branch dev. No tokens, SQL, paths, input, run IDs or exception strings are serialized. The diagnostics do not grant admission or prove job acceptance.

## Timing

DIAGNOSTIC_PARENT_OBSERVED_PREFLIGHT records at most 16 parent wall phases for one original worker preparation or native invocation. HOST, file verification, archive verification/reuse, original admission waits, broker preparation, and permit-to-original-close are distinguished. Archive labels are return-only observations; only the existing private invocation-bound scope authorizes reuse. GNU time verification is unchanged.

Broker preparation includes dispatch scheduling, C startup/copies, audit transport and parent processing. It is not isolated C-copy CPU. Admission includes the original callback and parent scheduling; it is not isolated SQL CPU. Logging consumes the unchanged original budget. Fresh liveness/deadline checks remain before dispatch or permit. Failed/invalid admission remains in the unfinished admission phase.

Success native records require genuine original closure. A whole-worker source validation profile explicitly says SOURCE_VALIDATED_ORIGINAL_RETAINED with originalClosureObserved=false: the original worker remains retained for later commands. A failed profile is emitted at most once and never upgraded when late original cleanup settles. Missing/invalid clock observations produce no fabricated profile. Logger failures cannot retry or change settlement.

## API memory

DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT captures one BEFORE_WORKER baseline. Each existing DIAGNOSTIC_VIDEO_COMMAND_CLOSED additionally samples the API parent. apiCurrentRssBytes is a current sample; apiProcessLifetimeMaxRssBytes is Linux process-lifetime maxRSS converted from KiB to bytes. Unavailable observations remain null. Neither value is a per-job API peak, interval peak, container usage, or demonstrated headroom. Existing worker/native memory bounds and resourceScope remain separate.

Node references: [memoryUsage.rss](https://nodejs.org/docs/latest-v24.x/api/process.html#processmemoryusagerss), [resourceUsage](https://nodejs.org/docs/latest-v24.x/api/process.html#processresourceusage).

## Verification and deployment

Portable tests cover exact TEST guards, once-only emission, failed/unfinished phases, bounded samples, invalid clocks, logger failures, archive modes, and API memory semantics. The owned Linux whole-video harness adds full success, denied native admission, and a gate whose returned deadline has expired while waiting. It requires actual original closure, phase outcomes, archive verification/reuse, and separate API snapshots. Linux execution is required in CI; Windows does not provide that evidence.

No native C source/pin, processor version, resource cap, public API, auth/session boundary, SQL schema, or deployment tier changes. No paid upgrade. After CI and review, deploy the exact merged dev revision to TEST and repeat finite native UAT; task 002 and downstream tasks remain open until their actual acceptance evidence exists.
