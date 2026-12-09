# Phase 30 Normalize owned snapshot

Normalize keeps its first detached Buffer, SHA-256 provenance check and real MP4 parse. It forwards those private results into the fixed observer after the existing descriptor, path, pin, size and hash-syntax checks. Reuse requires NORMALIZE plus exact source identity and hash equality; no public configuration field, exported snapshot type, cache or runtime shortcut is introduced.

Malformed MP4 still fails before invalid directories; mismatched provenance still fails before parsing. Both normalize pins are checked before the first copy. Source/output/thumbnail observers and the complete runtime tail retain their existing copies, fresh filesystem checks, full hashes, admission gates, deadlines, resource/scratch observations and caps.

## Evidence

Call-through regression spies are installed after fixture/configuration construction. The original code fails with two source-sized Buffer copies; the changed code performs one copy/hash/real parse. Synthetic child/file lifecycle tests retain real parsing and verify original input stream bytes after caller buffer/config mutation, video/audio broker selection with distinct pins, successful closure and settled resources. Public snapshot declarations/accessors are rejected.

Actual eager `createVideoNativeChecksAdmission` construction was measured through `ts-node` with call-through wrappers around Buffer.from, crypto.createHash and validateMp4Structure, with modules and configuration loaded before counters and without dispatching any command. Fixture: external `phase30-uat-media/uat.mp4`, 2,918,996 bytes, SHA-256 `598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98`.

| Eager construction | Before | After |
| --- | ---: | ---: |
| Source-sized copies | 4 | 3 |
| SHA-256 operations | 4 | 3 |
| Real MP4 parses | 4 | 3 |
| Cumulative copied bytes | 11,675,984 | 8,756,988 |

Savings are 2,918,996 cumulative copied bytes per construction. This is not an RSS/latency measurement and does not prove a remedy for the 15-second deadline. The external fixture was read only and is not included in this change.

Verified: ten focused suites, 155 tests (source/normalized observers, source/gate deadlines, thumbnail lifecycle/capabilities, command/time admission, resource and scratch observation); typecheck and build. Production dependency audit: zero vulnerabilities. No deployment, runtime, database, browser or Phase 30 acceptance gate changed.
