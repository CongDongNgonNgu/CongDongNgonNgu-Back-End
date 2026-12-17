# Phase30 RBSP hybrid experiment

The independently reviewed optimization reduces sparse RBSP scanning work while retaining scalar decoding for dense input. Local measurements do not establish that the original whole-VIDEO 15-second boundary passes. No native commands, gates, fresh identity checks, independent copy/hash/parse boundaries, or resource limits changed.

`video/binary.ts:rbsp` uses native zero search and nonoverlapping bulk copies for sparse payloads. Every 16 searches it checks local progress; less than 256 bytes triggers one complete original scalar scan from payload offset 1 into the same zeroed allocation. The scalar path returns immediately, so restarting cannot repeat. Both paths preserve complete-tail checks and exact escape-reset behavior. Valid native writes form a decoded prefix; a successful full scalar scan overwrites that complete prefix. Unused allocation bytes remain zero.

Local density calibration put the singleton-zero crossover between gaps 8 and 16 bytes. A 256-byte window threshold conservatively selects scalar decoding below 16 bytes/search. Recurring windows detect late density after a long sparse prefix. This threshold affects speed, not acceptance grammar.

## Evidence

Node v24.18.0 / Windows, pinned 2,918,996-byte fixture SHA-256 `598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98`. Paired scalar/hybrid benchmarks use six warmups, seven trials and alternating order. The final run had no concurrent tests from this experiment. Windows process CPU measurements have finite timer granularity.

| Median per call | Scalar CPU ms | Hybrid CPU ms | Scalar wall ms | Hybrid wall ms |
| --- | ---: | ---: | ---: | ---: |
| Boundary MP4 parse | 8.600 | 3.150 | 7.522 | 2.858 |
| Three private copies/hashes/parses | 28.200 | 15.700 | 27.792 | 15.327 |
| Dense valid escapes | 11.400 | 11.467 | 11.498 | 11.290 |
| Dense zero pairs | 13.533 | 7.267 | 12.436 | 7.590 |
| Sparse 99% / dense tail | 11.467 | 7.267 | 10.401 | 6.429 |

The 29-case run also covers singleton zero gaps 2..256, dense/sparse ordering at 1/10/50/90/99 percent and multiple changes. Dense-escape CPU differs by 0.6%; its wall median improves. No material worst-case regression was observed in these samples. Linux/container behavior remains unmeasured.

The earlier pure-indexOf candidate remains rejected: dense valid escapes regressed 5.17x CPU. Its source, tests and benchmarks are preserved separately outside Git. Root artifacts are named `phase30-rbsp-bulk-scan-*`, including `hybrid-isolated-benchmark.{json,cjs}`, `density-calibration.json`, and `.rejected-pure-indexof` snapshots. The first hybrid benchmark overlapped finishing tests; use the distinct final isolated record above.

Tests compare acceptance and output against a frozen original implementation over exhaustive short boundary-byte classes, deterministic data, malformed tails, dense escapes and mixed/crossover densities. Private VM counters verify one payload-sized allocation, zeroed unused tails and detached output on sparse and fallback paths. MiB-scale work budgets reject continued native per-escape scanning on dense and late-dense input.

The focused 11-suite run passed 163 tests. After reducing only the new VM allocation samples to 64/128 KiB, the final binary suite passed all 21 tests; separate MiB-scale adversaries remain. Typecheck and build passed. Independent review found no issues and confirmed the reviewed source/specification hash pins; its focused AVC/MP4/binary verification passed 40 tests across three suites. A separate coordinator run passed the same 40 tests; these duplicate counts are not additive. The original 15-second VIDEO boundary still requires its own runtime acceptance evidence.
