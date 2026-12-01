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
sudo -n env -u NODE_OPTIONS -u NODE_PATH "$(command -v node)" --test scripts/phase30-native-broker/worker-custodian.node-spec.cjs
```

The harness explicitly builds a separate worker-only role, checks source pins,
ELF/ABI and compiler receipt, stages a read-only hashed compiled graph and runs each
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
receipt remains valid history; corrected 13-case Linux acceptance is pending.
