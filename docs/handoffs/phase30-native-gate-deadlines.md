# Native invocation minimum admission windows

Source-only integration hardening. The earlier broker and command callbacks were
separate fresh gates but the contract did not explicitly state whether a shorter
broker-returned lifetime constrained the following command. Root selected the
conservative minimum for each ORIGINAL invocation, consistent with worker custody.
This is an explicit clarified integration policy, not a claim that every prior
receipt proved an already-specified historical defect.

Each observer now stores `admittedDeadline`, initialized from its existing original
limit. Every accepted callback may only shrink it and reschedules foreground
expiry to that minimum. A command gate cannot return a longer deadline than the
original accepted broker window; an already-expired window prevents invoking the
next gate. Final version/source validation, pending original file/output closure
and the returned result must finish within the same minimum. Version bytes are
captured once before validation and the final monotonic sample.

The immutable original global `deadline` remains separate: normalized artifact
custody retains that original job cap, not an accidentally propagated command-only
TTL. No new protocol, original signal, gate, child, file or closure receipt is
created on timeout. Foreground expiry seals forwarding while original pending
callbacks/handles/child/stdio remain retained until genuine settlement. Existing
NO_BROKER_DISPATCH/NO_COMMAND_FORK/COMMAND_CLOSED classifications are unchanged.

Read-only in-memory public API evidence on the previous source: both FFprobe
version and source probe accepted success at monotonic200 after broker150 when the
command gate returned900 under overall1000. Synthetic stream/file callback data
prove API semantics only, never actual Linux kernel behavior.

TDD: after correcting test-only nextTick/event-loop flushing, meaningful RED6fail/
5pass11 (5.731s): expanded command, pre-next-gate expiry and narrowed foreground
expiry fail for both APIs; positive/late-close/source-validation controls pass.
Initial two8fail/3pass runs included four synthetic harness precondition failures,
not six additional product findings. GREEN11/11 (6.442s) uses separate private min.
A separate version postvalidation RED1fail/11pass12 (8.071s) then GREEN12/12
(7.065s) proves late validation cannot restore success. Final affected suites:
96/96 in8 suites PASS10.7s. Typecheck and actual Nest build PASS. No Linux run,
provider/runtime activation, schema or Production change was performed here.
