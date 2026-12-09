import { apiParentMemorySnapshot, isExactDiagnosticTest, createParentObservedProfile } from "./diagnostic-parent-profile";
import { createHash } from "node:crypto";
import { createWholeVideoWorkerCustody, type ControlledWorkerStartup, type ControlledWorkerInvocation } from "./controlled-video-worker-custody";
import { createVideoNativeChecksAdmission, type VideoNativeChecksConfiguration, type TimeVersionAdmissionOptions } from "./time-version-admission";
import type { NativeNormalizeResult, NativeThumbnailResult, NativeSourceClosure } from "./native-source-observer";
import type { VideoCommandTicket } from "./video-command-admission";
import { MINIMAL_NATIVE } from "./native-identity";
import { NATIVE_TIME } from "./native-time";

const unavailable = () => new Error("CONTROLLED_VIDEO_JOB_UNAVAILABLE");
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise, resolve, reject }; }
function closed(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) || Reflect.ownKeys(raw).length !== keys.length) throw unavailable();
  const out: Record<string, unknown> = {};
  for (const key of keys) { const d = Object.getOwnPropertyDescriptor(raw, key); if (!d?.enumerable || !("value" in d)) throw unavailable(); out[key] = d.value; }
  return out;
}
export interface WholeVideoJobStartup {
  readonly worker: ControlledWorkerStartup;
  readonly native: Omit<VideoNativeChecksConfiguration, "source" | "sourceSha256">;
}
export interface WholeVideoJobPreparation {
  readonly owner: object; readonly signal: AbortSignal; readonly deadline: number;
  readonly admitWorkerBroker: () => Promise<number>; readonly admitWorker: () => Promise<number>;
  readonly admitNativeBroker: TimeVersionAdmissionOptions["admitBroker"];
  readonly admitNativeCommand: TimeVersionAdmissionOptions["admitCommand"];
}
declare const originalJob: unique symbol;
export interface WholeVideoJobInvocation { readonly [originalJob]: true }
declare const originalClosure: unique symbol;
export interface WholeVideoJobClosure { readonly [originalClosure]: true }
export interface WholeVideoJobResult {
  readonly normalized: Buffer; readonly thumbnail: Buffer; readonly sourceSha256: string;
  readonly normalizedSha256: string; readonly thumbnailSha256: string;
  readonly width: number; readonly height: number; readonly durationSeconds: number;
  readonly thumbnailWidth: number; readonly thumbnailHeight: number;
  /** Observed processing policy only; actual TEST headroom/deployment acceptance remains separate. */
  readonly resourceAcceptance: "OBSERVED_LIMITS_VERIFIED";
  readonly observedPeakRssBytes: number;
  readonly scratchReservationBytes: number;
}
type NativeAdmission = ReturnType<typeof createVideoNativeChecksAdmission>;
interface Facts {
  input: Buffer; options: WholeVideoJobPreparation; deadline: number; workerDeadline: number;
  abort: AbortController; started: boolean; retired: boolean; worker?: ControlledWorkerInvocation;
  native?: NativeAdmission; originals: { ticket: VideoCommandTicket; original: Promise<NativeSourceClosure> }[];
  result: ReturnType<typeof deferred<Readonly<WholeVideoJobResult>>>;
  closure: ReturnType<typeof deferred<WholeVideoJobClosure>>; receipt?: WholeVideoJobClosure;
  timer: ReturnType<typeof setTimeout>; cancel: () => void;
  task?: Promise<Readonly<WholeVideoJobResult> | undefined>; taskSettled: boolean; closureReady: boolean;
  observedPeak: number; scratchPeak: number;
}
/** Connected processing domain: same original worker, sibling per-command custodians, one finite job. */
export function createWholeVideoJob(startup: WholeVideoJobStartup) {
  const own = closed(startup, ["worker", "native"]), worker = createWholeVideoWorkerCustody(own.worker as ControlledWorkerStartup);
  const native = closed(own.native, ["processorsDirectory", "brokerDirectory", "timeBrokerSha256", "ffmpegVersionBrokerSha256", "ffprobeVersionBrokerSha256", "sourceProbeBrokerSha256", "sourceDecodeBrokerSha256", "normalizeBrokerSha256", "normalizeAudioBrokerSha256", "outputProbeBrokerSha256", "outputDecodeBrokerSha256", "thumbnailBrokerSha256", "thumbnailDecodeBrokerSha256"]) as unknown as WholeVideoJobStartup["native"];
  const invocations = new WeakMap<object, Facts>(), results = new WeakMap<object, Facts>(); let busy: Facts | undefined;
  const facts = (handle: WholeVideoJobInvocation) => invocations.get(handle) ?? (() => { throw unavailable(); })();
  const check = (f: Facts) => { if (f.retired || f.abort.signal.aborted || performance.now() >= Math.min(f.deadline, f.workerDeadline)) throw unavailable(); };
  function complete(f: Facts) {
    if (f.receipt) return;
    if (f.started && (!f.taskSettled || !f.closureReady)) return;
    f.receipt = Object.freeze({}) as WholeVideoJobClosure; clearTimeout(f.timer); f.options.signal.removeEventListener("abort", f.cancel);
    if (busy === f) busy = undefined; f.closure.resolve(f.receipt);
  }
  function retire(f: Facts, error = unavailable()) {
    f.retired = true; f.result.reject(error); f.abort.abort(); f.native?.seal();
    if (f.worker) worker.retire(f.worker);
    if (!f.started) complete(f);
  }
  function observeMemory(f: Facts, finalReceipt?: Parameters<typeof worker.resourceObservation>[1]) {
    if (!f.worker) throw unavailable();
    const w = finalReceipt ? worker.resourceObservation(f.worker, finalReceipt) : worker.resourceSnapshot(f.worker);
    const native = f.native?.resourceSnapshot() ?? { closedCommands: 0, maximumCommandBytes: 0 };
    const total = w.selfPeakBytes + w.rootPeakBytes + native.maximumCommandBytes;
    if (!Number.isSafeInteger(total) || w.selfPeakBytes < 1 || w.rootPeakBytes < 1 || native.closedCommands !== f.originals.length) throw unavailable();
    f.observedPeak = Math.max(f.observedPeak, total);
    if (total > 201326592) throw Error("PROCESSING_MEMORY_LIMIT");
  }
  // A closed finite profile reserves every writable native FD BEFORE any native
  // dispatch. Actual fstat/seal/cap observations are then required by each broker.
  const maximumNativeScratch = Math.max(MINIMAL_NATIVE.ffmpeg.bytes, MINIMAL_NATIVE.ffprobe.bytes) + NATIVE_TIME.bytes + 3 * 3145728;
  function observeScratch(f: Facts, reserveProfile = false) {
    if (!f.worker) throw unavailable();
    const source = worker.scratchSnapshot(f.worker);
    if (source.sourceBytes !== f.input.length || source.uniqueFiles !== 1) throw unavailable();
    const snapshot = f.native?.resourceSnapshot();
    const total = source.sourceBytes + (reserveProfile ? maximumNativeScratch : snapshot?.maximumScratchReservationBytes ?? 0);
    if (!Number.isSafeInteger(total) || total < 1) throw unavailable();
    if (total > 67108864) throw Error("PROCESSING_DISK_LIMIT");
    f.scratchPeak = Math.max(f.scratchPeak, total);
  }
  async function originalJoin(f: Facts): Promise<boolean> {
    for (const entry of f.originals) {
      let receipt: NativeSourceClosure;
      try { receipt = await entry.original; f.native!.inspectClosure(entry.ticket, receipt); } catch { return false; }
      if (f.native!.hasUnsettled(entry.ticket)) return false;
    }
    if (f.worker) {
      worker.releaseCleanup(f.worker);
      try { const receipt = await worker.observeOriginal(f.worker); worker.inspectClosure(f.worker, receipt); } catch { return false; }
      if (worker.hasUnsettled(f.worker)) return false;
    }
    return true;
  }
  async function execute(f: Facts) {
    let candidate: Readonly<WholeVideoJobResult> | undefined;
    const began = performance.now(), startup = createParentObservedProfile("VIDEO_JOB_STARTUP");
    let stage = "WORKER_PREPARATION", sequence: number | null = null;
    try {
      if (isExactDiagnosticTest()) {
        try { console.info(JSON.stringify({ kind: "DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT", stage: "BEFORE_WORKER", remainingOriginalBudgetMs: Math.floor(Math.min(f.deadline, f.workerDeadline) - began), ...apiParentMemorySnapshot() })); } catch { /* Observation cannot authorize dispatch. */ }
      }
      check(f);
      const gate = (callback: () => Promise<number>) => async () => {
        const limit = await callback(); check(f);
        if (typeof limit !== "number" || !Number.isFinite(limit) || limit <= performance.now() || limit > f.workerDeadline) throw unavailable();
        f.workerDeadline = limit; return limit;
      };
      startup.phase("WORKER_PREPARE");
      f.worker = worker.prepare(f.input, { owner: f.options.owner, signal: f.abort.signal, deadline: f.deadline,
        admitBroker: gate(f.options.admitWorkerBroker), admitWorker: gate(f.options.admitWorker) });
      const workerResult = worker.run(f.worker); void workerResult.catch(() => retire(f));
      startup.phase("WAIT_SOURCE_VALIDATED");
      stage = "SOURCE_VALIDATION";
      const source = await worker.sourceValidated(f.worker); check(f);
      startup.phase("SOURCE_RESOURCE_CHECKS");
      stage = "SOURCE_RESOURCES";
      observeMemory(f);
      observeScratch(f, true);
      startup.phase("SOURCE_HASH");
      const sourceHash = sha(f.input);
      if (source.sha256 !== sourceHash || source.bytes !== f.input.length) throw unavailable();
      const channel = Object.freeze({});
      startup.phase("NATIVE_ADMISSION_CONSTRUCTION");
      f.native = createVideoNativeChecksAdmission({ owner: f.options.owner, channel, signal: f.abort.signal, deadline: f.workerDeadline,
        configuration: { ...native, source: f.input, sourceSha256: sourceHash }, admitBroker: f.options.admitNativeBroker, admitCommand: f.options.admitNativeCommand });
      startup.finish("OBSERVATION_COMPLETE", false);
      let normalization: Readonly<NativeNormalizeResult> | undefined, thumbnail: Readonly<NativeThumbnailResult> | undefined;
      for (let index = 0; index < 10; index++) {
        const commandBegan = performance.now();
        sequence = index; stage = "NATIVE_COMMAND";
        check(f);
        observeMemory(f);
        observeScratch(f);
        const offer = f.native.offerNextCommand();
        const original = f.native.observeOriginal(offer.ticket); f.originals.push({ ticket: offer.ticket, original });
        await f.native.request(channel, offer.request); const result = await f.native.result(offer.ticket);
        const receipt = await original;
        if (f.native.inspectClosure(offer.ticket, receipt) !== "COMMAND_CLOSED" || f.native.hasUnsettled(offer.ticket)) throw unavailable();
        check(f);
        observeMemory(f);
        observeScratch(f);
        if (process.env.NODE_ENV === "test" && process.env.RENDER_SERVICE_ID === "srv-dahnerh594qs73fp3420" && process.env.RENDER_GIT_BRANCH === "dev") {
          // Verified original closure and resource bounds only; never overall API headroom.
          try { console.info(JSON.stringify({ kind: "DIAGNOSTIC_VIDEO_COMMAND_CLOSED", sequence,
            elapsedMs: Math.floor(performance.now() - began), commandElapsedMs: Math.floor(performance.now() - commandBegan),
            remainingOriginalBudgetMs: Math.floor(Math.min(f.deadline, f.workerDeadline) - performance.now()), ...apiParentMemorySnapshot(), combinedObservedJobPeakBytes: f.observedPeak, scratchReservationBytes: f.scratchPeak, resourceScope: "WORKER_AND_SERIAL_NATIVE_NOT_API" })); } catch { /* Observation cannot alter original custody. */ }
        }
        if (sequence === 3 && (!("sourceSha256" in result) || result.sourceSha256 !== sourceHash || !result.probe ||
            result.probe.width !== source.metadata.width || result.probe.height !== source.metadata.height || result.probe.frameRate !== source.metadata.frameRate)) throw unavailable();
        if (sequence === 5) {
          normalization = result as NativeNormalizeResult;
          const bytes = Buffer.from(normalization.normalized);
          if (bytes.length !== normalization.normalizedBytes || sha(bytes) !== normalization.normalizedSha256) throw unavailable();
          stage = "NORMALIZED_VALIDATION";
          const record = await worker.validateNormalized(f.worker, bytes); check(f);
          if (record.sha256 !== normalization.normalizedSha256 || JSON.stringify(record.metadata) !== JSON.stringify(normalization.structure)) throw unavailable();
        }
        if (sequence === 8) {
          thumbnail = result as NativeThumbnailResult;
          const bytes = Buffer.from(thumbnail.thumbnail);
          if (bytes.length !== thumbnail.thumbnailBytes || sha(bytes) !== thumbnail.thumbnailSha256) throw unavailable();
          stage = "THUMBNAIL_VALIDATION";
          const observed = await worker.validateThumbnail(f.worker, bytes); check(f);
          if (observed.record.sha256 !== thumbnail.thumbnailSha256 || observed.record.metadata.width !== thumbnail.width || observed.record.metadata.height !== thumbnail.height) throw unavailable();
        }
        if (sequence === 9 && (!thumbnail || !("sourceSha256" in result) || result.sourceSha256 !== thumbnail.thumbnailSha256)) throw unavailable();
      }
      if (!f.native.nativeChecksComplete || !normalization || !thumbnail) throw unavailable();
      stage = "WORKER_FINISH";
      await worker.finish(f.worker);
      // Every native original is already authenticated above. Only now may the
      // worker release the shared job scratch and publish its original receipt.
      worker.releaseCleanup(f.worker); await workerResult; check(f);
      stage = "ORIGINAL_CLOSURE";
      const workerReceipt = await worker.observeOriginal(f.worker);
      worker.inspectClosure(f.worker, workerReceipt); observeMemory(f, workerReceipt);
      observeScratch(f);
      candidate = Object.freeze({ normalized: Buffer.from(normalization.normalized), thumbnail: Buffer.from(thumbnail.thumbnail), sourceSha256: sourceHash,
        normalizedSha256: normalization.normalizedSha256, thumbnailSha256: thumbnail.thumbnailSha256, width: normalization.structure.width,
        height: normalization.structure.height, durationSeconds: normalization.structure.durationSeconds, thumbnailWidth: thumbnail.width, thumbnailHeight: thumbnail.height,
        resourceAcceptance: "OBSERVED_LIMITS_VERIFIED", observedPeakRssBytes: f.observedPeak, scratchReservationBytes: f.scratchPeak });
    } catch (error) {
      startup.finish("FOREGROUND_FAILURE", false);
      // Metadata only on the exact existing TEST deployment; never error/input/config.
      if (process.env.NODE_ENV === "test" && process.env.RENDER_SERVICE_ID === "srv-dahnerh594qs73fp3420" && process.env.RENDER_GIT_BRANCH === "dev") {
        try { console.info(JSON.stringify({ kind: "DIAGNOSTIC_VIDEO_JOB_FAILURE", stage, sequence, elapsedMs: Math.floor(performance.now() - began), remainingOriginalBudgetMs: Math.floor(Math.min(f.deadline, f.workerDeadline) - performance.now()) })); } catch { /* Observation cannot alter retirement. */ }
      }
      retire(f, error instanceof Error && ["PROCESSING_MEMORY_LIMIT", "PROCESSING_DISK_LIMIT"].includes(error.message) ? error : unavailable());
    }
    if (await originalJoin(f)) {
      f.closureReady = true;
    }
    return candidate;
  }
  return Object.freeze({
    prepare(input: Buffer, raw: WholeVideoJobPreparation): WholeVideoJobInvocation {
      const began = performance.now();
      if (busy) throw unavailable();
      const options = closed(raw, ["owner", "signal", "deadline", "admitWorkerBroker", "admitWorker", "admitNativeBroker", "admitNativeCommand"]) as unknown as WholeVideoJobPreparation;
      if (!options.owner || typeof options.owner !== "object" || !(options.signal instanceof AbortSignal) || options.signal.aborted ||
          typeof options.deadline !== "number" || !Number.isFinite(options.deadline) || options.deadline <= began ||
          [options.admitWorkerBroker, options.admitWorker, options.admitNativeBroker, options.admitNativeCommand].some(value => typeof value !== "function") ||
          !Buffer.isBuffer(input) || input.length < 1 || input.length > 3145728) throw unavailable();
      const deadline = Math.min(options.deadline, began + 15000), abort = new AbortController();
      const f: Facts = { input: Buffer.from(input), options, deadline, workerDeadline: deadline, abort, started: false, retired: false, originals: [], result: deferred(), closure: deferred(), timer: undefined as any, cancel: () => {}, taskSettled: false, closureReady: false, observedPeak: 0, scratchPeak: 0 };
      const invocation = Object.freeze({}) as WholeVideoJobInvocation; invocations.set(invocation, f); busy = f;
      f.cancel = () => retire(f); f.timer = setTimeout(f.cancel, Math.max(1, deadline - performance.now())); options.signal.addEventListener("abort", f.cancel, { once: true });
      return invocation;
    },
    run(handle: WholeVideoJobInvocation) {
      const f = facts(handle); if (f.started || f.retired) return Promise.reject(unavailable()); f.started = true;
      const actual = execute(f); f.task = actual;
      void actual.then(candidate => {
        f.taskSettled = true;
        if (f.closureReady) complete(f);
        if (candidate && f.receipt) { try { check(f); results.set(candidate, f); f.result.resolve(candidate); } catch { f.result.reject(unavailable()); } }
      }, () => { f.taskSettled = true; retire(f); });
      return f.result.promise;
    },
    retire(handle: WholeVideoJobInvocation) { retire(facts(handle)); },
    observeOriginal(handle: WholeVideoJobInvocation) { return facts(handle).closure.promise; },
    inspectClosure(handle: WholeVideoJobInvocation, receipt: WholeVideoJobClosure) { const f = facts(handle); if (!f.receipt || receipt !== f.receipt) throw unavailable(); return "OWNED_JOB_CLOSED" as const; },
    inspectResult(handle: WholeVideoJobInvocation, receipt: WholeVideoJobClosure, result: Readonly<WholeVideoJobResult>) {
      const f = facts(handle);
      if (!f.receipt || f.receipt !== receipt || results.get(result) !== f || f.retired || result.resourceAcceptance !== "OBSERVED_LIMITS_VERIFIED" ||
          sha(result.normalized) !== result.normalizedSha256 || sha(result.thumbnail) !== result.thumbnailSha256) throw unavailable();
      return Object.freeze({ sourceSha256: result.sourceSha256, normalizedSha256: result.normalizedSha256, thumbnailSha256: result.thumbnailSha256,
        observedPeakRssBytes: f.observedPeak, scratchReservationBytes: f.scratchPeak });
    },
    hasUnsettled(handle: WholeVideoJobInvocation) { return !facts(handle).receipt; },
  });
}
