# Bounded API CPU profile reduction

Run32 on source182 returned finalize500 for the original 720p/15s/AAC fixture.
Its optional CPU frame was DROPPED with no reason. The raw profile was discarded,
so the actual Render rejection predicate is unknown. This revision does not
establish that cause or claim that the video/performance acceptance now passes.

Local real-inspector evidence exposed a separate reproducible reducer defect:
valid 40-call recursion and an eight-map RxJS pipeline exceeded ancestry32
while satisfying the other profile checks. Rejecting the whole profile made
ordinary deep framework stacks unobservable. A shallow profile remained valid.
These local Node24.18.0 observations are distinct from Render Node24.14.1.

The reducer now walks parent paths iteratively, then resolves categories in
reverse. Every node transitions unseen -> visiting -> resolved once. Encountering
visiting detects a cycle, including disconnected/unsampled recognized-label
cycles. Node order and ID zero have no special meaning. A cached category means
the node's entire ancestry was validated, even if its own label is recognized.
Sample attribution directly uses that category without another ancestry walk.

The nearest recognized label0-13 wins, including the node's own label. Without
one, OTHER_JS14 wins if present anywhere on the ancestry; otherwise the category
is UNATTRIBUTED15. This preserves the original attribution precedence.

Input caps remain20000nodes/40000edges/4096samples/2048-character frame strings;
output remains16labels with32time buckets each. Total graph/sample work is
O(nodes+edges+samples), with at most20000nodes in a path and no recursive JS walk.
This replaces the independent depth32 rejection with total-node/work bounds.
Malformed shapes, duplicate/missing edges, multiple parents, cycles, invalid
sample references and invalid timestamps/deltas still drop the whole result.

DROPPED carries only a finite reason: PROFILE_SHAPE, PROFILE_LIMIT, PROFILE_TIME,
NODE_SHAPE, EDGE_LIMIT, GRAPH_INVALID, SAMPLE_INVALID, SAMPLE_TIME or
REDUCTION_EXCEPTION. Raw names/URLs/profile data/errors never enter that field.
A reason identifies the first rejected predicate, not the video failure cause.
The result remains observation only; elapsed sampling weights are not CPU time.

This changes only reduction and its tests. Profiler ownership/cancellation/native
settlement, original manager calls, admission, SQL/auth, worker graph and original
video resource/deadline policy retain their existing implementations. V8 native
allocation precedes reduction; JS caps are not a native-memory or wall-time
settlement guarantee. No extra profiler command or runtime prerequisite is added.

Verification before the implementation: the focused semantic RED run had20
failures/20passes, including valid depths33/84/20000 and missing finite reasons.
A separate real-inspector smoke failed reduction only after proving the same raw
profile actually had sampled ancestry beyond32. The final smoke keeps normal and
abort coexistence checks, and uses a bounded200ms deep workload in a15s child.

Final local validation after the node-type annotation:72 tests across the three
affected suites passed, the builtins-only real-inspector smoke passed all three
scenarios, and typecheck/build/diff checks passed. The source182 Node24.14.1 CI
result does not verify this revision; its updated pinned smoke must pass in CI
before deployment. No new Render UAT result is claimed.
