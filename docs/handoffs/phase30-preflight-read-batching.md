# Bounded preflight read batching

Status: candidate; actual Linux and exact-source Render acceptance pending. Phase30-002 remains REMEDIATE_AND_RETEST;003-006/31 are not complete.

Actual run13 25ceaa45-0bf4-4a6d-8773-9241e6c9fbeb on reviewed TEST b2adfa4 / dep-dc9ope8u01pc73asaqe0 passed init201/upload200 then finalize503/ATTACHMENTS_UNAVAILABLE in18,468ms. Original job expired at15,303ms during SOURCE_DECODE preparation: PROCESSING_CANCELLED, BROKER_STARTED,expiredtrue,brokerSpawnIntenttrue,commandPermitIntentfalse,nativeStartedfalse. This is preparation-budget exhaustion, not an observed codec failure.

|Original closed command|Cumulative ms|Command ms|
|---|---:|---:|
|TIME_VERSION0|5321|821|
|FFMPEG_VERSION1|8420|3099|
|FFPROBE_VERSION2|11402|2981|
|SOURCE_PROBE3|13300|1897|

Worker preparation before command0 consumed about4500ms. Closed-command combined worker/serialized-native peak reached131309568bytes; that scope excludes API headroom. All5baseline/20overlap health samples returned200. Original runtime closed04:10:30Z; cleanup04:11:44.761Z confirmed3exact absent locators/zero unresolved jobs; independent04:12:08.699Z readback confirms CLOSED, revoked/expired session, DELETED/physically_clean, no held slots or producer lease. Ordinary TEST restored Liveb2adfa4/dep-dc9ouu8jo6nc7395e3ug, health200/security headers04:16:24.081Z. PR169 final/postmerge CI and reproduction passed; exact remote/local temporary branch removed. Product TTLs unchanged.

## Small experiment

Four private verification loops now allocate at most1MiB, capped by the validated file size (plus one byte where the original loop checks growth). This reduces asynchronous read calls. Full stat/size checks, every pinned hash and distribution file, partial-read loops, EOF probes, original descriptors/closure, fresh gates, abort/deadline checks and all processing limits remain. No caching, skipped validation, new parallel read or runtime budget increase.

A scratch buffer may grow by up to960KiB. Small-file buffers shrink. Version retainBytes still keeps copied chunks and a final concatenated buffer, so scratch size alone is not RSS acceptance.

## Local measurement and proof limits

Read-only fresh-process ABBA64KiB/1MiB/1MiB/64KiB verified the same47complete files/163718820bytes, including local Node/current compiled graph, committed-pinned Linux distribution/binaries and retained-image workloads. Each run retained47separate EOF reads. Data reads2534/197/197/2534; elapsed439/137/145/225ms; CPU user+system219/125/126/235ms. Maximum synchronous hash slice0.269/0.890/1.068/0.246ms. Evidence: root phase30-feasibility/preflight-read-batching-20261205.json.

OS caches were not reset; no cold-cache claim. The local Node/graph pin preparation happens before timing and affects process-lifetime peak RSS (153280-153536KiB); end RSS was67559424-67612672bytes for64KiB/76443648-76517376bytes for1MiB. The hashing-only benchmark excludes retainBytes copies/final concatenation, SQL gates, broker IPC/copying and Render CPU/runtime equivalence. It supports read-call overhead reduction, not production speed or memory acceptance.

Meaningful portable RED: complete2.5MiB Node verification required40reads versus the bounded<=4 target. GREEN77tests/4suites includes full hashing with32KiB partial reads, truncated/appended/corrupt bytes and cancellation/expiry without later dispatch. Typecheck/build/syntax/diff and independent review PASS. Added actual Linux modes use the same original FileHandle.read promises/close while requesting partial32KiB chunks for the Node image and complete pinned source distribution/retained images; original C/native execution and genuine closure must still pass. Final Linux CI and actual Render baseline/boundary/headroom retests remain required.
