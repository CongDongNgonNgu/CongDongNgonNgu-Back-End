# Phase 30 VIDEO startup observations

Run 46 on source #187 exhausted the original deadline before Normalize execution. Existing measurements attributed 3,502 ms of the approximately 4,603 ms before command 0 to worker custody/source readiness, including a 2,424 ms one-pass fresh Node-file audit. The remaining approximately 1,101 ms was not split among source checks, hashing and eager observer construction. These observations motivate measurement, not a performance or security shortcut.

Two bounded profiles now use the existing exact TEST gate and wall/API-process CPU observer:

- `VIDEO_JOB_STARTUP`: `WORKER_PREPARE` (synchronous prepare/run), `WAIT_SOURCE_VALIDATED` (the original await), `SOURCE_RESOURCE_CHECKS`, `SOURCE_HASH`, and `NATIVE_ADMISSION_CONSTRUCTION`. It finishes before command 0.
- `VIDEO_ADMISSION_CONSTRUCTION`: option validation and observer loading, Normalize, Time version, FFmpeg version, FFprobe version, source probe, source decode, and binding construction, in the original eager order. Output and thumbnail observers remain lazy.

Success emits `OBSERVATION_COMPLETE`, with `originalClosureObserved: false` and `archiveObservation: NOT_APPLICABLE`; it does not claim command success or job acceptance. A thrown startup/construction operation emits `FOREGROUND_FAILURE` with the active phase unfinished. Existing observer limits allow at most 16 phase records, with at most five and eight used by these profiles. Logging/clock/CPU failures remain inert and no diagnostic values become admission inputs.

The admission profile is nested inside the outer admission-construction phase. The worker profile overlaps the outer worker phases. Do not add these totals together. Wall time may include I/O, scheduling and overlapping work; CPU deltas describe the API process during an interval, not exclusive task CPU or child CPU. These records cannot establish causation, RSS/container headroom, performance improvement, or acceptance.

The original deadline origin, 15-second caps, gates, eager factory order/counts, detached source identities, private ownership boundaries, pinned worker graph, fresh file/hash checks, original closure/cancellation/resource rules and lazy factories are preserved. Diagnostic work consumes the existing budget; it does not renew it. No cache, deployment, database or browser behavior changes.

Validation: meaningful RED profile/coordinator tests before implementation; 12 focused suites / 251 tests passed, including exact disabled-environment silence, partial synchronous/await/constructor failures, inert diagnostic failures, original deadline/gate forwarding, logging budget exhaustion, real three-copy/hash/parse construction counts, lazy factories, and custody/resource/deadline/cancellation regressions. Typecheck, build and diff hygiene passed.
