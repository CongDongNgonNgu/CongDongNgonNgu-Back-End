# Phase30 bounded initial upload denial

A controlled TEXT upload declaring 65,537 bytes reached the real size preflight,
but its unread request was destroyed before the HTTP 413 could be sent. Native
loopback HTTP reproduced ECONNRESET while the service had already mapped 413.

Only the initial controlled preflight size denial now discards the exact declared
body, up to the existing 4MiB transport ceiling, without a spool or retained body.
Existing 10s idle/30s total ceilings and the already-combined request/custody abort
signal bound this work. Exact natural EOF preserves the socket for the original
413. Invalid length, error, disconnect, cancellation and timeout fail closed and
await the original close. Later admission, replay, provider and retirement paths
keep their existing behavior.

Verification: native HTTP RED reset to GREEN 413; seven focused suites/87 tests
and TypeScript no-emit check passed locally. Coverage includes a valid 65,536-byte
spool/hash, late excess, stalled input, listener cleanup and delayed original close.
A fresh independent review reran the same 87 tests successfully.

The HTTP regression mocks custody and authorized SQL boundaries. Current declared
OVERLIMIT binding/custody remains unsupported; this change grants no raw-boundary
operator capability, remote acceptance, resource acceptance or Phase30 completion.
