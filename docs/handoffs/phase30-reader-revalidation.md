# Startup reader: reuse its original structural graph

The reader previously recompiled the complete pinned manifest whenever its live check ran, including genuine health capsule checks. It now retains the boot-private frozen compilation and rechecks full manifest bytes/hash against its original frozen identity, current process/configuration inputs and the original envelope window. Initial full compilation, DATABASE_URL/TLS checks, original monotonic/observation deadlines, SQL ownership, stop/fail behavior and all media limits remain unchanged. No shared cache or new authority is introduced.

Regression: three genuine health checks produced18 compiler calls rather than1 (RED1failed128passed). After the focused change,129tests across startup runtime/reader/compiler passed with detectOpenHandles (14.571s); typecheck and build passed. Source, bytes and expiry drift still deny the next health continuation. Actual Linux CI and full Render media acceptance remain pending; no pipeline speedup is claimed. Latest run22 CPU observations are process-wide intervals, including concurrent health requests, and cannot identify exclusive SQL/child/job CPU.

Actual compiled clean-Node COLD proof passed6/6 with zero skips (496.4294ms). Independent source review found no actionable issues; no tests were claimed rerun by that reviewer. Full Linux CI and Render acceptance remain pending.
