# Clean Node COLD import proof

Source-only negative proof for the built diagnostic boot/authority dependency
graph. It does not establish valid activation, receipt/deployment binding, owned
SQL, real Nest HTTP assembly, headroom, provider isolation or whole-runtime drain.

The fixed `phase30-diagnostic-cold-proof.cjs` runner starts only the fixed
`phase30-diagnostic-cold-child.cjs` main file with the real Node executable. There
is no caller module path, factory, product mock, context, receipt, platform or
`process.execArgv` override. Present NODE_OPTIONS/NODE_PATH (including empty) and
all extra runner arguments are rejected before spawn. The child checks actual
empty execArgv/main-file identity and accepts only the closed environment policy.
Parent passes NODE_ENV=test and existing PATH/SystemRoot only, without inheriting
DB/provider credentials, deployment identity or activation input.

On observed local Windows Node24, process creation adds these key names despite
the exact explicit parent environment: HOMEDRIVE, HOMEPATH, LOGONSERVER,
SYSTEMDRIVE, TEMP, USERDOMAIN, USERNAME, USERPROFILE and WINDIR. The child accepts
only this additional fixed list on actual win32; it does not delete/sanitize
those keys, log values or pretend this is a hermetic secret-denial proof. Linux
retains the strict NODE_ENV/PATH/SystemRoot key policy. Extra credential, loader,
DB and Render names are rejected; no caller platform override is available.

Before requiring the actual built boot module, negative boundary tripwires cover
actual pg Pool construction, net/tls connects, child process spawning/execution,
worker_threads construction, crypto UUID allocation, new timers and .env/.env.*
file/directory reads (including process.loadEnvFile). Normal compiled-module file
loading remains allowed. Errors are bounded fixed diagnostics; no environment or
provider values are emitted. No product module/class/context/receipt is mocked.

A genuine `new DiagnosticProcessBoot(undefined)` must have state COLD and null
identity, remain COLD after original start, return null from original activate,
and become STOPPED after original stop, with zero tripwire hits. Success requires
normal actual child close with exit0, no signal/stderr and one exact bounded JSON
record. The 30-second watchdog requests TERM, then requests KILL after a fixed
further five seconds if the same original child has not closed. Both timer
handles clear only on original close. An error records failure and starts the
same idempotent TERM/KILL containment while retaining original custody; even
reentrant kill errors cannot settle the join. All watchdog outcomes remain failed even
if late output appears. The parent model proves an ignored TERM escalates to
KILL and stays pending until original close. Watchdog/kill is containment failure, never successful
quiet. It proves this finite absent-activation path, not full transport drain.

## Verification

Initial RED: both missing-runner cases failed (78.025ms). Actual first child RED
caught Windows-added key names before product import; source-compatible closed
platform policy resolved it without deleting environment evidence. Runner tests
prove empty/nonempty loader values and arbitrary arguments produce zero spawns;
the same child validator denies unknown keys without mutating them.

Integrated origin/dev after PR151 (b3af1ca). Local Nest build and TypeScript PASS.
All six node:test cases PASS708.015ms, including actual compiled child605.214ms,
TERM/KILL escalation and error-before-close original custody. Standalone fixed
runner also exits normally with the exact COLD/null/STOPPED JSON and zero hits.
CI has one fixed
after-Nest-build step; actual Linux execution remains pending CI. No database,
network/provider request, deployment, public flags or ordinary bootstrap changed.
