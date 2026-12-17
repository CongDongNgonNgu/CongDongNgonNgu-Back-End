# Native original-owner terminal resource accounting

SOURCE_ONLY / LINUX_NOT_RUN_LOCALLY / PARTIAL_RESOURCE_ACCOUNTING.

This connected cut adds a separate bounded `RESOURCES` frame before the unchanged
COMMAND_CLOSED terminal: exact kind, sequence0, original nonce, status, plus
selfPeakBytes/rootPeakBytes. The original C command custodian records its own
getrusage(RUSAGE_SELF) high water and the ORIGINAL DIRECT GNUtime child's raw
waitid(P_PIDFD,...,&rusage) fifth-argument result before sole-waiter reap. It never
looks up FFmpeg/FFprobe descendants through a numeric PID or proc scan. GNUtime's
existing positive `%M` terminal metric remains mandatory for source/output
commands. Additional direct-root accounting does not replace it.

The shared raw-wait hook is optional behind PHASE30_RESOURCE_OBSERVATION; existing
worker C remains macro-off. resource-observation.h and the actual changed core are
included in both exact canonical source pin inventories. A worker arm can opt in
later and use root_peak_rss_bytes/observed_self_peak_bytes after genuine original
closure, without changing terminal shape. No new arbitrary executable/argv, live
native PID, caller metric field or worker IPC authority is added.

Native observer status parsing rejects duplicate, wrong nonce/kind/sequence,
postterminal or malformed frames. Actual zero is not replaced by a fabricated
baseline: authenticated failed-command retirement may still yield genuine
COMMAND_CLOSED after all actual closure facts; zero cannot grant success or a
positive resourceObservation. Positive data is accessible only through the same
observer's original invocation AND genuine closure receipt. Copies/foreign or
no-command receipts reject. Unknown provenance stays retained.

The existing finite binder consumes these private facts only after foreground and
original closure have joined. It records at most10 distinct original tickets,
with maximumCommandBytes=max(CbrokerPeak+GNUtimeRootPeak+nativeGNUtimePeak) across
fully serialized closed commands; versions have no additional native GNUtime
metric. Overflows, invalid records or observed excess192MiB fail closed and stop
successor preparation. Both standalone source/version observers also deny their
command-only excess. Snapshot fields are detached/frozen and are data, not OS
attestation or runtime authority. A public pure helper accepting numbers is a
strict accountant, not a source of resource facts.

GNUtime direct-root wait usage may include its waited native child peak, so adding
both can double-count. This is deliberately conservative observed accounting,
not exact instantaneous aggregate or a memory hard cap. It cannot promise killing
native execution before a terminal peak becomes observable. Whole-job integration
must add original worker+worker-custodian observations; command serialization and
all prior child/stdio/handle/gate closure must hold before max rather than sum.
Parent Nest/inline-buffer headroom remains a separate actual TEST gate.

Scratch64MiB accounting is NOT_IMPLEMENTED in this cut. It needs a separate
original-FD/fstat/reservation registry with alias identity and simultaneous memfd,
source, normalized and thumbnail lifetimes; RSS is not a substitute. Worker arm,
whole-job consumer and scratch remain the next connected increment, not optional
acceptance work. Full VIDEO SQL/resource/provider/HTTP/deployment acceptance and
natural history/independent physical cleanup remain required; STOP before31.

TDD: strict account initial11FAIL11/6.745s missing export ->GREEN11/5.555s.
Connected original frame/binder tests cover missing/duplicate/foreign/zero,
original receipt copy rejection, threshold exactly192MiB vs excess, finite10,
accessor/overflow rejection, immutable snapshots and actual successor gating.
Focused affected10suites120PASS8.77s; package/source/ABI guards27PASS177.7311ms.
One synthetic fixture typing failure (literal1024/2048 inference) ran zero tests
for that suite and was corrected; unrelated29 tests passed that invocation.
Local type/build/syntax/pins checks supplement only Windows semantic evidence.
Real Linux compilation/ABI/positive owner peaks, original quick commands and the
new zero/duplicate compile-time fault cases remain pending CI. Preserved raw Time,
version/source/thumbnail and worker kernel cases are not inferred green.

Primary sources: https://man7.org/linux/man-pages/man2/waitid.2.html (raw fifth
rusage argument); https://man7.org/linux/man-pages/man2/getrusage.2.html (child
ru_maxrss is not process-tree sum); https://www.gnu.org/software/time/manual/time.pdf
(%M lifetime peak). No reviewed GNUtime binary or frozen numeric limit changed.
