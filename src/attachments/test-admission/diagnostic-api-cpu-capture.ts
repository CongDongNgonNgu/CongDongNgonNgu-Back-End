/** API-isolate observation only. Never imported by the worker/parent profile graph. */
import { Session } from "node:inspector";
export const API_CPU_LABELS = Object.freeze([
  "FINALIZE",
  "AUTH_IDENTITY",
  "BOOT_FRESHNESS",
  "SQL_OWNER_ADMISSION",
  "NATIVE_ARTIFACT_PROTOCOL",
  "HTTP_TRANSPORT",
  "PG_CLIENT_POOL",
  "PG_PARSER",
  "PG_SASL",
  "NODE_CRYPTO",
  "NODE_TLS",
  "NODE_FS",
  "GC",
  "IDLE",
  "OTHER_JS",
  "UNATTRIBUTED",
] as const);
type DropReason =
  | "PROFILE_SHAPE"
  | "PROFILE_LIMIT"
  | "PROFILE_TIME"
  | "NODE_SHAPE"
  | "EDGE_LIMIT"
  | "GRAPH_INVALID"
  | "SAMPLE_INVALID"
  | "SAMPLE_TIME"
  | "REDUCTION_EXCEPTION";
type Reduced =
  | Readonly<{ state: "DROPPED"; reason: DropReason }>
  | Readonly<{
      state: "COMPLETE";
      labels: typeof API_CPU_LABELS;
      elapsedSamplingMicros: readonly number[];
      sampleCounts: readonly number[];
      timeBucketsMicros: readonly (readonly number[])[];
    }>;
const dropped = (reason: DropReason) =>
  Object.freeze({ state: "DROPPED" as const, reason });
const integer = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0;
// Full suffixes, never arbitrary substring/prefix grouping or dynamic output.
const suffixes: readonly (readonly [string, number])[] = [
  ["/attachments/service/attachment-finalize-service.js", 0],
  ["/attachments/test-admission/controlled-text-finalize.js", 0],
  ["/auth/session/session.service.js", 1],
  ["/auth/crypto/access-token.js", 1],
  ["/auth/guards/access-token.guard.js", 1],
  ["/community/optional-access-token.guard.js", 1],
  ["/identity/postgres-identity.repository.js", 1],
  ["/attachments/test-admission/diagnostic-process-boot.js", 2],
  ["/attachments/test-admission/startup-expectation-reader.js", 2],
  ["/attachments/test-admission/diagnostic-pg-owner.js", 3],
  ["/attachments/test-admission/diagnostic-database-preflight.js", 3],
  ["/attachments/test-admission/guard.js", 3],
  ["/attachments/video-processing/native-diagnostic.js", 4],
  ["/attachments/video-processing/native-distribution.js", 4],
  ["/attachments/video-processing/native-source-observer.js", 4],
  ["/attachments/video-processing/native-memory.js", 4],
  ["/attachments/video-processing/native-identity.js", 4],
  ["/attachments/video-processing/controlled-video-worker-custody.js", 4],
  ["/attachments/video-processing/job-archival-verification.js", 4],
  ["/attachments/video-processing/video-command-admission.js", 4],
  ["/attachments/video-processing/whole-video-worker-protocol.js", 4],
  ["/attachments/video-processing/whole-video-worker-session.js", 4],
  ["/attachments/test-admission/diagnostic-processor-resources.js", 4],
  ["/attachments/test-admission/diagnostic-http-runtime.js", 5],
  ["/attachments/http/attachment.controller.js", 5],
  ["/node_modules/pg/lib/client.js", 6],
  ["/node_modules/pg-pool/index.js", 6],
  ["/node_modules/pg-protocol/dist/parser.js", 7],
  ["/node_modules/pg/lib/crypto/sasl.js", 8],
];
function label(frame: any): number {
  const name = frame?.functionName,
    url = frame?.url;
  if (
    typeof name !== "string" ||
    typeof url !== "string" ||
    name.length > 2048 ||
    url.length > 2048
  )
    return 15;
  for (const [suffix, index] of suffixes)
    if (url.endsWith(suffix)) return index;
  if (
    url === "node:crypto" ||
    url === "node:internal/crypto/hash" ||
    url === "node:internal/crypto/pbkdf2" ||
    url === "node:internal/crypto/scrypt"
  )
    return 9;
  if (url === "node:tls" || url === "node:_tls_wrap") return 10;
  if (
    url === "node:fs" ||
    url === "node:internal/fs/promises" ||
    url === "node:internal/fs/utils"
  )
    return 11;
  if (
    url === "node:_http_common" ||
    url === "node:_http_server" ||
    url === "node:_http_incoming" ||
    url === "node:net"
  )
    return 5;
  if (url === "" && name === "(garbage collector)") return 12;
  if (url === "" && name === "(idle)") return 13;
  return url !== "" ? 14 : 15;
}
/** All raw references stay local. Bounds apply to JS traversal, not V8 allocation. */
export function reduceApiCpuProfile(raw: unknown): Reduced {
  try {
    const p = raw as any;
    if (
      !p ||
      !Array.isArray(p.nodes) ||
      !Array.isArray(p.samples) ||
      !Array.isArray(p.timeDeltas) ||
      p.samples.length !== p.timeDeltas.length
    )
      return dropped("PROFILE_SHAPE");
    if (p.nodes.length > 20000 || p.samples.length > 4096)
      return dropped("PROFILE_LIMIT");
    if (!integer(p.startTime) || !integer(p.endTime) || p.endTime < p.startTime)
      return dropped("PROFILE_TIME");
    type Node = {
      label: number;
      parent?: number;
      children: number[];
      visiting?: boolean;
      category?: number;
    };
    const nodes = new Map<number, Node>();
    let edges = 0;
    for (const n of p.nodes) {
      if (
        !n ||
        !integer(n.id) ||
        nodes.has(n.id) ||
        !n.callFrame ||
        typeof n.callFrame.functionName !== "string" ||
        typeof n.callFrame.url !== "string" ||
        n.callFrame.functionName.length > 2048 ||
        n.callFrame.url.length > 2048 ||
        (n.children !== undefined && !Array.isArray(n.children))
      )
        return dropped("NODE_SHAPE");
      const children = n.children ?? [];
      edges += children.length;
      if (edges > 40000) return dropped("EDGE_LIMIT");
      nodes.set(n.id, { label: label(n.callFrame), children });
    }
    for (const [id, n] of nodes)
      for (const child of n.children) {
        const c = nodes.get(child);
        if (!c || c.parent !== undefined || child === id)
          return dropped("GRAPH_INVALID");
        c.parent = id;
      }
    // Validate ancestry before resolving labels, including known/unsampled
    // nodes. Each node enters one path and resolves once; depth is bounded by
    // the existing node cap instead of rejecting valid deep framework stacks.
    for (const id of nodes.keys()) {
      const path: Node[] = [];
      let at: number | undefined = id;
      while (at !== undefined) {
        const n: Node = nodes.get(at)!;
        if (n.category !== undefined) break;
        if (n.visiting || path.length >= nodes.size)
          return dropped("GRAPH_INVALID");
        n.visiting = true;
        path.push(n);
        at = n.parent;
      }
      while (path.length) {
        const n = path.pop()!;
        const ancestor =
          n.parent === undefined ? 15 : nodes.get(n.parent)!.category!;
        n.category =
          n.label < 14
            ? n.label
            : ancestor < 14
              ? ancestor
              : n.label === 14
                ? 14
                : ancestor;
        n.visiting = false;
      }
    }
    const counters = Array<number>(16).fill(0),
      counts = Array<number>(16).fill(0);
    const buckets = Array.from({ length: 16 }, () => Array<number>(32).fill(0));
    let elapsed = 0;
    const duration = p.endTime - p.startTime;
    for (let i = 0; i < p.samples.length; i++) {
      const delta = p.timeDeltas[i];
      const node = nodes.get(p.samples[i]);
      if (!node) return dropped("SAMPLE_INVALID");
      if (!integer(delta)) return dropped("SAMPLE_TIME");
      elapsed += delta;
      if (!integer(elapsed) || elapsed > duration)
        return dropped("SAMPLE_TIME");
      const category = node.category!;
      counters[category] += delta;
      counts[category]++;
      buckets[category][
        Math.min(31, duration ? Math.floor((elapsed / duration) * 32) : 0)
      ] += delta;
    }
    return Object.freeze({
      state: "COMPLETE",
      labels: API_CPU_LABELS,
      elapsedSamplingMicros: Object.freeze(counters),
      sampleCounts: Object.freeze(counts),
      timeBucketsMicros: Object.freeze(buckets.map((b) => Object.freeze(b))),
    });
  } catch {
    return dropped("REDUCTION_EXCEPTION");
  }
}

interface CaptureOptions {
  signal: AbortSignal;
  deadline: number;
  register(task: Promise<void>): void;
  onDebt(): void;
  emit(value: Readonly<Record<string, unknown>>): void;
}
type Cpu = Readonly<{ user: number; system: number }>;
function cpu(): Cpu | undefined {
  try {
    const value = process.cpuUsage();
    if (integer(value.user) && integer(value.system))
      return { user: value.user, system: value.system };
  } catch {}
}
function cpuDelta(before: Cpu | undefined): Cpu | null {
  const after = cpu();
  return before &&
    after &&
    after.user >= before.user &&
    after.system >= before.system
    ? Object.freeze({
        user: after.user - before.user,
        system: after.system - before.system,
      })
    : null;
}
/** Internal observation helper. Runtime keeps its attempt bit/controller lexically. */
export function createApiCpuCapture(options: CaptureOptions) {
  let session: Session | undefined,
    sealed = false,
    disconnected = false,
    debt = false;
  let begun = false,
    finished = false,
    checkpoint = false,
    continuations = 0,
    completed = false;
  let resolveTask!: () => void, resolveSeal!: () => void;
  const task = new Promise<void>((resolve) => {
    resolveTask = resolve;
  });
  const abandoned = new Promise<void>((resolve) => {
    resolveSeal = resolve;
  });
  const pending = new Set<number>();
  let commandCount = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let result: Reduced | Readonly<{ state: "UNAVAILABLE" }> = Object.freeze({
    state: "UNAVAILABLE",
  });
  let setupMicros = 0,
    tailMicros = 0,
    observerMicros = 0;
  let managerCpu: Cpu | null = null,
    setupCpu: Cpu | null = null,
    tailCpu: Cpu | null = null,
    observerCpu: Cpu | null = null;
  let managerBefore: Cpu | undefined;
  let phaseDeadline = Infinity,
    captureDeadline = Infinity;
  const latch = () => {
    if (!debt) {
      debt = true;
      try {
        options.onDebt();
      } catch {}
    }
  };
  function complete() {
    if (completed || !sealed || !checkpoint || continuations) return;
    completed = true;
    try {
      options.emit(
        Object.freeze({
          kind: "DIAGNOSTIC_API_CPU_CAPTURE",
          scope: "MAIN_ISOLATE_INCLUDING_UNRELATED_WORK",
          samplingIntervalMicros: 10000,
          attribution: "ELAPSED_SAMPLING_NOT_CPU_ACCOUNTING",
          bounds: "JS_REDUCTION_ONLY_NATIVE_ALLOCATION_UNBOUNDED",
          acceptance: "NO_RESOURCE_OR_PERFORMANCE_ACCEPTANCE",
          latency: "SETUP_AND_TAIL_ADD_SERVICE_RETURN_LATENCY",
          result,
          setupMicros,
          tailMicros,
          observerMicros,
          setupProcessCpuMicros: setupCpu,
          tailProcessCpuMicros: tailCpu,
          observerProcessCpuMicros: observerCpu,
          managerProcessCpuMicros: managerCpu,
          nativeDebt: debt,
        }),
      );
    } catch {}
    resolveTask();
  }
  function seal() {
    if (sealed) return;
    sealed = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    options.signal.removeEventListener("abort", seal);
    resolveSeal();
    if (!session) {
      checkpoint = true;
      complete();
      return;
    }
    if (!disconnected) {
      disconnected = true;
      try {
        session.disconnect();
        // Pinned Node24.14.1 queues original pending callbacks in disconnect().
        // Enqueue immediately, before any await/promise continuation.
        process.nextTick(() => {
          if (pending.size) latch();
          checkpoint = true;
          complete();
        });
      } catch {
        latch();
        checkpoint = true;
        complete();
      }
    }
  }
  function clock(): number | undefined {
    try {
      const value = performance.now();
      if (Number.isFinite(value) && value >= 0) return value;
    } catch {}
    seal();
    return undefined;
  }
  function expired() {
    const now = clock();
    if (
      now === undefined ||
      now >= Math.min(options.deadline, phaseDeadline, captureDeadline)
    ) {
      seal();
      return true;
    }
    return sealed;
  }
  function elapsed(start: number | undefined) {
    const now = clock();
    return start !== undefined && now !== undefined
      ? Math.max(0, Math.floor((now - start) * 1000))
      : 0;
  }
  function budget(ms: number) {
    const now = clock();
    if (now === undefined) return;
    const remaining = Math.min(ms, options.deadline - now);
    if (remaining <= 0) {
      seal();
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      seal();
    }, remaining);
    timers.add(timer);
    return () => {
      clearTimeout(timer);
      timers.delete(timer);
    };
  }
  function post(
    method:
      | "Profiler.enable"
      | "Profiler.setSamplingInterval"
      | "Profiler.start"
      | "Profiler.stop",
  ): Promise<unknown> {
    if (sealed || expired() || !session || commandCount >= 4)
      return Promise.resolve(undefined);
    const id = ++commandCount;
    pending.add(id);
    let yes!: (value: unknown) => void;
    const actual = new Promise<unknown>((resolve) => {
      yes = resolve;
    });
    const callback = (error: Error | null, value?: unknown) => {
      // Genuine callback settlement is recorded synchronously at entry, even sealed.
      try {
        if (!pending.delete(id)) {
          latch();
          return;
        }
        if (sealed) {
          yes(undefined);
          return;
        }
        if (error) {
          yes(undefined);
          seal();
          return;
        }
        yes(value);
      } catch {
        latch();
      }
    };
    try {
      session.post(
        method,
        method === "Profiler.setSamplingInterval" ? { interval: 10000 } : {},
        callback,
      );
    } catch {
      // dispatch may throw after Node stored this callback. Never fake its completion.
      latch();
      seal();
    }
    return Promise.race([actual, abandoned.then(() => undefined)]);
  }
  const noop = async () => {};
  async function finish() {
    if (finished || sealed) return;
    finished = true;
    // Called only AFTER direct original manager settlement, outside its job deadline.
    continuations++;
    const before = cpu();
    let started: number | undefined, cancel: (() => void) | undefined;
    try {
      started = clock();
      if (started === undefined) return;
      phaseDeadline = Math.min(options.deadline, started + 2000);
      cancel = budget(2000);
      managerCpu = cpuDelta(managerBefore);
      const stopped = await post("Profiler.stop");
      if (!expired()) {
        const reduceStarted = clock();
        if (reduceStarted === undefined) return;
        const reduceCpu = cpu();
        const reduced = reduceApiCpuProfile((stopped as any)?.profile);
        observerMicros = elapsed(reduceStarted);
        observerCpu = cpuDelta(reduceCpu);
        if (!expired()) result = reduced;
      }
    } catch {
      /* Observation never changes manager settlement. */
    } finally {
      cancel?.();
      tailMicros = elapsed(started);
      tailCpu = cpuDelta(before);
      continuations--;
      seal();
      complete();
    }
  }
  async function begin() {
    if (begun || sealed) return noop;
    begun = true;
    continuations++;
    const before = cpu();
    let started: number | undefined, cancel: (() => void) | undefined;
    try {
      started = clock();
      if (started === undefined) return noop;
      phaseDeadline = Math.min(options.deadline, started + 1000);
      captureDeadline = Math.min(options.deadline, started + 20000);
      cancel = budget(1000);
      if (sealed) return noop;
      session = new Session();
      // A reentrant constructor/connection cannot escape an already sealed owner.
      if (sealed) {
        try {
          session.disconnect();
        } catch {
          latch();
        }
        return noop;
      }
      session.connect();
      if (sealed) return noop;
      await post("Profiler.enable");
      if (expired()) return noop;
      await post("Profiler.setSamplingInterval");
      if (expired()) return noop;
      await post("Profiler.start");
      if (expired()) return noop;
      managerBefore = cpu();
      phaseDeadline = Infinity;
      const now = clock();
      if (now === undefined) return noop;
      budget(Math.max(0, captureDeadline - now));
      return finish;
    } catch {
      latch();
      seal();
      return noop;
    } finally {
      cancel?.();
      setupMicros = elapsed(started);
      setupCpu = cpuDelta(before);
      continuations--;
      complete();
    }
  }
  // Owner registration precedes Session construction/connect/post or abort dispatch.
  options.register(task);
  options.signal.addEventListener("abort", seal, { once: true });
  if (options.signal.aborted) seal();
  return Object.freeze({
    begin,
    seal,
    join: () => task,
    snapshot: () =>
      Object.freeze({ pendingNative: pending.size, continuations, debt }),
  });
}
