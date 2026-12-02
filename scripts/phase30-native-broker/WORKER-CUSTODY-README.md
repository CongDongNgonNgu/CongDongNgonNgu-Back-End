# Original controlled worker source-validation custody

This is a source-validation cut, not controlled VIDEO finalization. The only fixed
entry validates the existing bounded MP4 structure and returns
`SOURCE_VALIDATED_PENDING_NATIVE` / `SOURCE_PROBE`. It cannot run native commands.
The ordinary video worker and processor are unchanged.

`createControlledVideoWorkerCustody` accepts independent expected SHA256 pins for
current `process.execPath`, the fixed compiled entry, fixed broker, and exactly
eight compiled validator graph members. It never accepts a Node executable path,
command arguments, worker-selected paths, callbacks from worker IPC, or environment
inheritance. These startup pins require separate review; the build manifest and
CI-observed hashes are consistency evidence only, never approval of themselves.

The parent reserves an opaque preparation before input copying, asynchronously
opens/hashes original read-only files using explicit offsets, spools at most
3 MiB into one private fixed source file, and passes the same Node/script/source
FDs. The fixed C custodian executes Node with 64 MiB old-space, 4 MiB semi-space,
clean locale and one libuv thread. Script FD4 plus `--preserve-symlinks-main` and a
fixed `createRequire` anchored at graph directory FD7 resolve the closed compiled
graph. The graph files are hashed before launch, but lookup through a directory FD
is not an immutable content store. Read-only/SRI staging and independently reviewed
host Node/application-code immutability are required before any runtime use.
Same-inode writes, privileged tampering, native code pin approval, aggregate
192 MiB tree RSS accounting, real native resource supervision, worker/native
command IPC, remaining seven commands and complete VIDEO publication remain open.
The cut uses less than the frozen 64 MiB temporary-file allowance; it does not
establish a general temporary-filesystem sandbox.

The worker-only broker is a sibling of future command-only brokers. Its sole
waiter captures an original worker pidfd before reap, adopts descendants as a
subreaper, sends signals only through original pidfds and requires actual root
reap, native stdout/stderr EOF and authoritative `waitid(...,__WALL)` ECHILD.
Worker stdout, ChildProcess.close, numeric PID/group absence, namespace exit, and
worker DONE are individually insufficient. A last actual fd0 read and monotonic
check occur immediately before fork. Unknown observations retain the last owner.
The parent also joins original child stdin close, actual broker/pipe closure,
pending fresh gates, original FileHandle close promises and successful exact
owned-directory removal. Foreground timeout never replaces those promises.

The parent captures one absolute monotonic deadline (maximum 15 s). The broker's
15 s guard starts at startup. Its original challenge contains kernel uid/gid,
parent PID, nonce and C monotonic sample. Mapping is
`min(originalCGuard, Csample + remainingParentAtSend - 2ms)`. This is conservative
under the same Linux time-namespace/rate assumption; transit subtracts lifetime,
never renews it. Independent suspend/time-namespace changes are not accepted as a
clock bridge. Fresh broker and worker gates are separate; no SQL locks span I/O.

Build/proof (reviewed Linux x86-64, compiler and existing application build needed):

```sh
npm run build
node scripts/package-phase30-worker-custodian.cjs
# Pass the separately captured CI artifact SHA from the runner package receipt:
sudo -n env -u NODE_OPTIONS -u NODE_PATH PHASE30_WORKER_BROKER_SHA256="$PHASE30_WORKER_BROKER_SHA256" "$(command -v node)" --test scripts/phase30-native-broker/worker-custodian.node-spec.cjs
```

The normal CI runner explicitly builds the separate worker-only role and records
its source pins, ELF/ABI/compiler receipt and actual binary SHA. The root harness
only verifies the existing readonly package against that separate required SHA;
it never compiles or writes into dist. It stages a read-only hashed compiled graph and runs each
fixture in an owned fresh PID namespace. Only the original unshare holder is
SIGKILLed on containment timeout. The actual C EOF-barrier fault is compile-time
only and never included in the packaged runtime binary. Modified descendant,
stderr and delayed entry scripts are closed test fixtures, not approved app code.
The nonroot case drops the original fixture process to uid/gid 65534.

Local Windows evidence: executable boundary RED 13 fail / 3 pass (missing API;
three negative cases merely also threw), then 16/16 pass. Cancellation-before-run
regression RED 1 fail / 16 pass, then 17/17 pass. Two intermediate TypeScript stdio
tuple failures ran zero tests. Linux/C compiler proof is NOT_RUN locally; Node
syntax/type/boundary tests cannot substitute for the real kernel suite. The earlier
quota auto-review rejection executed neither requested command; restored commands
are recorded separately. No runtime flags, schema, providers or deployment changed.

Actual initial Linux CI 46683764256 / job 142771950682 executed all 13 fixtures:
1 passed (received-EOF barrier), 12 failed, 0 skipped / 13478.355355 ms.
The positive source case reached its result/original-closure assertions, then
cleanup verification incorrectly counted the packaged broker FILE as a private
job directory. That same overbroad assertion prevented the setid fixture from
restoring a shared broker mode and contaminated later cases (including pending
gate/handle-close timeouts). The fixture now counts only actual generated job
directories and uses an exclusive, separately pinned setid broker copy; no shared
mode mutation/restore is needed. The final C completion clock also rejects an
unknown zero clock rather than reporting command success. The initial failed CI
receipt remains valid history; the corrected 13-case worker step later passed,
while full CI remained blocked by the ownership failure recorded below.

CI ownership correction: PR131 CI46684881624 / job142776002967 executed the
corrected worker step 13/13 successfully, then the FULL CI failed at Build:
EACCES unlink dist/attachments/processors/worker/phase30-worker-custodian.
The sudo harness had built a root-owned package directory in the runner checkout.
PR132 CI46686161631 / job142780583607 hit the same build failure after its
source-native step also passed. These full CI runs remain FAILED, not green.
The corrected workflow builds once as the ordinary runner before sudo and logs
PHASE30_WORKER_BROKER_SHA256 through GITHUB_ENV. The root harness requires that
external job pin and verifies exact role, sources, fixed ABI/flags/compiler
metadata and readonly binary/manifest/source bytes. Test-only fault compilation
remains inside its exact private /tmp fixture root. No checkout chmod/chown or
build bypass is introduced. Runtime pin approval remains independent of manifest
self-declaration and this diagnostic CI receipt.
Verifier TDD: 11 fail / 1 pass / 12 (missing verifier,179.8028ms) to
12/12 pass168.6709ms; subsequent readonly-metadata case and final checks recorded
with the correction commit. Windows synthetic package tests normalize only the
fixture executable stat mode because Windows cannot represent Linux execute
bits; they do not claim a Linux executable/ABI observation.

Final correction verification: worker package13 + existing broker guards14 =
27/27 pass195.3585ms; custody17/17 pass10.992s; tsc and actual Nest build PASS;
both Node syntax checks, workflow YAML parse, canonical C pins and diff checks
PASS. The corrected runner/sudo split still requires actual full CI evidence.

Shorter admitted-window correction: API regression RED3 fail /18 pass /21
(6.016s) showed final validation or owned cleanup could overrun an original
shorter broker/worker admission window yet return success under the overall
limit. Store only the minimum admitted absolute deadline and recheck it after
validation and after cleanup/before returning. GREEN21/21 (5.282s), tsc and actual
Nest build PASS. The four new semantic tests use explicit synthetic original
I/O/stream callbacks with a positive on-time control; they do not claim kernel
proof. Late rejection preserves the same genuine original closure classification.
Ownership-repair CI46788881215 remains IN_PROGRESS at SQL when recorded here;
its full CI is not inferred green, and the earlier actual Build failures remain
distinct historical receipts. This source patch grants no full VIDEO/runtime or
Production acceptance.
