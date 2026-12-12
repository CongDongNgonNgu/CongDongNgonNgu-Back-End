# Original waited-root CPU observation

The native `RESOURCES` record now carries integer `rootUserCpuMicros` and
`rootSystemCpuMicros` from the `struct rusage` returned by the existing original
`SYS_waitid(P_PIDFD)` reap. No extra resource syscall, process, command, or native
argument was added. The capture macro applies to native brokers; the worker
custodian retains its existing resource record and behavior.

These counters describe the direct waited root, including descendants it already
reaped. Source/decode commands wait on GNUtime; version commands wait on their
fixed original executable. They are not FFmpeg-exclusive CPU, broker CPU, API
CPU, elapsed wall time, all-descendant CPU after orphan adoption, or CPU-throttling
measurements. Linux v6.12 `wait_task_zombie` calls `getrusage(RUSAGE_BOTH)`, whose
implementation combines the root's threads with accumulated child CPU. See
[wait(2)](https://man7.org/linux/man-pages/man2/wait.2.html),
[kernel exit.c](https://raw.githubusercontent.com/torvalds/linux/v6.12/kernel/exit.c),
and [kernel sys.c](https://raw.githubusercontent.com/torvalds/linux/v6.12/kernel/sys.c).

The strict observer protocol binds the counters to the existing kind, sequence,
nonce, native-start ordering, and original closure. Missing, negative, fractional,
unsafe or overflowing counter records fail closed. The bounded TEST diagnostic
is emitted only after the original observer reaches `COMMAND_CLOSED`; a held
original FileHandle or unknown closure cannot emit a completed CPU observation.
Logger failure cannot change custody or the foreground result.

This instrumentation asks whether the long SOURCE_DECODE execution/collection
phase consumes root CPU or mostly wall time. It does not identify that cause yet,
establish improvement, or satisfy performance/resource acceptance. The ten native
checks, whole 15-second deadline, resource limits, executable validation,
admission and authentication remain unchanged. Source packaging pins must be
updated together with the producer and strict parsers; old producer records are
intentionally incompatible.
