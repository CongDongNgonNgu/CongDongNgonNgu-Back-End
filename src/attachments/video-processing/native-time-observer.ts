import { createOwnedPreflightScratch } from "./owned-preflight-scratch";
import { createParentObservedProfile, type ParentObservedProfile } from "./diagnostic-parent-profile";
import { verifyJobArchives } from "./job-archival-verification";
import { strictNativeRootCpuObservation, type NativeRootCpuObservation, strictNativeResourceObservation, strictNativeScratchObservation, type NativeScratchObservation, type NativeResourceObservation } from "./video-resource-observation";
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { MINIMAL_NATIVE, assertMinimalNativeHost, assertMinimalNativeManifest, assertMinimalNativeVersion } from "./native-identity";
import { MINIMAL_NATIVE_DISTRIBUTION } from "./native-distribution";
import { open as openOriginalFile, type FileHandle } from "node:fs/promises";
import { NATIVE_TIME, assertNativeTimeHost, verifyNativeTimeFiles } from "./native-time";

declare const invocationBrand: unique symbol;
declare const closureBrand: unique symbol;
export interface NativeTimeInvocation { readonly [invocationBrand]: true }
export interface NativeTimeClosure { readonly [closureBrand]: true }
export type NativeTimeClosureKind = "NO_BROKER_DISPATCH" | "NO_COMMAND_FORK" | "COMMAND_CLOSED";
export type NativeTimeState = "ISSUED" | "BROKER_GATE" | "BROKER_STARTED" | "COMMAND_GATE" | "COMMAND_STARTED" | "UNKNOWN" | "CLOSED";
export interface NativeTimeObserverConfiguration {
  readonly processorsDirectory: string;
  readonly brokerDirectory: string;
  /** Trusted reviewed startup artifact pin, never a request/worker declaration. */
  readonly brokerSha256: string;
}
export interface NativeTimePreparation {
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly admitBroker: () => Promise<number>;
  readonly admitCommand: () => Promise<number>;
}
export interface NativeTimeObserver {
  prepare(options: NativeTimePreparation): NativeTimeInvocation;
  run(invocation: NativeTimeInvocation): Promise<Readonly<{ version: string }>>;
  retire(invocation: NativeTimeInvocation): void;
  observeOriginal(invocation: NativeTimeInvocation): Promise<NativeTimeClosure>;
  inspectClosure(invocation: NativeTimeInvocation, closure: NativeTimeClosure): NativeTimeClosureKind;
  scratchObservation(invocation: NativeTimeInvocation, closure: NativeTimeClosure): Readonly<NativeScratchObservation>;
  resourceObservation(invocation: NativeTimeInvocation, closure: NativeTimeClosure): Readonly<NativeResourceObservation>;
  hasUnsettled(invocation: NativeTimeInvocation): boolean;
  state(invocation: NativeTimeInvocation): NativeTimeState;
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
  state: NativeTimeState;
  began: number;
  signal: AbortSignal;
  deadline: number;
  admittedDeadline: number;
  admitBroker: () => Promise<number>;
  admitCommand: () => Promise<number>;
  closure: ReturnType<typeof deferred<NativeTimeClosure>>;
  result: ReturnType<typeof deferred<Readonly<{ version: string }>>>;
  timer: ReturnType<typeof setTimeout>;
  abort: () => void;
  used: boolean;
  sealed: boolean;
  rejected: boolean;
  gatePending: boolean;
  preflightPending: boolean;
  sourceFiles: Set<FileHandle>;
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
  stdout: Buffer;
  stderr: Buffer;
}
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const environment = Object.freeze({ LANG: "C", LC_ALL: "C" });

/** Trusted internal source port. No constructor I/O or ordinary-runtime activation. */
export function createNativeTimeObserver(configuration: NativeTimeObserverConfiguration): NativeTimeObserver { return createFixedVersionObserver(configuration, "time"); }
export function createFfmpegVersionObserver(configuration: NativeTimeObserverConfiguration): NativeTimeObserver { return createFixedVersionObserver(configuration, "ffmpeg"); }
export function createFfprobeVersionObserver(configuration: NativeTimeObserverConfiguration): NativeTimeObserver { return createFixedVersionObserver(configuration, "ffprobe"); }
function createFixedVersionObserver(configuration: NativeTimeObserverConfiguration, tool: "time" | "ffmpeg" | "ffprobe"): NativeTimeObserver {
  const nativePin = tool === "time" ? NATIVE_TIME : MINIMAL_NATIVE[tool];
  const kind = tool === "time" ? "TIME_VERSION" : tool === "ffmpeg" ? "FFMPEG_VERSION" : "FFPROBE_VERSION";
  const brokerName = tool === "time" ? "native-time-broker" : "native-" + tool + "-version-broker";
  const validVersion = (text: string): boolean => {
    if (tool === "time") return text.startsWith("time (GNU Time)");
    try { assertMinimalNativeVersion(tool, text); return true; } catch { return false; }
  };
  const config = own(configuration, ["processorsDirectory", "brokerDirectory", "brokerSha256"]);
  if (typeof config.processorsDirectory !== "string" || typeof config.brokerDirectory !== "string" ||
      !isAbsolute(config.processorsDirectory) || !isAbsolute(config.brokerDirectory) ||
      resolve(config.processorsDirectory) !== config.processorsDirectory || resolve(config.brokerDirectory) !== config.brokerDirectory ||
      typeof config.brokerSha256 !== "string" || !/^[a-f0-9]{64}$/.test(config.brokerSha256)) return unavailable();
  const processors = config.processorsDirectory, broker = join(config.brokerDirectory, brokerName), brokerHash = config.brokerSha256;
  const invocations = new WeakMap<object, Facts>();
  const receipts = new WeakMap<object, { facts: Facts; kind: NativeTimeClosureKind }>();
  const facts = (invocation: NativeTimeInvocation) => {
    const f = invocation && typeof invocation === "object" ? invocations.get(invocation) : undefined;
    return f ?? unavailable();
  };
  function reject(f: Facts, code: Failure) {
    if (!f.rejected) {
      f.rejected = true;
      f.profile?.finish("FOREGROUND_FAILURE", f.state === "CLOSED");
      if (process.env.NODE_ENV === "test" && process.env.RENDER_SERVICE_ID === "srv-dahnerh594qs73fp3420" && process.env.RENDER_GIT_BRANCH === "dev") {
        // Closed enums/booleans/timing only; no exception, protocol record or input.
        try { console.info(JSON.stringify({ kind: "DIAGNOSTIC_NATIVE_VERSION_FAILURE", command: kind, code, state: f.state,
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
  function known(f: Facts, closureKind: NativeTimeClosureKind) {
    if (f.state === "CLOSED") return true;
    if (f.state === "UNKNOWN") return false;
    if (f.brokerHandle || f.brokerClosing || f.preflightPending || f.sourceFiles.size || f.gatePending) return false;
    if (!f.preflightReads.close()) return false;
    const receipt = Object.freeze({}) as NativeTimeClosure;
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
      // Timers may fire slightly early; the original absolute limit is authoritative.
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
        f.gatePending || f.preflightPending || f.sourceFiles.size !== 0 || f.brokerHandle || f.brokerClosing || !f.inputClosed || !f.controlClosed || !f.statusEnd || !f.diagnosticEnd || !f.auditEnd || !f.outEnd || !f.errEnd) return;
    if (f.partial || f.diagnosticBytes || (!f.auditValid && f.terminal.kind === "COMMAND_CLOSED")) { uncertain(f); return; }
    const terminal = f.terminal;
    const version = f.stdout.toString("utf8");
    const valid = validVersion(version);
    // Validation/string capture cannot renew the original accepted admission.
    const completedAt = performance.now();
    const resourceExceeded=!!f.resources&&(!Number.isSafeInteger(f.resources.selfPeakBytes+f.resources.rootPeakBytes)||f.resources.selfPeakBytes+f.resources.rootPeakBytes>201326592);
    const canSucceed = terminal.kind === "COMMAND_CLOSED" && terminal.ok && !f.sealed && !f.signal.aborted &&
      completedAt < f.admittedDeadline && f.nativeLimit !== undefined && completedAt < f.nativeLimit && valid && f.stderr.length === 0 && !!f.resources && f.resources.selfPeakBytes>0 && f.resources.rootPeakBytes>0 && Number.isSafeInteger(f.resources.selfPeakBytes+f.resources.rootPeakBytes) && f.resources.selfPeakBytes+f.resources.rootPeakBytes<=201326592;
    if (!known(f, terminal.kind)) return;
    if (canSucceed && !f.rejected) { f.result.resolve(Object.freeze({ version })); f.profile?.finish("COMMAND_SUCCESS_ORIGINAL_CLOSED", true); }
    else reject(f, resourceExceeded?"PROCESSING_MEMORY_LIMIT": f.signal.aborted ? "PROCESSING_CANCELLED" : performance.now() >= f.admittedDeadline ? "PROCESSING_TIMEOUT" : "PROCESSING_INVALID");
  }
  async function commandGate(f: Facts) {
    if (!f.scratch || !f.challenge || !f.auditEnd || f.commandGateStarted || f.terminal || f.state === "UNKNOWN" || f.state === "CLOSED") return;
    if (!f.auditValid) { retire(f, "PROCESSING_INVALID"); return; }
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
      // Reject a widening raw gate before applying the separate execution cap.
      const admitted = checkLimit(value, f);
      const limit = checkLimit(Math.min(admitted, performance.now() + 1000), f);
      f.profile?.phase("PERMIT_EXECUTION_ORIGINAL_CLOSE");
      const c = f.challenge, now = performance.now();
      // One original receipt sample; admission delay consumes the immutable limit.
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
      if(data.nativeBytes!==nativePin.bytes||data.timeBytes!==0||data.sourceBytes!==0||data.outputCapBytes!==0||data.metricCapBytes!==0)return unavailable();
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
    const control = stream(0) as Writable, input = stream(3) as Writable;
    f.control = control;
    for (const [port, field] of [[control, "controlClosed"], [input, "inputClosed"]] as const) {
      port.once("close", () => { f[field] = true; finalize(f); });
      port.on("error", () => { retire(f, "PROCESSING_UNAVAILABLE"); });
    }
    const observe = (index: number, end: "statusEnd" | "diagnosticEnd" | "auditEnd" | "outEnd" | "errEnd", onData: (chunk: Buffer) => void) => {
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
          void commandGate(f);
        }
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
    observe(5, "outEnd", chunk => { if (f.stdout.length + chunk.length > 8192) return unavailable(); f.stdout = Buffer.concat([f.stdout, chunk]); });
    observe(6, "errEnd", chunk => { if (f.stderr.length + chunk.length > 8192) return unavailable(); f.stderr = Buffer.concat([f.stderr, chunk]); });
    child.once("error", () => uncertain(f));
    child.once("close", (code, signal) => {
      f.childClosed = true;
      if (code !== 0 || signal !== null || !f.terminal) uncertain(f);
      else finalize(f);
    });
  }
  function boundedFile(fd: number, bytes: number): Buffer {
    const buffer = Buffer.alloc(bytes + 1);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    if (size !== bytes) return unavailable();
    return buffer.subarray(0, bytes);
  }
  async function ownedSource(f: Facts, file: string, maximum: number, expected?: { bytes: number; sha256: string }, retainBytes = false): Promise<Buffer> {
    live(f);
    const handle = await openOriginalFile(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    f.sourceFiles.add(handle);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size < 1 || info.size > maximum || expected && info.size !== expected.bytes) return unavailable();
      if (retainBytes) {
        const hash = createHash("sha256"), buffer = Buffer.alloc(info.size + 1);
        let size = 0;
        for (;;) {
          live(f);
          const length = Math.min(1048576, buffer.length - size, maximum + 1 - size);
          const { bytesRead } = await handle.read(buffer, size, length, null);
          live(f);
          if (bytesRead < 0 || bytesRead > length) return unavailable();
          if (!bytesRead) break;
          const at = size; size += bytesRead;
          if (size > info.size || size > maximum) return unavailable();
          hash.update(buffer.subarray(at, size));
        }
        if (size !== info.size || expected && (size !== expected.bytes || hash.digest("hex") !== expected.sha256)) return unavailable();
        return buffer.subarray(0, size);
      }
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
      try { await handle.close(); f.sourceFiles.delete(handle); }
      catch { uncertain(f); throw error(); } // Retain the exact uncertain handle and original promise.
    }
  }
  async function execute(f: Facts, invocation: NativeTimeInvocation) {
    f.profile = createParentObservedProfile(kind); f.profile.phase("HOST");
    try {
      live(f);
      const glibc = (process.report.getReport() as { header: { glibcVersionRuntime?: unknown } }).header.glibcVersionRuntime;
      let bytes: Buffer;
      if (tool === "time") {
        assertNativeTimeHost(process.platform, process.arch, glibc);
        f.profile?.phase("TIME_BUNDLE_AND_EXECUTABLE");
        const time = verifyNativeTimeFiles(processors);
        const sourceFd = openSync(time, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try { const info = fstatSync(sourceFd); if (!info.isFile() || info.size !== nativePin.bytes) return unavailable(); bytes = boundedFile(sourceFd, nativePin.bytes); }
        finally { try { closeSync(sourceFd); } catch { uncertain(f); throw error(); } }
      }
      else {
        assertMinimalNativeHost(process.platform, process.arch, glibc);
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
          bytes = await ownedSource(f, join(processors, "bin", tool), nativePin.bytes, nativePin, true);
        } finally { f.preflightPending = false; }
        live(f);

      }
      if (sha(bytes) !== nativePin.sha256) return unavailable();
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
      const child = spawn("/proc/self/fd/7", [], { cwd: processors, env: environment, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "pipe", "pipe", "pipe", "pipe", f.brokerHandle.fd] });
      f.child = child; f.state = "BROKER_STARTED";
      attach(f, child);
      const closing = closeBroker(f);
      live(f);
      (child.stdio[3] as Writable).end(bytes);
      await closing;
      finalize(f);
    } catch (e) {
      f.gatePending = false;
      reject(f, e instanceof Error && e.message === "PROCESSING_TIMEOUT" ? "PROCESSING_TIMEOUT" : f.signal.aborted ? "PROCESSING_CANCELLED" : "PROCESSING_UNAVAILABLE");
      f.sealed = true;
      endControl(f);
      try { await closeBroker(f); } catch { uncertain(f); return; }
      if (!f.spawnIntent && !f.child) known(f, "NO_BROKER_DISPATCH");
      else if (!f.child) uncertain(f);
    }
  }
  const observer: NativeTimeObserver = {
    prepare(options) {
      const raw = own(options, ["signal", "deadline", "admitBroker", "admitCommand"]), now = performance.now();
      if (!(raw.signal instanceof AbortSignal) || raw.signal.aborted || typeof raw.deadline !== "number" || !Number.isFinite(raw.deadline) || raw.deadline <= now ||
          typeof raw.admitBroker !== "function" || typeof raw.admitCommand !== "function") return unavailable();
      const f: Facts = {
        preflightReads: createOwnedPreflightScratch(),
        state: "ISSUED", began: now, signal: raw.signal, deadline: Math.min(raw.deadline, now + 15000),
        admittedDeadline: Math.min(raw.deadline, now + 15000),
        admitBroker: raw.admitBroker as NativeTimePreparation["admitBroker"], admitCommand: raw.admitCommand as NativeTimePreparation["admitCommand"],
        closure: deferred<NativeTimeClosure>(), result: deferred<Readonly<{ version: string }>>(),
        timer: undefined as unknown as ReturnType<typeof setTimeout>, abort: () => {},
        used: false, sealed: false, rejected: false, gatePending: false, preflightPending: false, sourceFiles: new Set(), brokerClosing: false, spawnIntent: false, commandGateStarted: false,
        permitIntent: false, nativeStarted: false, childClosed: false, inputClosed: false, controlClosed: false,
        statusEnd: false, diagnosticEnd: false, auditEnd: false, outEnd: false, errEnd: false,
        partial: "", statusBytes: 0, diagnosticBytes: 0, auditBytes: 0, auditHash: createHash("sha256"), auditValid: false,
        stdout: Buffer.alloc(0), stderr: Buffer.alloc(0),
      };
      f.abort = () => retire(f, "PROCESSING_CANCELLED");
      armDeadline(f);
      f.signal.addEventListener("abort", f.abort, { once: true });
      const invocation = Object.freeze({}) as NativeTimeInvocation;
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
