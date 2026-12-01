# Fixed self-command observation experiment

This is an isolated Linux feasibility experiment, not a production broker, selected OS design, VIDEO worker adapter, finalizer grant, provider proof or deployment acceptance. It leaves the PR119 self-tree probe, finite VIDEO protocol and runtime paths unchanged. An explicit reviewed owned-Linux CI step runs this standalone experiment.

## Run and containment

After independent source review, on a real Linux >=5.4 host:

```
sudo -n env -u NODE_OPTIONS -u NODE_PATH /absolute/node --test /absolute/repository/scripts/phase30-native-broker/fixed-command-probe.node-spec.cjs
```

The whole host Node harness must be root. It compiles ONLY the adjacent fixed C source with strict C11 warnings into a fresh owned temporary directory, then directly owns each `unshare --pid --fork --mount-proc --kill-child=SIGKILL` process. Host timeout SIGKILL targets that original namespace holder; no nested sudo or host numeric PID/PGID signalling is used. Namespace PID 1 checks Linux/uid0/PID1, a PID namespace different from the captured host namespace, and the exact owned binary realpath/hash. Child environments contain only fixed PATH and C locale. Its five-second watchdog exits only that namespace. UNKNOWN brokers remain alive until that namespace owner exits. Namespace teardown is containment, never a successful observation result.

Local Windows verification is `node --check` only. Local Linux compilation/kernel results remain **NOT_RUN_LINUX**. Separately, actual CI46594221917 job142459224227 compiled the strict C11 source and passed all14 kernel cases with0skipped in1542.179067ms. That full CI was later superseded/cancelled when the reviewed dependency-audit repair was incorporated; it is not a whole-job green receipt. Exact final-head CI remains required. Unsupported hosts fail explicitly, never skip green. No executable RED/GREEN was fabricated on Windows.

## Closed topology and truth

One command-only C subreaper forks one compiled-in function. There is no executable/argument/path/worker IPC bridge and no exec call. The broker captures its original direct-child pidfd before any reap, reads that command's bounded stdout/stderr independently, adopts descendants and uses pidfd-only signalling/reaping. Final authoritative `ECHILD` with `__WALL` plus original root reap and both actual pipe EOF are all required. `/proc/self/task/<tid>/children` is a discovery hint only; omissions can retain UNKNOWN but never manufacture completeness.

The original command child closes the broker's control fd and replaces private status stdout/stderr with dedicated command pipes before forking its own fixtures. A live grandchild keeping stdout open proves root exit is insufficient. Another grandchild closes both stdio fds but remains alive, proving pipe EOF is insufficient without authoritative subreaper closure. These fixtures wait for private parent EOF before original-pidfd drain. They do not accept a child `DONE` message as closure. Only the trusted original broker channel emits nonce/sequence-bound observations.

Labels distinguish `DENIED_UNDISPATCHED` (this experiment never forked a command), `FIXED_COMMAND_REAPED` (the self-command and descendants are reaped, normal root exit and bounded one-byte outputs validated; the separately reported rootCode/rootSignal/rootResult describe process result, including the exit7 fixture), `STOPPED_FIXTURE_REAPED` (original drain after stop/expiry), and retained `UNKNOWN`. None may be silently wired into the existing protocol's `observeOriginalClose():Promise<void>`: unused/no-dispatch retirement needs a future explicit purpose-bound observation contract. No label attests native processing SUCCESS or reusable forward authority.

The fixed test faults for unknown pipe/fork/pidfd acknowledgement are scripted fault branches around actual operations, not evidence of a real kernel ENOSYS/EPERM. In every UNKNOWN case the original observer remains and the test ends its own namespace. Limits are 32 original records, bounded 256-byte control and 512-byte status frames, 256 bytes each command stdout/stderr, a one-second broker-local pre-permit guard and 750ms drain guard; elapsed time does not prove closure.

## Clock bridge under test

The broker emits `CHALLENGE 0 <64-hex-original-nonce> <Cb_us>` with a freshly sampled `CLOCK_MONOTONIC` integer. A parent keeps one immutable `Dp` measured with its own `performance.now()` before broker startup. At original challenge receipt it captures `P1`. It computes a conservative broker absolute limit no greater than:

```
floor(Cb_us + (Dp - P1) * 1000 - 2000us)
```

Any later local handling delay subtracts additional elapsed parent time; permit transit consumes the broker's absolute deadline rather than creating a fresh TTL. The broker accepts only canonical `PERMIT 0 <same nonce> <positive safe integer>` on its original control channel, clamps against the immutable local guard, and checks its own clock synchronously immediately before fork. No real-time/timeOrigin offset is assumed. Wrong nonce, extra/replayed fields, worker `DONE`, noncanonical integers or unsafe bounds cannot dispatch. Tests delay reply, busy-loop the parent, delay permit transit and send an expired permit; each must deny without a fork.

This mapping is a research inference under explicit same-host/fixed-time-namespace, comparable monotonic-rate and conservative-resolution assumptions. It is not a universal cross-process Node API guarantee and does not select a production clock bridge. A future adapter must independently review clock binding, nonce custody, DB/native freshness, each actual OS spawn and worker/broker admission before any runtime use.

## Primary references

- [pidfd_open](https://man7.org/linux/man-pages/man2/pidfd_open.2.html): original unreaped-child identity requires default SIGCHLD, no SA_NOCLDWAIT and a sole reaper.
- [waitid](https://man7.org/linux/man-pages/man2/waitid.2.html): P_PIDFD requires Linux 5.4; WNOWAIT avoids premature reap; __WALL includes clone children.
- [proc children](https://man7.org/linux/man-pages/man5/proc_tid_children.5.html): live children can be omitted during concurrent exits; never a complete closure proof.
- [clock_gettime](https://man7.org/linux/man-pages/man2/clock_gettime.2.html) and [Node performance.now](https://nodejs.org/api/perf_hooks.html#performancenow): broker absolute monotonic clock and process-relative parent elapsed clock are distinct domains.
- [PID namespaces](https://man7.org/linux/man-pages/man7/pid_namespaces.7.html): namespace init death kills remaining processes, used only for owned test containment.

The nonzero-root self-command exits 7. The proof must report EXITED/code7 and closure independently; FIXED_COMMAND_REAPED is not a process-success label. Parent-EOF may stop before its root forks a grandchild; adoption coverage comes from the explicit HELD barriers in held-stdout and closed-stdio, not that race. All post-challenge statuses must echo the original nonce and sequence0 on the captured broker pipe. Preflight UNKNOWN cannot pass any normal case, and fault cases require their exact scripted reason.
