# Retained version-image allocation candidate

Status: locally verified allocation candidate; Phase30-002 remains REMEDIATE_AND_RETEST. This record covers local validation, not Render acceptance.

Only native-time-observer.ts ownedSource retainBytes=true changes. After original stat/expected-size/maximum validation it allocates one size+1 buffer, reads directly into it in at most1MiB requests, hashes each actual span, rejects growth beyond the declared size immediately, and requires exact logical size/full expected SHA/EOF. It returns a logical subarray; caller final SHA and broker stdin protocol remain unchanged. Existing original FD flags, sourceFiles ownership, awaited original close and uncertainty behavior remain. A local live check also follows each awaited retained read. Manifest/nonretained behavior, all caps, budgets, freshness/auth/SQL and other native observers remain unchanged.

## Observed RED and GREEN

The test-only CJS harness extracts the actual private function through the TypeScript AST and transpiles it into a private VM with a counted Buffer facade. No production export/hook was added. Real async reads use an owned synthetic tempfile; preparation/fixture bytes are outside allocation counters. Cleanup unlinks only its known file and removes its owned directory nonrecursively.

Unchanged-source RED:15cases,12passed/3failed. The2.5MiB retained image allocated6,291,456bytes against the<=2,621,441 target. Both append-below-maximum cases rejected after2reads rather than immediately after1. Candidate GREEN:17reader cases pass, including forced32KiB reads, append/truncate at and below maximum, corruption, cancellation/expiry between reads and during held supplied-reader settlement, delayed original close and failed-close uncertainty/retained exact ownership. Native-time/source observers, time/native admission and whole-job targeted set:6suites/102tests passed. After the final held-reader harness correction, the17reader cases passed again. Typecheck, Nest build and diff whitespace check passed. No full suite or network audit was run.

The held-reader case starts the real FileHandle.read before delaying its outward supplied-promise settlement and still awaits the original read. This proves no early helper settlement/close while that supplied read is pending; it does not prove the operating-system I/O itself stayed pending. Failed close is a synthetic lost acknowledgement after actual fixture FD closure, preserving the helper's uncertain-handle branch without leaking a real local FD.

## Local before/after allocation evidence

Root artifacts: phase30-version-image-baseline.json and phase30-version-image-after.json; both created exclusively WX. Each performs one actual-helper call per size using Nodev24.18.0/win32. Scope: LOCAL_HELPER_ALLOCATION_NOT_RENDER_RSS_GC_OR_RUNTIME_ACCEPTANCE. Source HEAD0bc5fe93069789a332f9eb4951ae09f7026b8d38; after measured the dirty candidate tree. Baseline function SHA256 acac49484a1898f0362a655104cce14c03b1cbf220ada921065af946d2dd48c6; candidate ceadcc57a9aa334e3a83f84b4373d098a1849447de237431d58d1947a791d53e.

|Synthetic image bytes|Before allocated bytes|After allocated bytes|Saved bytes|
|---:|---:|---:|---:|
|7,081,296|15,211,168|7,081,297|8,129,871|
|6,868,128|14,784,832|6,868,129|7,916,703|
|Total|29,996,000|13,949,426|16,046,574|

After each call: one allocation of N+1, zero Buffer.from/concat/chunk-copy bytes,8reads including one separate1byte EOF probe, exact returned bytes/hash, one completed original close and empty sourceFiles. Before each call: one1MiB scratch allocation plus N chunk-copy bytes and N concat bytes. Both images use the same synthetic bytes/hash before/after; these are not the native executable pin hashes.

Windows lacks O_NOFOLLOW/O_NONBLOCK: the unchanged exact flag expression evaluates0 locally. Linux CI must exercise the original flags and real native/custody behavior; Windows equality is not Linux security proof. Synthetic live checks are not authorization evidence. These counts establish helper allocation reduction only; no Render RSS/GC cause,15s speedup, headroom or full pipeline acceptance follows. Fresh independent review found no substantive issues. Linux checks and exact-runtime verification remain outstanding.
