# Phase 30 synchronous freshness cost observation

This diagnostic measures the existing startup reader `live()` body to distinguish its synchronous cost from the wider parent-phase CPU observations. It adds fixed numeric aggregates only; it does not optimize or bypass freshness, hashing, source identity, authentication, SQL, immutable windows, or original deadlines.

Each genuine reader owns its accumulator. The private original application capsule supplies an observation-only snapshot callback; lookup never calls `live()` or grants authority. The public reader snapshot and strict CLOSED frames are unchanged. No timers, resources, stop/start ownership, new permits, or authorization tokens are introduced.

`DIAGNOSTIC_VIDEO_FRESHNESS_COST` samples before and after the diagnostic VIDEO `originalProducerRun` call. Both snapshots sit outside the manager-owned work callback. Original results and errors remain authoritative if clocks, CPU sampling, snapshot callbacks, or logging fail. Ordinary finalization does not invoke this hook. Existing exact TEST service/dev identity and all four attachment flags remaining false are retained; the diagnostic selection and existing guards remain required.

- `calls` and `failures` are reader `live()` invocation/failure deltas across that VIDEO call window. They include all calls on that reader, including concurrent HEALTH and media requests; they are not exclusive per-job invocation counts. Dedicated HEALTH entry/finish counters are deferred.
- `wallMicros`, `userCpuMicros`, and `systemCpuMicros` are aggregate synchronous `live()` costs during the same window. Process CPU includes native threads and is not exclusive JavaScript, SQL, or job CPU. Observer overhead is not subtracted; this is not a cause or closure claim.
- `runtimeMax*` are maximum single-call costs across the reader's lifetime, including startup and earlier work. They are not maxima for the current job window.
- `observationFailures` counts unavailable/invalid clock or CPU samples. If that counter increases during the window, `costComplete` is false and all window cost totals are null. Runtime maxima are null after any lifetime observation failure. Call/failure counters remain available when unsaturated.
- Counters saturate at the maximum safe integer and retain `overflow: true`. Overflow suppresses uncertain deltas and maxima instead of reporting a fabricated zero or complete total. No samples, paths, credentials, or raw errors are retained.

Final implementation verification passed: 91 tests in the three affected suites, `npm run typecheck`, `npm run build`, and `git diff --check`. The final focused command was:

```powershell
npm test -- --runInBand --runTestsByPath src/attachments/test-admission/freshness-cost-observer.spec.ts src/attachments/service/attachment-finalize-freshness.spec.ts src/attachments/test-admission/startup-expectation-reader.spec.ts
```

Earlier full-suite runs passed 354 suites before the final unavailable-total/null correction; they are not final full-suite coverage. Use `--runTestsByPath` for focused verification: a regex such as `freshness` also matches this task's worktree directory name and inadvertently selects every suite. No deployment or UAT success is established by these local checks.
