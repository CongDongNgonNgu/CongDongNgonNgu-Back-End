import { createOwnedPreflightScratch } from "./owned-preflight-scratch";
import { createParentObservedProfile, type ParentObservedProfile } from "./diagnostic-parent-profile";
import { verifyJobArchives } from "./job-archival-verification";
import { strictNativeRootCpuObservation, type NativeRootCpuObservation, strictNativeResourceObservation, strictNativeScratchObservation, type NativeScratchObservation, type NativeResourceObservation } from "./video-resource-observation";
import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { MINIMAL_NATIVE, assertMinimalNativeHost, assertMinimalNativeManifest } from "./native-identity";
import { MINIMAL_NATIVE_DISTRIBUTION } from "./native-distribution";
import { open as openOriginalFile, type FileHandle } from "node:fs/promises";
import { NATIVE_TIME, NATIVE_TIME_DISTRIBUTION, assertNativeTimeHost, assertNativeTimeManifest } from "./native-time";
import { validateMp4Structure } from "../video/mp4";
import { Mp4Reader } from "../video/binary";
import { validateImageStructure } from "../validation/image";
import { stripImageMetadata } from "../processing/strip-image-metadata";
import { inspectProbe } from "./probe";
import { parseCompletedNativePeak } from "./native-memory";

import type { NativeTimeInvocation, NativeTimeClosure, NativeTimeClosureKind, NativeTimeState } from "./native-time-observer";
// Shared native-command capability family; each factory still verifies its OWN WeakMap.
export type NativeSourceInvocation = NativeTimeInvocation;
export type NativeSourceClosure = NativeTimeClosure;
export type NativeSourceClosureKind = NativeTimeClosureKind;
export type NativeSourceState = NativeTimeState;
export interface NativeSourceObserverConfiguration {
  readonly processorsDirectory: string;
  readonly brokerDirectory: string;
  /** Trusted reviewed startup artifact pin, never a request/worker declaration. */
  readonly brokerSha256: string;
  readonly source: Buffer;
  readonly sourceSha256: string;
}
export interface NativeSourcePreparation {
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly admitBroker: () => Promise<number>;
  readonly admitCommand: () => Promise<number>;
}
declare const normalizedResultBrand: unique symbol;
export interface NativeNormalizeResult extends NativeSourceResult {
  readonly [normalizedResultBrand]: true;
  readonly normalized: Buffer;
  readonly normalizedSha256: string;
  readonly normalizedBytes: number;
  readonly structure: Readonly<ReturnType<typeof validateMp4Structure>>;
}
export interface NativeNormalizeObserver extends Omit<NativeSourceObserver, "run"> { run(invocation: NativeSourceInvocation): Promise<Readonly<NativeNormalizeResult>> }
export interface NativeNormalizeConfiguration extends Omit<NativeSourceObserverConfiguration, "brokerSha256"> {
  readonly normalizeBrokerSha256: string;
  readonly normalizeAudioBrokerSha256: string;
}
export interface NativeOutputConfiguration extends Omit<NativeSourceObserverConfiguration, "source" | "sourceSha256"> { readonly normalization: NativeNormalizeResult }
interface ArtifactRecord { bytes: Buffer; hash: string; deadline: number }
interface ThumbnailRecord extends ArtifactRecord { usedDecode: boolean }
interface NormalizedRecord extends ArtifactRecord { usedThumbnail: boolean; usedProbe: boolean; usedDecode: boolean; outputProbeSucceeded: boolean; outputDecodeSucceeded: boolean }
const normalizedResults = new WeakMap<object, NormalizedRecord>();
const thumbnailResults = new WeakMap<object, ThumbnailRecord>();
declare const thumbnailResultBrand: unique symbol;
export interface NativeThumbnailResult extends NativeSourceResult {
  readonly [thumbnailResultBrand]: true;
  readonly thumbnail: Buffer;
  readonly thumbnailSha256: string;
  readonly thumbnailBytes: number;
  readonly width: number;
  readonly height: number;
}
export interface NativeThumbnailObserver extends Omit<NativeSourceObserver, "run"> { run(invocation: NativeSourceInvocation): Promise<Readonly<NativeThumbnailResult>> }
export interface NativeThumbnailDecodeConfiguration extends Omit<NativeSourceObserverConfiguration, "source" | "sourceSha256"> { readonly thumbnail: NativeThumbnailResult }

export interface NativeSourceResult { readonly peakRssBytes: number; readonly sourceSha256: string; readonly probe: Readonly<ReturnType<typeof inspectProbe>> | null }
export interface NativeSourceObserver {
  prepare(options: NativeSourcePreparation): NativeSourceInvocation;
  run(invocation: NativeSourceInvocation): Promise<Readonly<NativeSourceResult>>;
  retire(invocation: NativeSourceInvocation): void;
  observeOriginal(invocation: NativeSourceInvocation): Promise<NativeSourceClosure>;
  inspectClosure(invocation: NativeSourceInvocation, closure: NativeSourceClosure): NativeSourceClosureKind;
  scratchObservation(invocation: NativeTimeInvocation, closure: NativeTimeClosure): Readonly<NativeScratchObservation>;
  resourceObservation(invocation: NativeTimeInvocation, closure: NativeTimeClosure): Readonly<NativeResourceObservation>;
  hasUnsettled(invocation: NativeSourceInvocation): boolean;
  state(invocation: NativeSourceInvocation): NativeSourceState;
}
type Failure = "PROCESSING_MEMORY_LIMIT" | "PROCESSING_UNAVAILABLE" | "PROCESSING_CANCELLED" | "PROCESSING_TIMEOUT" | "PROCESSING_INVALID";
const error = (code: Failure = "PROCESSING_UNAVAILABLE") => new Error(code);
const unavailable = (): never => { throw error(); };
function own(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== keys.length) return unavailable();
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !d.enumerable || !("value" in d)) return unavailable();
    out[key] = d.value;
  }
  return out;
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  // An unused prepared invocation must not create an unhandled rejection.
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
interface Challenge { nonce: string; clockUs: number; guardUs: number; receivedAt: number }
interface Terminal { kind: "NO_COMMAND_FORK" | "COMMAND_CLOSED"; ok: boolean }
interface Facts {
  preflightReads: ReturnType<typeof createOwnedPreflightScratch>;
  profile?: ParentObservedProfile;
  state: NativeSourceState;
  began: number;
  signal: AbortSignal;
  deadline: number;
  admittedDeadline: number;
  admitBroker: () => Promise<number>;
  admitCommand: () => Promise<number>;
  closure: ReturnType<typeof deferred<NativeSourceClosure>>;
  result: ReturnType<typeof deferred<Readonly<NativeSourceResult>>>;
  timer: ReturnType<typeof setTimeout>;
  abort: () => void;
  used: boolean;
  sealed: boolean;
  rejected: boolean;
  gatePending: boolean;
  preflightPending: boolean;
  sourceFiles: Set<FileHandle>;
  imageClosures: Map<FileHandle, Promise<void>>;
  spawnIntent: boolean;
  brokerHandle?: FileHandle;
  brokerClose?: Promise<void>;
  brokerClosing: boolean;
  child?: ChildProcess;
  control?: Writable;
  challenge?: Challenge;
  commandGateStarted: boolean;
  permitIntent: boolean;
  nativeStarted: boolean;
  nativeLimit?: number;
  terminal?: Terminal;
  resources?:Readonly<NativeResourceObservation>;
  rootCpu?:Readonly<NativeRootCpuObservation>;
  scratch?:Readonly<NativeScratchObservation>;
  childClosed: boolean;
  inputClosed: boolean;
  controlClosed: boolean;
  statusEnd: boolean;
  diagnosticEnd: boolean;
  auditEnd: boolean;
  outEnd: boolean;
  errEnd: boolean;
  partial: string;
  statusBytes: number;
  diagnosticBytes: number;
  auditBytes: number;
  auditHash: ReturnType<typeof createHash>;
  auditValid: boolean;
  timeAuditEnd: boolean; sourceAuditEnd: boolean; metricEnd: boolean;
  timeAuditBytes: number; sourceAuditBytes: number;
  timeAuditHash: ReturnType<typeof createHash>; sourceAuditHash: ReturnType<typeof createHash>;
  timeAuditValid: boolean; sourceAuditValid: boolean; metric: Buffer;
  normalizedEnd: boolean; normalizedClosed: boolean; normalizedBytes: number; normalizedChunks: Buffer[];
  stdout: Buffer;
  stderr: Buffer;
}
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const environment = Object.freeze({ LANG: "C", LC_ALL: "C" });

/** Trusted internal source port. No constructor I/O or ordinary-runtime activation. */
export function createSourceProbeObserver(configuration: NativeSourceObserverConfiguration): NativeSourceObserver { return createFixedSourceObserver(configuration, "SOURCE_PROBE"); }
export function createSourceDecodeObserver(configuration: NativeSourceObserverConfiguration): NativeSourceObserver { return createFixedSourceObserver(configuration, "SOURCE_DECODE"); }
export function createNormalizeObserver(configuration: NativeNormalizeConfiguration): NativeNormalizeObserver {
  const raw = own(configuration, ["processorsDirectory", "brokerDirectory", "normalizeBrokerSha256", "normalizeAudioBrokerSha256", "source", "sourceSha256"]);
  if (!Buffer.isBuffer(raw.source) || raw.source.length < 1 || raw.source.length > 3145728 || typeof raw.sourceSha256 !== "string" ||
      typeof raw.normalizeBrokerSha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.normalizeBrokerSha256) || typeof raw.normalizeAudioBrokerSha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.normalizeAudioBrokerSha256)) return unavailable();
  const source = Buffer.from(raw.source);
  if (sha(source) !== raw.sourceSha256) return unavailable();
  const structure = validateMp4Structure(source, { filename: "source.mp4", mime: "video/mp4" });
  return createFixedSourceObserver({ processorsDirectory: raw.processorsDirectory as string, brokerDirectory: raw.brokerDirectory as string,
    brokerSha256: (structure.audioSamples > 0 ? raw.normalizeAudioBrokerSha256 : raw.normalizeBrokerSha256) as string, source, sourceSha256: raw.sourceSha256 }, "NORMALIZE", undefined, { source, sourceHash: raw.sourceSha256, structure }) as NativeNormalizeObserver;
}
export function createOutputProbeObserver(configuration: NativeOutputConfiguration): NativeSourceObserver { return outputObserver(configuration, "OUTPUT_PROBE"); }
export function createOutputDecodeObserver(configuration: NativeOutputConfiguration): NativeSourceObserver { return outputObserver(configuration, "OUTPUT_DECODE"); }
/** Only the original successful normalized/probed/decoded artifact can reach command8. */
export function createThumbnailObserver(configuration: NativeOutputConfiguration): NativeThumbnailObserver {
  const raw = own(configuration, ["processorsDirectory", "brokerDirectory", "brokerSha256", "normalization"]);
  const record = raw.normalization && typeof raw.normalization === "object" ? normalizedResults.get(raw.normalization) : undefined;
  if (!record || record.usedThumbnail || !record.outputDecodeSucceeded || performance.now() >= record.deadline) return unavailable();
  const observer = createFixedSourceObserver({ processorsDirectory: raw.processorsDirectory as string, brokerDirectory: raw.brokerDirectory as string,
    brokerSha256: raw.brokerSha256 as string, source: record.bytes, sourceSha256: record.hash }, "THUMBNAIL", record) as NativeThumbnailObserver;
  record.usedThumbnail = true;
  return observer;
}
/** Command9 consumes only this owner's exact private POSTSTRIP JPEG snapshot. */
export function createThumbnailDecodeObserver(configuration: NativeThumbnailDecodeConfiguration): NativeSourceObserver {
  const raw = own(configuration, ["processorsDirectory", "brokerDirectory", "brokerSha256", "thumbnail"]);
  const record = raw.thumbnail && typeof raw.thumbnail === "object" ? thumbnailResults.get(raw.thumbnail) : undefined;
  if (!record || record.usedDecode || performance.now() >= record.deadline) return unavailable();
  const observer = createFixedSourceObserver({ processorsDirectory: raw.processorsDirectory as string, brokerDirectory: raw.brokerDirectory as string,
    brokerSha256: raw.brokerSha256 as string, source: record.bytes, sourceSha256: record.hash }, "THUMBNAIL_DECODE", record);
  record.usedDecode = true;
  return observer;
}
function outputObserver(configuration: NativeOutputConfiguration, kind: "OUTPUT_PROBE" | "OUTPUT_DECODE"): NativeSourceObserver {
  const raw = own(configuration, ["processorsDirectory", "brokerDirectory", "brokerSha256", "normalization"]);
  const record = raw.normalization && typeof raw.normalization === "object" ? normalizedResults.get(raw.normalization) : undefined;
  if (!record || performance.now() >= record.deadline || kind === "OUTPUT_PROBE" && record.usedProbe || kind === "OUTPUT_DECODE" && (record.usedDecode || !record.outputProbeSucceeded)) return unavailable();
  const observer = createFixedSourceObserver({ processorsDirectory: raw.processorsDirectory as string, brokerDirectory: raw.brokerDirectory as string, brokerSha256: raw.brokerSha256 as string,
    source: record.bytes, sourceSha256: record.hash }, kind, record);
  if (kind === "OUTPUT_PROBE") record.usedProbe = true; else record.usedDecode = true;
  return observer;
}
function createFixedSourceObserver(configuration: NativeSourceObserverConfiguration, kind: "SOURCE_PROBE" | "SOURCE_DECODE" | "NORMALIZE" | "OUTPUT_PROBE" | "OUTPUT_DECODE" | "THUMBNAIL" | "THUMBNAIL_DECODE", parentArtifact?: NormalizedRecord | ThumbnailRecord, normalizeSnapshot?: { source: Buffer; sourceHash: string; structure: ReturnType<typeof validateMp4Structure> }): NativeSourceObserver {
  const tool = kind === "SOURCE_PROBE" || kind === "OUTPUT_PROBE" ? "ffprobe" : "ffmpeg", nativePin = MINIMAL_NATIVE[tool];
  const normalizing = kind === "NORMALIZE", thumbnailing = kind === "THUMBNAIL", jpegInput = kind === "THUMBNAIL_DECODE";
  const outputBound = thumbnailing ? 262144 : 3145728, writesOutput = normalizing || thumbnailing;
  let artifactInvocation = false;
  const config = own(configuration, ["processorsDirectory", "brokerDirectory", "brokerSha256", "source", "sourceSha256"]);
  if (typeof config.processorsDirectory !== "string" || typeof config.brokerDirectory !== "string" ||
      !isAbsolute(config.processorsDirectory) || !isAbsolute(config.brokerDirectory) ||
      resolve(config.processorsDirectory) !== config.processorsDirectory || resolve(config.brokerDirectory) !== config.brokerDirectory ||
      typeof config.brokerSha256 !== "string" || !/^[a-f0-9]{64}$/.test(config.brokerSha256) ||
      !Buffer.isBuffer(config.source) || config.source.length < 1 || config.source.length > (jpegInput ? 262144 : 3145728) || typeof config.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(config.sourceSha256)) return unavailable();
  // Only Normalize can forward the detached bytes it already hashed and parsed above.
  const snapshot = normalizing && normalizeSnapshot?.source === config.source && normalizeSnapshot.sourceHash === config.sourceSha256 ? normalizeSnapshot : undefined;
  const source = snapshot ? snapshot.source : Buffer.from(config.source), sourceHash = config.sourceSha256;
  if (!snapshot && sha(source) !== sourceHash) return unavailable();
  const structure = snapshot ? snapshot.structure : jpegInput ? null : validateMp4Structure(source, { filename: "source.mp4", mime: "video/mp4" });
  if (jpegInput) { const image = validateImageStructure(source, { filename: "thumbnail.jpg", mime: "image/jpeg" }); if (image.metadataBytes !== 0 || Math.max(image.width, image.height) > 320) return unavailable(); }
  const brokerName = normalizing ? structure!.audioSamples > 0 ? "native-normalize-audio-broker" : "native-normalize-video-broker" : "native-" + kind.toLowerCase().replace("_", "-") + "-broker";
  const processors = config.processorsDirectory, broker = join(config.brokerDirectory, brokerName), brokerHash = config.brokerSha256;
  const invocations = new WeakMap<object, Facts>();
  const receipts = new WeakMap<object, { facts: Facts; kind: NativeSourceClosureKind }>();
  const facts = (invocation: NativeSourceInvocation) => {
    const f = invocation && typeof invocation === "object" ? invocations.get(invocation) : undefined;
    return f ?? unavailable();
  };
  function reject(f: Facts, code: Failure) {
    if (!f.rejected) {
      f.rejected = true;
      f.profile?.finish("FOREGROUND_FAILURE", f.state === "CLOSED");
      if (process.env.NODE_ENV === "test" && process.env.RENDER_SERVICE_ID === "srv-dahnerh594qs73fp3420" && process.env.RENDER_GIT_BRANCH === "dev") {
        try { console.info(JSON.stringify({ kind: "DIAGNOSTIC_NATIVE_SOURCE_FAILURE", command: kind, code, state: f.state,
          elapsedMs: Math.floor(performance.now() - f.began), expired: performance.now() >= f.admittedDeadline,
          brokerSpawnIntent: f.spawnIntent, commandPermitIntent: f.permitIntent, nativeStarted: f.nativeStarted })); } catch { /* Observation cannot alter original retirement. */ }
      }
      f.result.reject(error(code));
    }
  }
  function closeBroker(f: Facts): Promise<void> {
    if (f.brokerClose) return f.brokerClose;
    const handle = f.brokerHandle;
    if (!handle) return Promise.resolve();
    f.brokerClosing = true;
    f.brokerClose = handle.close().then(() => {
      f.brokerHandle = undefined; f.brokerClosing = false;
      finalize(f);
    }, () => { f.brokerClosing = false; uncertain(f); throw error(); });
    return f.brokerClose;
  }
  function known(f: Facts, closureKind: NativeSourceClosureKind) {
    if (f.state === "CLOSED") return true;
    if (f.state === "UNKNOWN") return false;
    if (f.brokerHandle || f.brokerClosing || f.preflightPending || f.sourceFiles.size || f.gatePending) return false;
    if (!f.preflightReads.close()) return false;
    const receipt = Object.freeze({}) as NativeSourceClosure;
    receipts.set(receipt, { facts: f, kind: closureKind });
    f.state = "CLOSED";
    clearTimeout(f.timer);
    f.signal.removeEventListener("abort", f.abort);
    if (closureKind === "COMMAND_CLOSED" && f.rootCpu && process.env.NODE_ENV === "test" && process.env.RENDER_SERVICE_ID === "srv-dahnerh594qs73fp3420" && process.env.RENDER_GIT_BRANCH === "dev") {
      try { console.info(JSON.stringify({ kind: "DIAGNOSTIC_NATIVE_ROOT_CPU", command: kind, ...f.rootCpu, scope: "DIRECT_WAITED_ROOT_INCLUDING_REAPED_DESCENDANTS_NOT_FFMPEG_EXCLUSIVE", originalClosureObserved: true })); } catch { /* Observation cannot alter original closure. */ }
    }
    f.closure.resolve(receipt);
    return true;
  }
  function endControl(f: Facts) {
    if (f.control && !f.control.destroyed && !f.control.writableEnded) {
      try { f.control.end(); } catch { f.state = "UNKNOWN"; f.sealed = true; reject(f, "PROCESSING_UNAVAILABLE"); }
    }
  }
  function uncertain(f: Facts) {
    if (f.state === "CLOSED") return;
    f.state = "UNKNOWN";
    f.sealed = true;
    reject(f, "PROCESSING_UNAVAILABLE");
    // Original streams/child remain attached. No killing the last observer.
    endControl(f);
  }
  function retire(f: Facts, code: Failure) {
    if (f.state === "CLOSED") return;
    f.sealed = true;
    reject(f, code);
    endControl(f);
    if (!f.spawnIntent && !f.child && !f.gatePending && !f.preflightPending && f.sourceFiles.size === 0 && !f.brokerHandle && !f.brokerClosing) known(f, "NO_BROKER_DISPATCH");
  }
  function live(f: Facts) {
    if (f.sealed || f.signal.aborted) throw error("PROCESSING_CANCELLED");
    if (performance.now() >= f.admittedDeadline) throw error("PROCESSING_TIMEOUT");
  }
  function armDeadline(f: Facts): void {
    clearTimeout(f.timer);
    f.timer = setTimeout(() => {
      if (f.state === "CLOSED" || f.sealed) return;
      if (performance.now() < f.admittedDeadline) armDeadline(f);
      else retire(f, "PROCESSING_TIMEOUT");
    }, Math.max(1, Math.ceil(f.admittedDeadline - performance.now())));
  }
  function checkLimit(value: unknown, f: Facts): number {
    live(f);
    if (typeof value !== "number" || !Number.isFinite(value) || value > f.admittedDeadline || performance.now() >= value) return unavailable();
    // Each original admission can only narrow this invocation, including foreground lifetime.
    if (value < f.admittedDeadline) {
      f.admittedDeadline = value;
      armDeadline(f);
    }
    return value;
  }
  function finalize(f: Facts) {
    if (f.state === "UNKNOWN" || f.state === "CLOSED" || !f.childClosed || !f.terminal ||
        f.gatePending || f.preflightPending || f.sourceFiles.size !== 0 || f.brokerHandle || f.brokerClosing || !f.inputClosed || !f.controlClosed || !f.statusEnd || !f.diagnosticEnd || !f.auditEnd || !f.timeAuditEnd || !f.sourceAuditEnd || !f.metricEnd || !f.normalizedEnd || !f.normalizedClosed || !f.outEnd || !f.errEnd) return;
    if (f.partial || f.diagnosticBytes || ((!f.auditValid || !f.timeAuditValid || !f.sourceAuditValid) && f.terminal.kind === "COMMAND_CLOSED")) { uncertain(f); return; }
    const terminal = f.terminal;
    const canSucceed = terminal.kind === "COMMAND_CLOSED" && terminal.ok && !f.sealed && !f.signal.aborted &&
      performance.now() < f.admittedDeadline && f.nativeLimit !== undefined && performance.now() < f.nativeLimit &&
      f.stderr.length === 0 && !!f.resources && f.resources.selfPeakBytes>0 && f.resources.rootPeakBytes>0;
    let resourceExceeded=false;
    let observed: NativeSourceResult | undefined, normalizedRecord: NormalizedRecord | undefined, thumbnailRecord: ThumbnailRecord | undefined;
    if (canSucceed) {
      try {
        const peakRssBytes = parseCompletedNativePeak(f.metric);
        const resourceTotal=f.resources!.selfPeakBytes+f.resources!.rootPeakBytes+peakRssBytes;
        if(!Number.isSafeInteger(resourceTotal)||resourceTotal>201326592){resourceExceeded=true;throw error("PROCESSING_MEMORY_LIMIT");}
        const probe = kind === "SOURCE_PROBE" || kind === "OUTPUT_PROBE" ? inspectProbe(JSON.parse(f.stdout.toString("utf8")), kind === "OUTPUT_PROBE") : null;
        if (probe ? !structure || probe.width !== structure.width || probe.height !== structure.height || probe.frameRate !== structure.frameRate : f.stdout.length !== 0) throw error("PROCESSING_INVALID");
        if (normalizing) {
          const normalized = Buffer.concat(f.normalizedChunks, f.normalizedBytes);
          if (!normalized.length || normalized.length > 3145728) throw error("PROCESSING_INVALID");
          const parsed = validateMp4Structure(normalized, { filename: "normalized.mp4", mime: "video/mp4" });
          if (parsed.seiUnits !== 0 || ["width", "height", "durationSeconds", "frameRate", "videoSamples", "audioSamples", "audioChannels", "audioSampleRate"].some(key => parsed[key as keyof typeof parsed] !== structure![key as keyof NonNullable<typeof structure>])) throw error("PROCESSING_INVALID");
          const boxes = new Mp4Reader(normalized).boxes(0, normalized.length, 0, ["ftyp", "moov", "mdat", "free"]);
          if (boxes.findIndex(box => box.type === "moov") >= boxes.findIndex(box => box.type === "mdat")) throw error("PROCESSING_INVALID");
          observed = Object.freeze({ peakRssBytes, sourceSha256: sourceHash, probe: null, normalized: Buffer.from(normalized), normalizedSha256: sha(normalized), normalizedBytes: normalized.length, structure: Object.freeze(parsed) }) as NativeNormalizeResult;
          normalizedRecord = { bytes: normalized, hash: (observed as NativeNormalizeResult).normalizedSha256, deadline: f.deadline, usedThumbnail: false, usedProbe: false, usedDecode: false, outputProbeSucceeded: false, outputDecodeSucceeded: false };
        } else if (thumbnailing) {
          const raw = Buffer.concat(f.normalizedChunks, f.normalizedBytes);
          if (!raw.length || raw.length > outputBound) throw error("PROCESSING_INVALID");
          validateImageStructure(raw, { filename: "thumbnail.jpg", mime: "image/jpeg" });
          const stripped = stripImageMetadata(raw, "jpeg").bytes;
          const image = validateImageStructure(stripped, { filename: "thumbnail.jpg", mime: "image/jpeg" });
          if (!stripped.length || stripped.length > outputBound || image.metadataBytes !== 0 || Math.max(image.width, image.height) > 320) throw error("PROCESSING_INVALID");
          const hash = sha(stripped);
          observed = Object.freeze({ peakRssBytes, sourceSha256: sourceHash, probe: null, thumbnail: Buffer.from(stripped), thumbnailSha256: hash, thumbnailBytes: stripped.length, width: image.width, height: image.height }) as NativeThumbnailResult;
          thumbnailRecord = { bytes: stripped, hash, deadline: f.deadline, usedDecode: false };
        } else observed = Object.freeze({ peakRssBytes, sourceSha256: sourceHash, probe: probe && Object.freeze(probe) });
      } catch { /* Native failure still permits only genuine original retirement. */ }
    }
    // Synchronous validation/copies and original async output closure must all
    // finish within the original overall AND native-gate command lifetime.
    const completedAt = performance.now();
    const expired = completedAt >= f.admittedDeadline || f.nativeLimit !== undefined && completedAt >= f.nativeLimit;
    if (!known(f, terminal.kind)) return;
    if (observed && !f.rejected && !f.sealed && !f.signal.aborted && !expired) {
      if (normalizing && normalizedRecord) normalizedResults.set(observed, normalizedRecord);
      if (thumbnailing && thumbnailRecord) thumbnailResults.set(observed, thumbnailRecord);
      if (kind === "OUTPUT_PROBE" && parentArtifact && "outputProbeSucceeded" in parentArtifact) parentArtifact.outputProbeSucceeded = true;
      if (kind === "OUTPUT_DECODE" && parentArtifact && "outputDecodeSucceeded" in parentArtifact) parentArtifact.outputDecodeSucceeded = true;
      f.result.resolve(observed);
      f.profile?.finish("COMMAND_SUCCESS_ORIGINAL_CLOSED", true);
    }
    else reject(f, resourceExceeded?"PROCESSING_MEMORY_LIMIT": f.signal.aborted ? "PROCESSING_CANCELLED" : expired ? "PROCESSING_TIMEOUT" : "PROCESSING_INVALID");
  }
  async function commandGate(f: Facts) {
    if (!f.scratch || !f.challenge || !f.auditEnd || !f.timeAuditEnd || !f.sourceAuditEnd || f.commandGateStarted || f.terminal || f.state === "UNKNOWN" || f.state === "CLOSED") return;
    if (!f.auditValid || !f.timeAuditValid || !f.sourceAuditValid) { retire(f, "PROCESSING_INVALID"); return; }
    f.commandGateStarted = true;
    try {
      live(f);
      f.profile?.phase("COMMAND_ADMISSION");
      f.state = "COMMAND_GATE";
      f.gatePending = true;
      const pending = f.admitCommand();
      if (!(pending instanceof Promise)) return unavailable();
      let value: unknown;
      try { value = await pending; } finally { f.gatePending = false; finalize(f); }
      const limit = checkLimit(value, f);
      f.profile?.phase("PERMIT_EXECUTION_ORIGINAL_CLOSE");
      const c = f.challenge, now = performance.now();
      const mapped = Math.min(c.guardUs, Math.floor(c.clockUs + (limit - c.receivedAt) * 1000 - 2000));
      if (!Number.isSafeInteger(mapped) || mapped <= 0 || now >= limit) return unavailable();
      live(f);
      if (performance.now() >= limit || !f.control || f.control.destroyed || f.control.writableEnded) return unavailable();
      f.nativeLimit = limit;
      f.permitIntent = true; // Submission uncertainty precedes the actual original write.
      f.control.write("PERMIT " + kind + " 0 " + c.nonce + " " + mapped + "\n");
      live(f);
      if (performance.now() >= limit) throw error("PROCESSING_TIMEOUT");
    } catch (e) {
      f.gatePending = false;
      retire(f, e instanceof Error && e.message === "PROCESSING_TIMEOUT" ? "PROCESSING_TIMEOUT" : f.signal.aborted ? "PROCESSING_CANCELLED" : "PROCESSING_UNAVAILABLE");
    }
  }
  function status(f: Facts, value: unknown) {
    if (!value || typeof value !== "object") return unavailable();
    const type = Object.getOwnPropertyDescriptor(value, "status")?.value;
    const keys = type === "CHALLENGE" ? ["clockUs", "guardUs", "uid", "gid", "parentPid"] :
      type === "SCRATCH" ? ["nativeBytes","timeBytes","sourceBytes","outputCapBytes","metricCapBytes"] : type === "RESOURCES" ? ["selfPeakBytes","rootPeakBytes","rootUserCpuMicros","rootSystemCpuMicros"] : type === "STARTED" ? [] : type === "NO_COMMAND_FORK" ? ["forked"] :
      type === "COMMAND_CLOSED" ? ["commandOk", "rootCode", "rootSignal", "rootResult", "stdoutEof", "stderrEof", "records"] :
      type === "UNKNOWN" ? ["reason", "forked"] : undefined;
    if (!keys) return unavailable();
    const raw = own(value, ["kind", "sequence", "nonce", "status", ...keys]);
    if (raw.kind !== kind || raw.sequence !== 0 || typeof raw.nonce !== "string" || !/^[a-f0-9]{64}$/.test(raw.nonce) || f.terminal) return unavailable();
    if (type === "CHALLENGE") {
      if (f.challenge || !Number.isSafeInteger(raw.clockUs) || !Number.isSafeInteger(raw.guardUs) ||
          (raw.clockUs as number) <= 0 || (raw.guardUs as number) <= (raw.clockUs as number) ||
          raw.uid !== process.getuid?.() || raw.gid !== process.getgid?.() || raw.parentPid !== process.pid) return unavailable();
      f.challenge = { nonce: raw.nonce, clockUs: raw.clockUs as number, guardUs: raw.guardUs as number, receivedAt: performance.now() };
      void commandGate(f);
      return;
    }
    if (f.challenge && raw.nonce !== f.challenge.nonce) return unavailable();
    if (type === "UNKNOWN") { uncertain(f); return; }
    if (!f.challenge) return unavailable();
    if(type === "SCRATCH") {
      if(f.scratch||f.permitIntent||f.nativeStarted)return unavailable();
      const data=strictNativeScratchObservation({nativeBytes:raw.nativeBytes,timeBytes:raw.timeBytes,sourceBytes:raw.sourceBytes,outputCapBytes:raw.outputCapBytes,metricCapBytes:raw.metricCapBytes});
      const cap=writesOutput?outputBound:0;
      if(data.nativeBytes!==nativePin.bytes||data.timeBytes!==NATIVE_TIME.bytes||data.sourceBytes!==source.length||data.outputCapBytes!==cap||data.metricCapBytes!==(writesOutput?outputBound:4096))return unavailable();
      const sum=data.nativeBytes+data.timeBytes+data.sourceBytes+data.outputCapBytes+data.metricCapBytes;
      if(!Number.isSafeInteger(sum)||sum>67108864)return unavailable();
      f.scratch=data;void commandGate(f);return;
    }
    if (type === "STARTED") {
      if (!f.permitIntent || f.nativeStarted) return unavailable();
      f.nativeStarted = true;
      if (f.state !== "UNKNOWN") f.state = "COMMAND_STARTED";
      if (f.sealed) endControl(f);
      return;
    }
    if(type==="RESOURCES"){if(!f.nativeStarted||f.resources)return unavailable();f.rootCpu=strictNativeRootCpuObservation({rootUserCpuMicros:raw.rootUserCpuMicros,rootSystemCpuMicros:raw.rootSystemCpuMicros});f.resources=strictNativeResourceObservation({selfPeakBytes:raw.selfPeakBytes,rootPeakBytes:raw.rootPeakBytes},true);return;}
    if (type === "NO_COMMAND_FORK") {
      if (f.nativeStarted || raw.forked !== false) return unavailable();
      f.terminal = { kind: "NO_COMMAND_FORK", ok: false };
    } else {
      if (!f.nativeStarted || raw.stdoutEof !== true || raw.stderrEof !== true ||
          typeof raw.commandOk !== "boolean" || !Number.isSafeInteger(raw.records) || (raw.records as number) < 1 || (raw.records as number) > 32) return unavailable();
      const exited = raw.rootResult === "EXITED" && Number.isInteger(raw.rootCode) && (raw.rootCode as number) >= 0 && (raw.rootCode as number) <= 255 && raw.rootSignal === 0;
      const signaled = raw.rootResult === "SIGNALED" && raw.rootCode === -1 && Number.isInteger(raw.rootSignal) && (raw.rootSignal as number) > 0 && (raw.rootSignal as number) <= 64;
      if (!exited && !signaled) return unavailable();
      if (raw.commandOk && (!exited || raw.rootCode !== 0)) return unavailable();
      f.terminal = { kind: "COMMAND_CLOSED", ok: raw.commandOk as boolean };
    }
    finalize(f);
  }
  function attach(f: Facts, child: ChildProcess) {
    const stream = (index: number): Readable | Writable => {
      const value = child.stdio[index];
      if (!(value instanceof Readable) && !(value instanceof Writable)) return unavailable();
      return value;
    };
    const control = stream(0) as Writable, input = stream(10) as Writable;
    f.control = control;
    for (const [port, field] of [[control, "controlClosed"], [input, "inputClosed"]] as const) {
      port.once("close", () => { f[field] = true; finalize(f); });
      port.on("error", () => { retire(f, "PROCESSING_UNAVAILABLE"); });
    }
    const observe = (index: number, end: "statusEnd" | "diagnosticEnd" | "auditEnd" | "timeAuditEnd" | "sourceAuditEnd" | "metricEnd" | "normalizedEnd" | "outEnd" | "errEnd", onData: (chunk: Buffer) => void) => {
      const port = stream(index) as Readable;
      port.on("error", () => uncertain(f));
      port.on("data", (chunk: unknown) => {
        try { if (!Buffer.isBuffer(chunk)) return unavailable(); onData(chunk); }
        catch { uncertain(f); }
      });
      port.once("end", () => {
        f[end] = true;
        if (end === "auditEnd") {
          f.auditValid = f.auditBytes === nativePin.bytes && f.auditHash.digest("hex") === nativePin.sha256;
        } else if (end === "timeAuditEnd") {
          f.timeAuditValid = f.timeAuditBytes === NATIVE_TIME.bytes && f.timeAuditHash.digest("hex") === NATIVE_TIME.sha256;
        } else if (end === "sourceAuditEnd") {
          f.sourceAuditValid = f.sourceAuditBytes === source.length && f.sourceAuditHash.digest("hex") === sourceHash;
        }
        if (end === "auditEnd" || end === "timeAuditEnd" || end === "sourceAuditEnd") void commandGate(f);
        finalize(f);
      });
    };
    observe(1, "statusEnd", chunk => {
      f.statusBytes += chunk.length;
      if (f.statusBytes > 4096 || [...chunk].some(byte => byte > 0x7f)) return unavailable();
      f.partial += chunk.toString("ascii");
      let at: number;
      while ((at = f.partial.indexOf("\n")) >= 0) {
        const line = f.partial.slice(0, at); f.partial = f.partial.slice(at + 1);
        if (line.length > 511) return unavailable();
        status(f, JSON.parse(line));
      }
      if (f.partial.length > 511) return unavailable();
    });
    observe(2, "diagnosticEnd", chunk => { f.diagnosticBytes += chunk.length; if (f.diagnosticBytes > 1024) return unavailable(); });
    observe(4, "auditEnd", chunk => { f.auditBytes += chunk.length; if (f.auditBytes > nativePin.bytes) return unavailable(); f.auditHash.update(chunk); });
    observe(9, "timeAuditEnd", chunk => { f.timeAuditBytes += chunk.length; if (f.timeAuditBytes > NATIVE_TIME.bytes) return unavailable(); f.timeAuditHash.update(chunk); });
    observe(11, "sourceAuditEnd", chunk => { f.sourceAuditBytes += chunk.length; if (f.sourceAuditBytes > source.length) return unavailable(); f.sourceAuditHash.update(chunk); });
    observe(12, "metricEnd", chunk => { if (f.metric.length + chunk.length > 128) return unavailable(); f.metric = Buffer.concat([f.metric, chunk]); });
    if (writesOutput) {
      const output = stream(13) as Readable;
      output.once("close", () => { f.normalizedClosed = true; finalize(f); });
      observe(13, "normalizedEnd", chunk => {
        f.normalizedBytes += chunk.length; if (f.normalizedBytes > outputBound) return unavailable(); f.normalizedChunks.push(chunk);
      });
    }
    observe(5, "outEnd", chunk => { if (f.stdout.length + chunk.length > 131072) return unavailable(); f.stdout = Buffer.concat([f.stdout, chunk]); });
    observe(6, "errEnd", chunk => { if (f.stderr.length + chunk.length > 131072) return unavailable(); f.stderr = Buffer.concat([f.stderr, chunk]); });
    child.once("error", () => uncertain(f));
    child.once("close", (code, signal) => {
      f.childClosed = true;
      if (code !== 0 || signal !== null || !f.terminal) uncertain(f);
      else finalize(f);
    });
  }
  async function ownedSource(f: Facts, file: string, maximum: number, expected?: { bytes: number; sha256: string }, retainBytes = false): Promise<Buffer> {
    live(f);
    const handle = await openOriginalFile(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    f.sourceFiles.add(handle);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size < 1 || info.size > maximum || expected && info.size !== expected.bytes) return unavailable();
      const hash = createHash("sha256"), chunks: Buffer[] = [];
      let size = 0;
      const read = async (buffer: Buffer) => {
        for (;;) {
          live(f);
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, maximum + 1 - size), null);
          if (!bytesRead) break;
          size += bytesRead;
          if (size > maximum) return unavailable();
          hash.update(buffer.subarray(0, bytesRead));
          if (!expected || retainBytes) chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
        }
      };
      const capacity = Math.min(1048576, info.size + 1);
      if (expected && !retainBytes) await f.preflightReads.run(capacity, read);
      else await read(Buffer.alloc(capacity));
      if (size !== info.size || expected && (size !== expected.bytes || hash.digest("hex") !== expected.sha256)) return unavailable();
      return expected && !retainBytes ? Buffer.alloc(0) : Buffer.concat(chunks);
    } finally {
      await closeOriginal(f, handle); // Retain the exact uncertain handle and original promise.
    }
  }
  async function retainedImage(f: Facts, file: string, pin: { bytes: number; sha256: string }): Promise<FileHandle> {
    live(f);
    const handle = await openOriginalFile(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    f.sourceFiles.add(handle);
    const info = await handle.stat();
    if (!info.isFile() || info.size !== pin.bytes) return unavailable();
    const digest = createHash("sha256");
    await f.preflightReads.run(Math.min(1048576, pin.bytes), async buffer => {
      let at = 0;
      while (at < pin.bytes) {
        live(f);
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, pin.bytes - at), at);
        if (!bytesRead) return unavailable(); digest.update(buffer.subarray(0, bytesRead)); at += bytesRead;
      }
      live(f);
      if ((await handle.read(buffer, 0, 1, at)).bytesRead !== 0 || digest.digest("hex") !== pin.sha256) return unavailable();
    });
    return handle;
  }
  function closeOriginal(f: Facts, handle: FileHandle): Promise<void> {
    let original = f.imageClosures.get(handle);
    if (!original) {
      original = handle.close().then(() => { f.sourceFiles.delete(handle); }, () => { uncertain(f); throw error(); });
      f.imageClosures.set(handle, original);
    }
    return original;
  }
  async function closeImages(f: Facts) { for (const handle of f.sourceFiles) await closeOriginal(f, handle); }
  async function execute(f: Facts, invocation: NativeSourceInvocation) {
    f.profile = createParentObservedProfile(kind); f.profile.phase("HOST");
    try {
      live(f);
      const glibc = (process.report.getReport() as { header: { glibcVersionRuntime?: unknown } }).header.glibcVersionRuntime;
      assertMinimalNativeHost(process.platform, process.arch, glibc); assertNativeTimeHost(process.platform, process.arch, glibc);
      let nativeImage!: FileHandle, timeImage!: FileHandle;
      f.preflightPending = true;
      try {
        f.profile?.phase("MANIFEST");
        const manifest = JSON.parse((await ownedSource(f, join(processors, "manifest.json"), 16384)).toString("utf8"));
        assertMinimalNativeManifest(manifest, process.platform, process.arch);
        f.profile?.phase("FF_ARCHIVES");
        const archiveObservation = await verifyJobArchives(invocation,processors,f.signal,f.admittedDeadline,async()=>{
          for (const pin of MINIMAL_NATIVE_DISTRIBUTION) await ownedSource(f, join(processors, pin.file), pin.bytes, pin);
        });
        f.profile?.archive(archiveObservation);
        f.profile?.phase("EXECUTABLES_TIME_BUNDLE_AND_BROKER");
        assertNativeTimeManifest(JSON.parse((await ownedSource(f, join(processors, "time-manifest.json"), 16384)).toString("utf8")));
        for (const pin of NATIVE_TIME_DISTRIBUTION) await ownedSource(f, join(processors, "source", "time", pin.file), pin.bytes, pin);
        nativeImage = await retainedImage(f, join(processors, "bin", tool), nativePin);
        timeImage = await retainedImage(f, join(processors, "bin", "time"), NATIVE_TIME);
      } finally { f.preflightPending = false; }
      f.preflightPending = true;
      try {
        f.brokerHandle = await openOriginalFile(broker, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const info = await f.brokerHandle.stat();
        if (!info.isFile() || info.size < 64 || info.size > 1024 * 1024 || !(info.mode & 0o111) || info.mode & 0o222) return unavailable();
        const code = Buffer.alloc(info.size + 1); let size = 0;
        for (;;) {
          live(f);
          const { bytesRead } = await f.brokerHandle.read(code, size, code.length - size, size);
          if (!bytesRead) break;
          size += bytesRead;
          if (size > info.size) return unavailable();
        }
        if (size !== info.size || sha(code.subarray(0, size)) !== brokerHash || code.subarray(0, 6).toString("hex") !== "7f454c460201" || code.readUInt16LE(16) !== 3 || code.readUInt16LE(18) !== 62) return unavailable();
      } finally { f.preflightPending = false; }
      live(f);
      f.profile?.phase("BROKER_ADMISSION");
      f.state = "BROKER_GATE"; f.gatePending = true;
      const pending = f.admitBroker();
      if (!(pending instanceof Promise)) return unavailable();
      let value: unknown;
      try { value = await pending; } finally { f.gatePending = false; }
      const limit = checkLimit(value, f);
      f.profile?.phase("BROKER_PREPARATION_OBSERVED");
      live(f);
      if (performance.now() >= limit) return unavailable();
      f.spawnIntent = true;
      const descriptors: (number | "pipe")[] = ["pipe", "pipe", "pipe", nativeImage.fd, "pipe", "pipe", "pipe", f.brokerHandle.fd, timeImage.fd, "pipe", "pipe", "pipe", "pipe"];
      if (writesOutput) descriptors.push("pipe");
      const child: ChildProcess = spawn("/proc/self/fd/7", [], { cwd: processors, env: environment, shell: false, windowsHide: true, stdio: descriptors });
      f.child = child; f.state = "BROKER_STARTED";
      attach(f, child);
      const closing = Promise.all([closeBroker(f), closeImages(f)]);
      live(f);
      ((child.stdio as readonly unknown[])[10] as Writable).end(source);
      await closing;
      finalize(f);
    } catch (e) {
      f.gatePending = false;
      reject(f, e instanceof Error && e.message === "PROCESSING_TIMEOUT" ? "PROCESSING_TIMEOUT" : f.signal.aborted ? "PROCESSING_CANCELLED" : "PROCESSING_UNAVAILABLE");
      f.sealed = true;
      endControl(f);
      try { await Promise.all([closeBroker(f), closeImages(f)]); } catch { uncertain(f); return; }
      if (!f.spawnIntent && !f.child) known(f, "NO_BROKER_DISPATCH");
      else if (!f.child) uncertain(f);
    }
  }
  const observer: NativeSourceObserver = {
    prepare(options) {
      const raw = own(options, ["signal", "deadline", "admitBroker", "admitCommand"]), now = performance.now();
      if (!(raw.signal instanceof AbortSignal) || raw.signal.aborted || typeof raw.deadline !== "number" || !Number.isFinite(raw.deadline) || raw.deadline <= now ||
          typeof raw.admitBroker !== "function" || typeof raw.admitCommand !== "function") return unavailable();
      if (parentArtifact && (artifactInvocation || now >= parentArtifact.deadline)) return unavailable();
      artifactInvocation = true;
      const f: Facts = {
        preflightReads: createOwnedPreflightScratch(),
        state: "ISSUED", began: now, signal: raw.signal, deadline: Math.min(raw.deadline, now + 15000, parentArtifact?.deadline ?? Infinity),
        admittedDeadline: Math.min(raw.deadline, now + 15000, parentArtifact?.deadline ?? Infinity),
        admitBroker: raw.admitBroker as NativeSourcePreparation["admitBroker"], admitCommand: raw.admitCommand as NativeSourcePreparation["admitCommand"],
        closure: deferred<NativeSourceClosure>(), result: deferred<Readonly<NativeSourceResult>>(),
        timer: undefined as unknown as ReturnType<typeof setTimeout>, abort: () => {},
        used: false, sealed: false, rejected: false, gatePending: false, preflightPending: false, sourceFiles: new Set(), imageClosures: new Map(), brokerClosing: false, spawnIntent: false, commandGateStarted: false,
        permitIntent: false, nativeStarted: false, childClosed: false, inputClosed: false, controlClosed: false,
        statusEnd: false, diagnosticEnd: false, auditEnd: false, outEnd: false, errEnd: false,
        partial: "", statusBytes: 0, diagnosticBytes: 0, auditBytes: 0, auditHash: createHash("sha256"), auditValid: false,
        timeAuditEnd: false, sourceAuditEnd: false, metricEnd: false, timeAuditBytes: 0, sourceAuditBytes: 0,
        timeAuditHash: createHash("sha256"), sourceAuditHash: createHash("sha256"), timeAuditValid: false, sourceAuditValid: false, metric: Buffer.alloc(0),
        normalizedEnd: !writesOutput, normalizedClosed: !writesOutput, normalizedBytes: 0, normalizedChunks: [],
        stdout: Buffer.alloc(0), stderr: Buffer.alloc(0),
      };
      f.abort = () => retire(f, "PROCESSING_CANCELLED");
      armDeadline(f);
      f.signal.addEventListener("abort", f.abort, { once: true });
      const invocation = Object.freeze({}) as NativeSourceInvocation;
      invocations.set(invocation, f);
      return invocation;
    },
    run(invocation) {
      const f = facts(invocation);
      if (f.used || f.state !== "ISSUED" || f.sealed) return Promise.reject(error());
      f.used = true;
      void execute(f,invocation).catch(() => uncertain(f));
      return f.result.promise;
    },
    retire(invocation) { retire(facts(invocation), "PROCESSING_CANCELLED"); },
    observeOriginal(invocation) { return facts(invocation).closure.promise; },
    inspectClosure(invocation, closure) {
      const f = facts(invocation), receipt = closure && typeof closure === "object" ? receipts.get(closure) : undefined;
      if (!receipt || receipt.facts !== f) return unavailable();
      return receipt.kind;
    },
    scratchObservation(invocation, closure) {
      const f=facts(invocation),receipt=closure&&typeof closure==="object"?receipts.get(closure):undefined;
      if(!receipt||receipt.facts!==f||receipt.kind!=="COMMAND_CLOSED"||!f.scratch)return unavailable();
      return strictNativeScratchObservation(f.scratch);
    },
    resourceObservation(invocation, closure) {
      const f=facts(invocation),receipt=closure&&typeof closure==="object"?receipts.get(closure):undefined;
      if(!receipt||receipt.facts!==f||receipt.kind!=="COMMAND_CLOSED"||!f.resources)return unavailable();
      return strictNativeResourceObservation(f.resources);
    },
    hasUnsettled(invocation) { return facts(invocation).state !== "CLOSED"; },
    state(invocation) { return facts(invocation).state; },
  };
  return Object.freeze(observer);
}
