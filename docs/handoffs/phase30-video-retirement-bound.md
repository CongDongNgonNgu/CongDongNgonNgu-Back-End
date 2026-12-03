# VIDEO original-object retirement bound regression

Actual CI46869178172/job143418479917 reached the combined SQL consumer suite, then gate0 run revocation retained retryRetirements.remaining=1. The held singleton prevented subsequent gate1..21 cases from reaching their expected callbacks. This run is RED; no subsequent SQL-green claim is made here.

The mocked WholeVideoJob already releases its genuine fixture receipt in run.finally and retire. New actual-adapter callback rejection tests at all22 slots passed before any fixture change, ruling out the initial missing-receipt hypothesis. No mock closure or product quiescence rule was changed.

Confirmed product cause: AttachmentLifecycleLedger.rejectProcessing accepted three deferred originals only for IMAGE. The shared controlled VIDEO continuation passes the exact source/normalized/thumbnail triple even when rejection occurs before derivative allocation; VIDEO fell through to the TEXT limit of two and threw ATTACHMENT_LIFECYCLE_CONFLICT inside retirement. The transaction rolled back and correctly retained processing ownership.

Minimal fix adds VIDEO to the three-object media bound. TEXT remains two, IMAGE remains three; actual objects must still belong to the supplied original list. This method still neither inserts cleanup jobs nor releases processing ownership on its own. Original native/read/moderation/PUT closure proofs remain required by the controlled continuation before invoking retirement.

Verification: lifecycle RED exactly1failed/8passed (VIDEO triple), then GREEN9 lifecycle cases; combined lifecycle, mocked original closure, VIDEO observation/retained original and controlled media suites98tests/4suites PASS. TypeScript noEmit PASS. Local SQL NOT_RUN (no configured target); actual PostgreSQL rerun on CI is required. Native+SQL WIP in the separate phase30-video-native-sql worktree is untouched by this fix.
