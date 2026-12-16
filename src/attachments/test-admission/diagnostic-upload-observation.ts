import { types } from "node:util";
type Mode = "CREATE_SOURCE" | "COMPLETED_REPLAY";
const progressStages = [
  "INVOCATION_BEGIN", "EXECUTE_BEGIN", "PREFLIGHT_COMMITTED", "QUOTA_COMMITTED",
  "ADMISSION_COMMITTED", "SPOOL_START", "SPOOL_FIRST_CHUNK", "SPOOL_COMPLETE",
  "CLAIM_COMMITTED", "PUT_CALL_BEGIN", "RECEIPT_RECORDED", "PENDING_PUBLISHED",
  "COMBINED_ABORT", "RETIREMENT_COMPLETE", "SETTLED",
] as const;
export type DiagnosticUploadStage = typeof progressStages[number];
interface Options {
  /** Explicit diagnostic composition only; never an upload/context grant. */
  progress?: boolean;
  clock?: () => number;
  identity: Readonly<{
    runId: string;
    sourceSha: string;
    manifestSha256: string;
    deploymentId: string;
  }>;
  identify(context: unknown): unknown;
  snapshot(): unknown;
  inspectClosure(receipt: unknown): "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED";
  emit(frame: Readonly<Record<string, unknown>>): void;
}
const own = (v: unknown, k: string): unknown => {
  if (
    !v ||
    typeof v !== "object" ||
    types.isProxy(v) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(v))
  )
    return undefined;
  const d = Object.getOwnPropertyDescriptor(v, k);
  return d && "value" in d ? d.value : undefined;
};
const num = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 65536;
function read(snapshot: unknown) {
  const sdk = own(snapshot, "sdk"),
    operations = own(snapshot, "operations"),
    transport = own(snapshot, "transport");
  const counts = Object.fromEntries(
    ["total", "put", "head", "get", "delete", "other"].map((k) => [
      k,
      own(sdk, k),
    ]),
  );
  const total = counts.total,
    requests = own(transport, "requestsCreated"),
    sockets = own(transport, "socketsCreated");
  if (
    !Object.values(counts).every(num) ||
    !num(total) ||
    !num(requests) ||
    !num(sockets) ||
    own(sdk, "overflow") !== false ||
    own(sdk, "unknown") !== false ||
    !["OPEN", "CLOSED"].some((s) => s === own(snapshot, "state")) ||
    !["OPEN", "KNOWN_OPERATION_TASKS_SETTLED"].some(
      (s) => s === own(operations, "state"),
    ) ||
    !["OPEN", "CLOSED"].some((s) => s === own(transport, "state")) ||
    own(operations, "pendingTasks") !== 0 ||
    own(operations, "pendingBodies") !== 0 ||
    own(transport, "pendingOriginalTasks") !== 0 ||
    own(transport, "liveRequests") !== 0 ||
    (counts.put as number) +
      (counts.head as number) +
      (counts.get as number) +
      (counts.delete as number) +
      (counts.other as number) !==
      total
  )
    return null;
  return Object.freeze({
    state: own(snapshot, "state"),
    sdk: Object.freeze(counts) as Readonly<Record<string, number>>,
    requests,
    sockets,
  });
}
/** Non-authorizing, bounded evidence from one configured original provider owner. */
export function createDiagnosticUploadObservation(options: Options) {
  const id = options.identity,
    uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const identityValid =
    uuid.test(id.runId) &&
    /^[a-f0-9]{40}$/.test(id.sourceSha) &&
    /^[a-f0-9]{64}$/.test(id.manifestSha256) &&
    /^((dep-[a-z0-9-]{1,80})|(vps-[a-f0-9]{32}))$/.test(id.deploymentId);
  const identity = identityValid
    ? Object.freeze({
        runId: id.runId,
        sourceSha: id.sourceSha,
        manifestSha256: id.manifestSha256,
        deploymentId: id.deploymentId,
      })
    : Object.freeze({});
  const used = new WeakSet<object>(),
    active = new Set<{ concurrent: boolean }>();
  let sequence = 0,
    progressCount = 0,
    closed = false,
    debt = !identityValid;
  const snapshot = () => {
    try {
      return read(options.snapshot());
    } catch {
      debt = true;
      return null;
    }
  };
  const emit = (value: Record<string, unknown>) => {
    try {
      options.emit(Object.freeze({ ...identity, ...value }));
    } catch {
      debt = true;
    }
  };
  const progressByContext = new WeakMap<object, (stage: DiagnosticUploadStage) => void>();
  return Object.freeze({
    progress(context: unknown, stage: DiagnosticUploadStage): void {
      // Telemetry is deliberately incapable of authorizing work or changing outcomes.
      try {
        if (context && typeof context === "object" && !types.isProxy(context))
          progressByContext.get(context)?.(stage);
      } catch { /* Observability failures never escape into the upload. */ }
    },
    async run<T>(
      context: unknown,
      attachmentId: string,
      work: () => Promise<T>,
    ): Promise<T> {
      if (sequence >= 140 || closed) {
        debt = true;
        return work();
      }
      const invocation = ++sequence,
        entry = { concurrent: active.size > 0 };
      for (const other of active) other.concurrent = true;
      active.add(entry);
      let mode: Mode | undefined,
        policyKey: unknown,
        policyAttemptKey: unknown,
        describedAttachment: unknown;
      try {
        if (
          context &&
          typeof context === "object" &&
          !types.isProxy(context) &&
          !used.has(context)
        ) {
          used.add(context);
          const description = options.identify(context);
          mode = own(description, "mode") as Mode;
          policyKey = own(description, "policyKey");
          policyAttemptKey = own(description, "policyAttemptKey");
          describedAttachment = own(description, "attachmentId");
        }
      } catch {
        debt = true;
      }
      const key = (v: unknown): v is string =>
        typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v);
      if (
        (mode !== "CREATE_SOURCE" && mode !== "COMPLETED_REPLAY") ||
        describedAttachment !== attachmentId ||
        !key(policyKey) ||
        !key(policyAttemptKey)
      ) {
        mode = undefined;
        policyKey = null;
        policyAttemptKey = null;
      }
      const attachment =
          typeof attachmentId === "string" && uuid.test(attachmentId)
            ? attachmentId
            : null,
        before = snapshot();
      let outcome = "FAILED",
        resultState: unknown;
      let progress: ((stage: DiagnosticUploadStage) => void) | undefined;
      if (options.progress && identityValid && attachment && mode && context && typeof context === "object" && !types.isProxy(context)) {
        const seen = new Set<DiagnosticUploadStage>();
        let start: number | undefined, previous = 0, stageSequence = 0, disabled = false;
        progress = stage => {
          try {
            if (disabled || closed || progressCount >= 140 || !progressStages.includes(stage) || seen.has(stage)) return;
            const now = options.clock ? options.clock() : performance.now();
            if (!Number.isFinite(now)) { disabled = true; return; }
            start ??= now;
            const elapsed = now - start, elapsedMs = Math.floor(elapsed);
            if (!Number.isSafeInteger(elapsedMs) || elapsed < previous || elapsed > 600000) { disabled = true; return; }
            previous = elapsed; seen.add(stage); progressCount++;
            emit({ kind: "DIAGNOSTIC_UPLOAD_PROGRESS", invocation, attachmentId: attachment,
              policyKey, policyAttemptKey, mode, stage, stageSequence: ++stageSequence, elapsedMs,
              scope: "DIAGNOSTIC_ONLY_NOT_AUTHORIZATION_OR_CLOSURE" });
          } catch { disabled = true; }
        };
        progressByContext.set(context, progress);
        progress("INVOCATION_BEGIN");
      }
      try {
        const result = await work();
        outcome = "RETURNED";
        resultState = own(result, "state");
        return result;
      } finally {
        progress?.("SETTLED");
        if (progress && context && typeof context === "object" && !types.isProxy(context))
          progressByContext.delete(context);
        const after = snapshot();
        active.delete(entry);
        const monotonic =
          before &&
          after &&
          Object.keys(before.sdk).every((k) => after.sdk[k] >= before.sdk[k]) &&
          after.requests >= before.requests &&
          after.sockets >= before.sockets;
        const sdkDelta = monotonic
            ? after!.sdk.total - before!.sdk.total
            : null,
          requestDelta = monotonic ? after!.requests - before!.requests : null,
          socketDelta = monotonic ? after!.sockets - before!.sockets : null;
        const candidate =
          !debt &&
          !!attachment &&
          mode === "COMPLETED_REPLAY" &&
          outcome === "RETURNED" &&
          resultState === "PENDING" &&
          !entry.concurrent &&
          !!monotonic &&
          before?.state === "OPEN" &&
          after?.state === "OPEN" &&
          sdkDelta === 0 &&
          requestDelta === 0 &&
          socketDelta === 0;
        emit({
          kind: "DIAGNOSTIC_UPLOAD_PROVIDER_INTERVAL",
          invocation,
          attachmentId: attachment,
          policyKey,
          policyAttemptKey,
          mode: mode ?? "UNRECOGNIZED",
          outcome,
          resultState:
            resultState === "PENDING" || resultState === "READY"
              ? resultState
              : null,
          concurrent: entry.concurrent,
          before,
          after,
          sdkDelta,
          requestDelta,
          socketDelta,
          candidateNoAdditionalProviderCalls: candidate,
          proof: candidate
            ? "REQUIRES_ORIGINAL_PROVIDER_CLOSURE"
            : "NOT_PROVEN",
        });
      }
    },
    confirmClosure(receipt: unknown) {
      if (closed) return;
      closed = true;
      let inspected = false;
      try {
        inspected =
          options.inspectClosure(receipt) ===
          "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED";
      } catch {
        debt = true;
      }
      const final = snapshot();
      emit({
        kind: "DIAGNOSTIC_UPLOAD_PROVIDER_CLOSURE",
        invocations: sequence,
        activeIntervals: active.size,
        final,
        proof:
          inspected && !debt && active.size === 0 && final?.state === "CLOSED"
            ? "ORIGINAL_SDK_AND_TRANSPORT_CLOSURE_INSPECTED"
            : "NOT_PROVEN",
      });
    },
  });
}
