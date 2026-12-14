# Phase 30: private program preflight read storage

Repeated verification of pinned program and distribution files now borrows a lazy buffer owned by the original invocation. Capacity grows to at most 1 MiB. Serial reads reuse storage; overlapping use fails before the callback runs. Original closure drops the buffer and refuses closure while a borrow remains pending. No global pool, cached file contents, skipped hash, or shared media snapshot is introduced.

The original file descriptors, complete reads, size/hash/EOF checks, admission order, ten native commands, 15-second deadline, and uncertain-close behavior remain in place. Native version executable snapshots and copied manifest bytes retain independent ownership. The three Linux namespace fixture graphs include and hash the new module; worker parent provenance also records its hash.

Local verification: 157 tests across 10 suites passed; full TypeScript check passed using the primary checkout's installed dependencies. The isolated Windows ABBA experiment performed 32 complete program reads per sample: allocation fell from 32 buffers / 9,306,088 bytes to one buffer / 1,048,576 bytes. Local wall time and process CPU showed no demonstrated improvement. This experiment used Node and program source files, not the actual ten-command native workload; it supplies no Render throughput or complete resource acceptance.

Required next verification: current-source Linux CI and a fresh sampler-disabled original-video TEST run on Render Free. Phase 30-002 remains REMEDIATE_AND_RETEST until the runtime and complete resource/interference gates pass. Production remains unchanged. Revert this focused source change if runtime evidence shows a regression; never widen the deadline or omit native checks to make it pass.
