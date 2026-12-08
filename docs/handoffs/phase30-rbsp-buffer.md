# RBSP buffer candidate

Status: local candidate for fresh review. Phase30-002 remains REMEDIATE_AND_RETEST; no Render latency, GC cause, headroom or 15-second acceptance claim.

The production diff changes only three lines in src/attachments/video/binary.ts:rbsp. After the existing minimum-length/header guard it allocates one zeroed Buffer of nal.length-1 bytes, writes accepted payload bytes using an offset, and returns the logical subarray. The complete scan, every emulation-prevention condition, reset behavior and error type remain unchanged. Input/output storage remains detached. No caller, public export, freshness/authorization check, native decoding, budget, resource cap or ownership lifecycle changes.

## Verification

Unchanged-source RED:16 tests,15 passed and one allocation guard failed because actual rbsp used Buffer.from(number[]) once. An initial test-table typing error was corrected before that meaningful RED. GREEN:5 targeted suites/61 tests passed across binary, AVC, MP4, source and normalized observers. After strengthening the allocation assertion to include all Buffer.from bytes, the16 binary tests passed again. Typecheck, Nest build and diff whitespace check passed. No full suite, network audit, deployment or runtime test was run.

Focused coverage includes legal escaped next bytes0..3 at boundaries, repeated escape resets, minimum/header rejection, terminal/truncated escape, illegal escape next bytes, unescaped00 00 [0..2] after a long valid prefix, bidirectional source/output isolation, and one zeroed payload-sized allocation without a number-array copy. The allocation guard extracts the actual function into a private VM; global Buffer is never patched and no production hook/export was added.

## Local measurement provenance

Root artifact phase30-rbsp-baseline.json was created exclusively WX. Scope: LOCAL_PRIVATE_VM_RBSP_PARSE_NOT_RENDER_LATENCY_GC_OR_ACCEPTANCE. Nodev24.18.0/win32; source99f3045d1f329e0fc6636ce3b0eef1d5bb413898; actual synthetic fixture2,918,996 bytes, SHA256 598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98.

The read-only benchmark loaded the actual TypeScript parser graph in private VMs, replacing only the local rbsp declaration for the experimental candidate and retaining the original content/error import. Compilation/setup were excluded. Timing used ABBA with5 full parses/block,20 parses total, no timing hooks/counters and no warmup/cache reset. Windows CPU counters are coarse and include process GC/native threads.

|Mode, block|Five parses elapsed|Process user+system CPU|
|---|---:|---:|
|Original A1|374.256ms|390ms|
|Buffer B1|36.811ms|16ms|
|Buffer B2|38.092ms|31ms|
|Original A2|364.689ms|375ms|

Per complete fixture parse:384 RBSP calls consume2,787,607 NAL bytes and return2,787,208 logical bytes. Original creates2,787,208 JavaScript number-array entries then384 Buffer.from copies totaling2,787,208 bytes. Candidate creates384 buffers totaling2,787,223 bytes with no number-array entries/from copies. JavaScript backing-array capacity/heap bytes were not measured; this is not a claim that output Buffer allocation decreases. The additional15 capacity bytes correspond to removed escape bytes.

Slice calls dominate:338 non-IDR and22 IDR slices return2,786,289 bytes;22 SEI calls return902 bytes; SPS/PPS return only17 bytes. All384 actual NAL outputs were byte-equal; ten original/candidate invalid-pattern comparisons rejected with the same AttachmentValidationError/code. The full byte scan remains necessary even though slice-header Bits reads only three Exp-Golomb fields.

Original function SHA256:874acc23f991a7371585933f9ebeb5ca4c473cb82ffb145da78330706991b31c. Experimental benchmark declaration SHA256:da323cfcf91236b761355ea415d71e9e59948ffa68d6fffd41cc8c6584ebbcde. Final formatted candidate SHA256:7e7a864f3f2b9f28931492a44bc6ee3f35347e871bf520d7189e63b4c95d1909. The timing rows belong to the experimental declaration, whose allocation/scan algorithm matches the final three-line diff; they are not a deployed or exact final-file timing receipt.

These local measurements support removing number-array growth/copying. They do not attribute UAT35's unprofiled interval or SourceDecode closure time, establish Render speedup, or satisfy full Phase30 acceptance. Fresh review and Linux/exact-runtime verification remain outstanding.
