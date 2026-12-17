# Phase 30 sealed-image copy batching

Task 002 remains remediate. Actual TEST run17 on 4f0de73 reached NORMALIZE at13,999ms but exhausted the unchanged15,000ms job budget at OUTPUT_PROBE command admission (observed15,298ms). Native parent-wall broker preparation summed4,274ms and admission5,772ms including the unfinished gate. These include scheduling and transport; they do not isolate removable C CPU or SQL CPU.

Prior isolated Linux ABBA measurement on PR171 found4KiB copy/audit CPU about9-14ms versus64KiB about3-5ms, with complete input/audit bytes, hash, EOF and original process closure. This supports a bounded experiment, not a predicted full Render pipeline pass.

## Production change

Change exactly one automatic buffer in sealed_image from4096 to65536bytes. This adds61,440bytes of stack per broker, with only serial native brokers in the existing whole job. Other4096byte buffers, read/write loops, fresh checks, caps, original EOF/FD closure, inode/seal checks, native executable pins and SQL admission remain unchanged. The ASCII-LF header pin is now26106bytes /7587584185b5023fbb6af775c4c077e84d20c928c7ba6e19fe09cca6346e95df. Native processor versions remain unchanged; broker package identities must be rebuilt and independently approved from the exact source.

## Regression and measurement fidelity

Old-source actual Linux RED: head8f3765f19037ae5557b7a92d129a9d5b0a53ae55, CI47506613962/job145632220690. Canonical FFmpeg regular copy/audit used3459pread calls versus219 required by the64KiB read budget. Failure occurred after original full audit/hash/EOF/process close; no native execution. C and its source pin were still unchanged at this head.

The measurement now compiles an unmodified canonical fixture separately from disposable4KiB/64KiB comparison variants. Exactly one whitelisted buffer anchor may be rewritten in comparison variants. Canonical observations enforce the syscall bound. Test-only wrappers cap actual read/pread syscall requests to997bytes and writes to251bytes, so the original C loops handle short results; full parent hash/bytes/EOF/original close remain mandatory. These fault samples are not canonical performance measurements. The separate backpressure fixture holds the audit reader until an instrumented real POLLOUT timeout sends a one-byte test-only sideband marker. Only then does the parent resume. It requires the timeout, exact marker/sideband EOF/close, full audit hash/EOF and original process close. This avoids a timed-pause or partial-write assumption; these fault fixtures are not canonical performance or Render headroom measurements.

A real parent-observer FFmpeg case pauses the large original audit transport, cancels foreground work, requires original custody remain pending with no command admission, then drains the complete pinned audit/hash/EOF and joins genuine NO_COMMAND_FORK closure. Existing boundary/truncated/extra input, auditEOF withholding, missing seals, expired permit and resource tests remain required.

## Acceptance still pending

Portable source-pin/package/read-barrier tests pass15/15. Final Linux GREEN, full CI/reproduction, native RSS within existing192MiB bounds, independent final review, merged-tree checks and exact-source TEST resource/private-provider/UAT remain required. No budget, auth, SQL, provider or paid-tier change. Keep Phase30-002 remediate and complete remaining002 gates before003-006.
