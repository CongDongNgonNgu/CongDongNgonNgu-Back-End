# Native command observer privilege boundary

IMPLEMENTATION_IN_PROGRESS / OWNED_LINUX_PROTOTYPE_ONLY. Stack on PR122; no runtime/VIDEO/Production acceptance. The independent root/unshare/PID1 harness retains all containment checks. The actual broker needs no root or PID1 parent: it observes only its own original children through pidfds and subreaper waits. Reject setuid/setgid identity mismatch; no capability, account, sysctl or host-policy mutation.

New actual fixture uses a Node supervisor below namespace PID1 and launches the same fixed broker under UID/GID65534. Original challenge echoes kernel uid/gid/parentPid, and parent binds those facts to its captured original child and requested credentials before any permit. It preserves the pinned sealed binary, original deadline/control gates and actual root/stdio/ECHILD proofs.

Actual RED run46602485610/job142486928765 on1e9449b8ee98751eb330d155262612942a2ca7c3:16/17 passed,1failed non-root fixture,0skipped,5745.407071ms. Source had an explicit root/PID1-parent-only entry restriction. New source removes that prototype-only restriction while preserving identity consistency and strengthening real process-identity assertions. Linux GREEN and full required CI remain pending. Windows syntax/static tests are separate evidence. Full Phase30-002 and003-006 remain incomplete; STOP before31.
