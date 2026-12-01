# Standalone owned-process feasibility probe

Research fixture only. No runtime integration, VIDEO command bridge, production broker, deployment acceptance, or permission to signal an existing application. This does not select the eventual OS design.

## Execution boundary

On a real Linux host, run:

```
sudo -n env -u NODE_OPTIONS -u NODE_PATH /absolute/node --test /absolute/repository/scripts/phase30-native-broker/owned-process-probe.node-spec.cjs
```

Requires Linux >=5.4, actual working `pidfd_open`, `pidfd_send_signal`, `waitid(P_PIDFD)`, subreaper support, `cc`, a root host Node process, and `unshare` with PID/mount namespaces. The whole reviewed harness is invoked via `sudo -n`; individual fixtures never launch nested sudo. Missing support fails; no skipped Linux proof is reported green. This harness has not been run on Linux locally. Windows local checks are `node --check` only; local kernel results remain **NOT_RUN_LINUX**. After independent review, actual CI46592250857 job142452693387 step9 completed SUCCESS on2026-12-01; final original job logs confirm10/10 fixtures passed with0skipped in1801.195561ms. Full CI later failed its unchanged security audit on development-only cross-spawn7.0.6; PR121 contains the separately reviewed compatible7.1.2 lock repair. That failure remains recorded; it does not invalidate the narrow actual kernel receipt or establish whole-job success. That narrow CI receipt is separate from local execution and from deployed runtime acceptance.

The Node test compiles the adjacent C11 source under a fresh owned temporary directory using strict warnings. It then invokes only that hash-checked compiled binary in a new PID namespace. Namespace init requires Linux, uid 0, PID 1 and a PID-namespace link different from the host's captured link. The child environment is minimal; it does not inherit NODE_OPTIONS, NODE_PATH or credentials. Only the ten closed test mode names are accepted. No arbitrary executable, shell or argument bridge exists in the probe.

The namespace init's original C-child handle/status pipe is retained. A five-second namespace watchdog exits PID 1 on failure; the kernel then kills that namespace's remaining processes. Each host fixture directly owns the original `unshare` process handle. Its nine-second timeout sends SIGKILL to that original namespace holder; `--kill-child=SIGKILL` then kills only its original namespace init. There is no nested sudo process to swallow/forward timeout signals. A host timeout is a failing safety fallback, never a cleanup/quiet receipt. No host PID/PGID kill or global /proc scan is used. UNKNOWN brokers remain alive until the namespace owner exits; namespace teardown is explicitly not an OWNED_FIXTURE_REAPED result.

## What is being investigated

The single-threaded C subreaper resets SIGCHLD to default without SA_NOCLDWAIT, owns its fixture descendants, and is their only reaper. It captures each direct child's pidfd before any reap, signals only through that original fd, and reaps through `waitid(P_PIDFD)`. Adopted descendants are discovered through the broker's own `/proc/self/task/<tid>/children` only as a hint. An omitted/empty hint never proves completeness: final `waitid(P_ALL, WEXITED|WNOHANG|WNOWAIT|__WALL)` must report ECHILD, after every captured record was reaped. All errors, deadline exhaustion and record-capacity exhaustion retain UNKNOWN.

Fixtures cover normal original exit, root death plus adoption, double fork, an orphan's later fork, actual EINTR from SIGALRM during blocking waitid, and private control EOF. Closed test faults omit the discovery hint, provide an invalid control byte, reduce record capacity to one, or reject a later pidfd acquisition. The final fault is explicitly scripted; it is not evidence of an actual ENOSYS kernel. No fault disables a production guard because there is no production path here.

The result labels are only `OWNED_FIXTURE_REAPED` and `UNKNOWN`. No native SUCCESS, provider quiescence, reusable ownership handle, restart recovery or application cleanup authority is emitted. Actual VIDEO worker IPC admission, exact native process identity/limits, clock-domain mapping, startup freshness and native/output closure remain separate unimplemented gates.

## Primary references

- [pidfd_open](https://man7.org/linux/man-pages/man2/pidfd_open.2.html): unreaped original-child identity requires default SIGCHLD, no SA_NOCLDWAIT and no competing reaper.
- [waitid](https://man7.org/linux/man-pages/man2/waitid.2.html): P_PIDFD requires Linux 5.4; WNOWAIT preserves the child for later original-fd capture/reap; __WALL includes clone children.
- [subreaper](https://man7.org/linux/man-pages/man2/PR_SET_CHILD_SUBREAPER.2const.html): orphaned descendants reparent to their nearest living ancestor subreaper.
- [proc children](https://man7.org/linux/man-pages/man5/proc_tid_children.5.html): enumeration can omit living children when other children exit; it is not a completeness proof.
- [PID namespaces](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html): namespace init exit causes remaining namespace processes to be killed. This is test containment, not a broker proof.

Independent review approved the closed source/containment boundary before the explicit Isolated Linux original-process feasibility proof step was added to .github/workflows/ci.yml. The step invokes the whole root host harness through sudo-n with NODE_OPTIONS and NODE_PATH removed. Original job logs were read after terminal failure and verify all10 kernel fixtures. Final-head CI with the separate dependency repair, source lifecycle and any actual VIDEO/runtime integration remain independently required.
