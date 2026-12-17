import { createOwnedPreflightScratch } from "./owned-preflight-scratch";
import { createParentObservedProfile, isExactDiagnosticTest, type ParentObservedProfile } from "./diagnostic-parent-profile";
import { createHash } from "node:crypto";
import { open, mkdtemp, rm, realpath, lstat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join, dirname, basename } from "node:path";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { WholeVideoWorkerSession } from "./whole-video-worker-session";
import { wholeVideoGraph } from "./whole-video-worker-protocol";
import { strictNativeResourceObservation, type NativeResourceObservation } from "./video-resource-observation";
import { validateMp4Structure } from "../video/mp4";

export const CONTROLLED_WORKER_GRAPH = Object.freeze([
  "video/mp4.js",
  "video/binary.js",
  "video/avc.js",
  "video/aac.js",
  "video/sample-tables.js",
  "video/metadata.js",
  "validation/metadata.js",
  "validation/validation-error.js",
] as const);
export const WHOLE_VIDEO_WORKER_GRAPH = Object.freeze([...CONTROLLED_WORKER_GRAPH, ...wholeVideoGraph]);
export interface ControlledWorkerStartup {
  workerRoot: string;
  brokerDirectory: string;
  temporaryRoot: string;
  nodeSha256: string;
  workerSha256: string;
  brokerSha256: string;
  graphSha256: Readonly<Record<string, string>>;
}
export interface ControlledWorkerPreparation {
  owner: object;
  signal: AbortSignal;
  deadline: number;
  admitBroker: () => Promise<number>;
  admitWorker: () => Promise<number>;
}
declare const invocationBrand: unique symbol;
export interface ControlledWorkerInvocation {
  readonly [invocationBrand]: true;
}
declare const closureBrand: unique symbol;
export interface ControlledWorkerClosure {
  readonly [closureBrand]: true;
}
export interface ControlledSourceValidation {
  readonly state: "SOURCE_VALIDATED_PENDING_NATIVE";
  readonly next: "SOURCE_PROBE";
  readonly sourceSha256: string;
  readonly sourceBytes: number;
  readonly structure: Readonly<ReturnType<typeof validateMp4Structure>>;
}
const unavailable = () => new Error("CONTROLLED_WORKER_UNAVAILABLE");
function data(raw: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !raw ||
    typeof raw !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw))
  )
    throw unavailable();
  const d = Object.getOwnPropertyDescriptors(raw);
  if (
    Reflect.ownKeys(d).length !== keys.length ||
    keys.some((k) => !d[k]?.enumerable || !("value" in d[k]))
  )
    throw unavailable();
  return Object.fromEntries(keys.map((k) => [k, d[k].value]));
}
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
function limit(value: unknown, original: number): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= performance.now() ||
    value > original
  )
    throw unavailable();
  return value;
}
interface Facts {
  preflightReads: ReturnType<typeof createOwnedPreflightScratch>;
  profile?: ParentObservedProfile;
  handle: ControlledWorkerInvocation;
  input: Buffer;
  options: ControlledWorkerPreparation;
  admittedDeadline: number;
  started: boolean;
  retired: boolean;
  unknown: boolean;
  gatePending: boolean;
  ioPending: boolean;
  spawnAttempted: boolean;
  receipt?: ControlledWorkerClosure;
  closureKind?: "NO_BROKER_DISPATCH" | "NO_WORKER_FORK" | "OWNED_WORKER_REAPED";
  fail?: () => void;
  rescheduleDeadline?: () => void;
  resolve: (r: ControlledWorkerClosure) => void;
  observed: Promise<ControlledWorkerClosure>;
  stop?: () => void;
  directory?: string;
  temporaryRoot?: string;
  handles: Set<FileHandle>;
  closeTasks: Map<FileHandle, Promise<void>>;
  task?: Promise<void>;
  taskSettled?: boolean;
  closureReady?: boolean;
  cleanup?: Promise<void>;
  session?: WholeVideoWorkerSession;
  cleanupAllowed?: boolean;
  cleanupGate?: { promise: Promise<void>; resolve: () => void };
  resources?: Readonly<NativeResourceObservation>;
  resourceSample?: Readonly<NativeResourceObservation>;
  resourceSamples: number;
  resourceReady?: { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void };
  scratch?: Readonly<{ sourceBytes: number; uniqueFiles: 1 }>;
}
/** Source-validation cut only. Original FDs do NOT establish host/app-code immutability or a VIDEO grant. */
export function createControlledVideoWorkerCustody(raw: ControlledWorkerStartup) { return createWorkerCustody(raw, false); }
export function createWholeVideoWorkerCustody(raw: ControlledWorkerStartup) { return createWorkerCustody(raw, true); }
function createWorkerCustody(raw: ControlledWorkerStartup, whole: boolean) {
  const graphMembers = whole ? WHOLE_VIDEO_WORKER_GRAPH : CONTROLLED_WORKER_GRAPH;
  const c = data(raw, [
    "workerRoot",
    "brokerDirectory",
    "temporaryRoot",
    "nodeSha256",
    "workerSha256",
    "brokerSha256",
    "graphSha256",
  ]);
  for (const key of ["workerRoot", "brokerDirectory", "temporaryRoot"])
    if (typeof c[key] !== "string" || !isAbsolute(c[key] as string))
      throw unavailable();
  for (const key of ["nodeSha256", "workerSha256", "brokerSha256"])
    if (typeof c[key] !== "string" || !/^[a-f0-9]{64}$/.test(c[key] as string))
      throw unavailable();
  const graph = data(c.graphSha256, graphMembers);
  for (const pin of Object.values(graph))
    if (typeof pin !== "string" || !/^[a-f0-9]{64}$/.test(pin))
      throw unavailable();
  const config = {
    ...c,
    graphSha256: graph,
  } as unknown as ControlledWorkerStartup;
  const entries = new WeakMap<object, Facts>();
  let busy: Facts | undefined;
  function facts(h: ControlledWorkerInvocation): Facts {
    const f = entries.get(h);
    if (!f) throw unavailable();
    return f;
  }
  function check(f: Facts, deadline = f.options.deadline) {
    if (
      f.retired ||
      f.options.signal.aborted ||
      performance.now() >= Math.min(deadline, f.admittedDeadline)
    )
      throw unavailable();
  }
  function complete(f: Facts) {
    if (f.receipt) return;
    if (!f.preflightReads.close()) return;
    f.receipt = Object.freeze({}) as ControlledWorkerClosure;
    f.resolve(f.receipt);
    if (busy === f) busy = undefined;
  }
  async function close(f: Facts, h: FileHandle) {
    let task = f.closeTasks.get(h);
    if (!task) {
      task = h.close().then(() => {
        f.handles.delete(h);
      });
      f.closeTasks.set(h, task);
    }
    await task;
  }
  async function originalFile(
    f: Facts,
    path: string,
    pin: string,
    max: number,
  ): Promise<FileHandle> {
    check(f);
    const h = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    f.handles.add(h);
    check(f);
    const st = await h.stat();
    check(f);
    if (
      !st.isFile() ||
      st.size < 1 ||
      st.size > max ||
      st.mode & 0o6022 ||
      ((path === process.execPath ||
        path.endsWith("phase30-worker-custodian")) &&
        !(st.mode & 0o111))
    )
      throw unavailable();
    const digest = createHash("sha256");
    await f.preflightReads.run(Math.min(1048576, st.size), async buffer => {
      let at = 0;
      while (at < st.size) {
        check(f);
        const { bytesRead } = await h.read(
          buffer,
          0,
          Math.min(buffer.length, st.size - at),
          at,
        );
        check(f);
        if (!bytesRead) throw unavailable();
        digest.update(buffer.subarray(0, bytesRead));
        at += bytesRead;
      }
      const extra = await h.read(buffer, 0, 1, at);
      check(f);
      if (extra.bytesRead || digest.digest("hex") !== pin) throw unavailable();
    });
    return h;
  }
  async function cleanup(f: Facts) {
    if (f.session && !f.cleanupAllowed) return;
    if (f.unknown || f.ioPending || f.gatePending) return;
    if (f.cleanup) return f.cleanup;
    f.cleanup = (async () => {
      for (const h of f.handles) await close(f, h);
      if (f.directory) {
        if (
          !f.temporaryRoot ||
          (await realpath(f.temporaryRoot)) !== f.temporaryRoot ||
          (await realpath(f.directory)) !== f.directory ||
          dirname(f.directory) !== f.temporaryRoot ||
          !basename(f.directory).startsWith("phase30-worker-") ||
          !(await lstat(f.directory)).isDirectory() ||
          (await lstat(f.directory)).isSymbolicLink()
        )
          throw unavailable();
        await rm(f.directory, { recursive: true, force: false });
      }
      f.closureReady = true;
      if (f.taskSettled) complete(f);
    })().catch(() => {
      f.cleanup = undefined;
    });
    await f.cleanup;
  }
  async function gate(
    f: Facts,
    callback: () => Promise<number>,
    deadline: number,
  ) {
    f.gatePending = true;
    try {
      const next = await callback();
      check(f, deadline);
      return limit(next, deadline);
    } finally {
      f.gatePending = false;
    }
  }
  async function execute(f: Facts, rejectForeground: () => void) {
    f.profile = createParentObservedProfile(whole ? "WHOLE_VIDEO_WORKER" : "VIDEO_WORKER"); f.profile.phase("HOST");
    const began = performance.now();
    let stage = "PLATFORM", reported = false;
    let observedTerminal: {status:'WORKER_CLOSED'|'STOPPED_NO_FORK';ok:boolean;code:number;signal:number}|undefined;
    const diagnosticState = (now:number) => { if(!Number.isFinite(now))throw Error("DIAGNOSTIC_CLOCK_UNAVAILABLE"); return {remainingOriginalBudgetMs:Math.floor(Math.min(f.options.deadline,f.admittedDeadline)-now),originalDeadlineExpired:now>=Math.min(f.options.deadline,f.admittedDeadline),cancelled:f.options.signal.aborted,resourceSampleRecords:f.resourceSamples,terminalStatus:observedTerminal?.status??'NOT_OBSERVED',terminalOk:observedTerminal?.ok??null,rootCode:observedTerminal?.code??null,rootSignal:observedTerminal?.signal??null}; };
    type FailureObservation='EXECUTION_ERROR'|'CHILD_ERROR'|'SESSION_FAILURE'|'SESSION_IO_ERROR'|'CONTROL_STREAM_ERROR'|'OUTPUT_OR_PROTOCOL_ERROR'|'OUTPUT_STREAM_ERROR'|'LIVE_RESOURCE_LIMIT'|'WORKER_ADMISSION_FAILURE'|'WORKER_TERMINAL_REJECTED';
    const failure = (reason:FailureObservation='EXECUTION_ERROR') => {
      f.profile?.finish("FOREGROUND_FAILURE", false);
      if (!reported && isExactDiagnosticTest()) {
        reported = true;
        try { const now=performance.now(); console.info(JSON.stringify({ kind: "DIAGNOSTIC_VIDEO_WORKER_FAILURE", stage, reason, spawnAttempted: f.spawnAttempted, uncertain: f.unknown, elapsedMs: Math.floor(now - began), ...diagnosticState(now) })); } catch { /* Observation cannot alter retirement. */ }
      }
      f.retired = true; f.resourceReady?.reject(unavailable()); f.session?.fail(); rejectForeground();
    };
    f.ioPending = true;
    let safe = false;
    let resultValue: ControlledSourceValidation | undefined;
    try {
      if (process.platform !== "linux") throw unavailable();
      check(f);
      stage = "NODE_FILE"; f.profile?.phase("NODE_FILE");
      const node = await originalFile(
        f,
        process.execPath,
        config.nodeSha256,
        128 * 1024 * 1024,
      );
      stage = "WORKER_FILE"; f.profile?.phase("WORKER_FILE");
      const script = await originalFile(
        f,
        join(config.workerRoot, whole ? "video-processing/whole-video-worker.js" : "video-processing/controlled-video-worker.js"),
        config.workerSha256,
        65536,
      );
      stage = "BROKER_FILE"; f.profile?.phase("BROKER_FILE");
      const broker = await originalFile(
        f,
        join(config.brokerDirectory, "phase30-worker-custodian"),
        config.brokerSha256,
        1048576,
      );
      stage = "WORKER_GRAPH"; f.profile?.phase("WORKER_GRAPH");
      for (const name of graphMembers) {
        const h = await originalFile(
          f,
          join(config.workerRoot, name),
          config.graphSha256[name],
          1048576,
        );
        await close(f, h);
      }
      stage = "SCRATCH_SETUP"; f.profile?.phase("SCRATCH_SETUP");
      const root = await open(
        config.workerRoot,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      f.handles.add(root);
      check(f);
      f.temporaryRoot = await realpath(config.temporaryRoot);
      check(f);
      if (
        f.temporaryRoot !== config.temporaryRoot ||
        !(await lstat(f.temporaryRoot)).isDirectory()
      )
        throw unavailable();
      try {
        f.directory = await mkdtemp(join(f.temporaryRoot, "phase30-worker-"));
      } catch {
        f.unknown = true;
        throw unavailable();
      }
      check(f);
      const source = await open(
        join(f.directory, "source.mp4"),
        constants.O_CREAT | constants.O_EXCL | constants.O_RDWR,
        0o600,
      );
      f.handles.add(source);
      check(f);
      const empty = await source.stat({ bigint: true });
      check(f);
      if (!empty.isFile() || empty.size !== 0n || empty.nlink !== 1n) throw unavailable();
      // The only writable regular job file has a captured <=3MiB input and a
      // private exact-length write. Its later reader aliases the same inode.
      await source.writeFile(f.input);
      check(f);
      await source.sync();
      check(f);
      const written = await source.stat({ bigint: true });
      check(f);
      if (!written.isFile() || written.dev !== empty.dev || written.ino !== empty.ino || written.nlink !== 1n || written.size !== BigInt(f.input.length)) throw unavailable();
      await source.chmod(0o400); check(f);
      await close(f, source);
      const input = await open(
        join(f.directory, "source.mp4"),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      f.handles.add(input);
      check(f);
      const reopened = await input.stat({ bigint: true }); check(f);
      if (!reopened.isFile() || reopened.dev !== written.dev || reopened.ino !== written.ino || reopened.nlink !== 1n || reopened.size !== written.size || (reopened.mode & 0o222n) !== 0n) throw unavailable();
      f.scratch = Object.freeze({ sourceBytes: Number(reopened.size), uniqueFiles: 1 });
      stage = "BROKER_ADMISSION"; f.profile?.phase("BROKER_ADMISSION");
      const deadline = await gate(f, f.options.admitBroker, f.options.deadline);
      f.admittedDeadline = Math.min(f.admittedDeadline, deadline);
      f.rescheduleDeadline?.();
      f.profile?.phase("BROKER_PREPARATION_OBSERVED");
      check(f, deadline);
      stage = "BROKER_DISPATCH";
      f.spawnAttempted = true;
      const child: ChildProcess = spawn("/proc/self/fd/9", [], {
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "C",
          LC_ALL: "C",
          UV_THREADPOOL_SIZE: "1",
        },
        stdio: [
          "pipe",
          "pipe",
          "pipe",
          node.fd,
          script.fd,
          "pipe",
          "pipe",
          root.fd,
          input.fd,
          broker.fd,
          "pipe", "pipe", // fd10 requests and fd11 exact worker JPEG, never broker control.
        ],
      });
      let closeChild!: () => void;
      const childClosed = new Promise<void>((resolve) => {
        closeChild = resolve;
      });
      const stdinClosed = new Promise<void>((resolve) => {
        child.stdin!.once("close", resolve);
      });
      let childCode: number | null = null,
        childSignal: string | null = null;
      child.once("error", () => {
        f.unknown = true;
        failure("CHILD_ERROR");
      });
      child.once("close", (code, signal) => {
        childCode = code;
        childSignal = signal;
        closeChild();
      });
      let worker = Buffer.alloc(0),
        status = Buffer.alloc(0),
        errors = Buffer.alloc(0),
        terminal: any;
      let statusBytes = 0;
      let inputError = false;
      let originalGate: Promise<void> | undefined;
      let challengeNonce: string | undefined;
      const channels: Promise<void>[] = [];
      const stop = () => {
        if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.end("STOP\n");
      };
      f.stop = stop;
      const requests = (child.stdio as readonly unknown[])[10] as Writable, thumbnail = (child.stdio as readonly unknown[])[11] as Readable;
      const extraClosed = [requests, thumbnail].map(port => new Promise<void>(resolve => port.once("close", resolve)));
      if (f.session) f.session.attach(requests, thumbnail, () => check(f), () => { stop(); failure("SESSION_FAILURE"); });
      else { requests.on("error", () => { inputError = true; failure("SESSION_IO_ERROR"); }); thumbnail.on("error", () => { inputError = true; failure("SESSION_IO_ERROR"); }); requests.end(); thumbnail.resume(); }
      child.stdin?.on("error", () => {
        inputError = true;
        failure("CONTROL_STREAM_ERROR");
      });
      function collect(
        stream: Readable,
        max: number,
        onData: (chunk: Buffer) => void,
      ) {
        channels.push(
          new Promise<void>((resolve) => {
            stream.on("data", (chunk: Buffer) => {
              try {
                onData(chunk);
              } catch {
                f.unknown = true;
                stop();
                failure("OUTPUT_OR_PROTOCOL_ERROR");
              }
            });
            stream.once("error", () => {
              f.unknown = true;
              failure("OUTPUT_STREAM_ERROR");
            });
            stream.once("end", resolve);
          }),
        );
      }
      collect(
        (child.stdio as readonly unknown[])[5] as Readable,
        whole ? 16384 : 4096,
        (chunk) => {
          if (worker.length + chunk.length > (whole ? 16384 : 4096)) throw unavailable();
          worker = Buffer.concat([worker, chunk]);
          if (f.session) f.session.accept(chunk);
        },
      );
      collect(
        (child.stdio as readonly unknown[])[6] as Readable,
        8192,
        (chunk) => {
          if (errors.length + chunk.length > 8192) throw unavailable();
          errors = Buffer.concat([errors, chunk]);
        },
      );
      collect(child.stderr!, 2048, (chunk) => {
        if (chunk.length) throw unavailable();
      });
      collect(child.stdout!, 65536, (chunk) => {
        statusBytes += chunk.length;
        if (statusBytes > 65536 || chunk.some(byte => byte > 127)) throw unavailable();
        status = Buffer.concat([status, chunk]);
        let end: number;
        while ((end = status.indexOf(10)) >= 0) {
          if (end > 2048) throw unavailable();
          const line = status.subarray(0, end).toString("ascii");
          status = status.subarray(end + 1);
          const record = JSON.parse(line);
          if (record.status === "WORKER_RESOURCE_SAMPLE" || record.status === "RESOURCES") {
            data(record, ["kind", "sequence", "nonce", "status", "selfPeakBytes", "rootPeakBytes"]);
            if (terminal || record.kind !== "NODE_WORKER" || record.sequence !== 0 || record.nonce !== challengeNonce || !originalGate || f.resources) throw unavailable();
            const observation = strictNativeResourceObservation({ selfPeakBytes: record.selfPeakBytes, rootPeakBytes: record.rootPeakBytes }, true);
            if (f.resourceSample && (observation.selfPeakBytes < f.resourceSample.selfPeakBytes || observation.rootPeakBytes < f.resourceSample.rootPeakBytes)) throw unavailable();
            if (record.status === "RESOURCES") f.resources = observation;
            else if (++f.resourceSamples > 128) throw unavailable();
            f.resourceSample = observation;
            if (observation.selfPeakBytes + observation.rootPeakBytes > 201326592) { stop(); failure("LIVE_RESOURCE_LIMIT"); }
            else if (observation.selfPeakBytes > 0 && observation.rootPeakBytes > 0) f.resourceReady?.resolve();
          } else if (record.status === "CHALLENGE") {
            stage = "WORKER_ADMISSION";
            data(record, [
              "kind",
              "sequence",
              "nonce",
              "status",
              "clockUs",
              "guardUs",
              "uid",
              "gid",
              "parentPid",
            ]);
            if (
              record.kind !== "NODE_WORKER" ||
              record.sequence !== 0 ||
              typeof record.nonce !== "string" ||
              !/^[a-f0-9]{64}$/.test(record.nonce) ||
              !Number.isSafeInteger(record.clockUs) ||
              record.clockUs < 1 ||
              !Number.isSafeInteger(record.guardUs) ||
              record.guardUs <= record.clockUs ||
              record.uid !== process.getuid!() ||
              record.gid !== process.getgid!() ||
              record.parentPid !== process.pid ||
              originalGate
            )
              throw unavailable();
            const receivedAt = performance.now();
            f.profile?.phase("WORKER_ADMISSION");
            challengeNonce = record.nonce;
            originalGate = (async () => {
              try {
                const bound = await gate(f, f.options.admitWorker, deadline);
                f.profile?.phase("PERMIT_WORKER_SOURCE_VALIDATION");
                f.admittedDeadline = Math.min(f.admittedDeadline, bound);
                f.rescheduleDeadline?.();
                check(f, bound);
                const mapped = Math.min(
                  record.guardUs,
                  record.clockUs +
                    Math.floor((bound - receivedAt) * 1000) -
                    2000,
                );
                if (!Number.isSafeInteger(mapped) || mapped <= record.clockUs)
                  throw unavailable();
                stage = "WORKER_EXECUTION";
                child.stdin!.write(
                  "PERMIT 0 " + record.nonce + " " + mapped + "\n",
                );
              } catch {
                stop();
                failure("WORKER_ADMISSION_FAILURE");
              }
            })();
          } else if (
            record.status === "WORKER_CLOSED" ||
            record.status === "STOPPED_NO_FORK"
          ) {
            data(record, [
              "kind",
              "sequence",
              "nonce",
              "status",
              "ok",
              "code",
              "signal",
            ]);
            if (
              typeof record.ok !== "boolean" ||
              !Number.isInteger(record.code) ||
              !Number.isInteger(record.signal) ||
              record.code < -1 ||
              record.code > 255 ||
              record.signal < 0 ||
              record.signal > 64
            )
              throw unavailable();
            if (
              terminal ||
              record.kind !== "NODE_WORKER" ||
              record.sequence !== 0 ||
              record.nonce !== challengeNonce
            )
              throw unavailable();
            terminal = record;
            observedTerminal={status:record.status,ok:record.ok,code:record.code,signal:record.signal};
            if(isExactDiagnosticTest()) { try { const now=performance.now();console.info(JSON.stringify({kind:'DIAGNOSTIC_VIDEO_WORKER_TERMINAL',role:whole?'WHOLE_VIDEO_WORKER':'VIDEO_WORKER',elapsedMs:Math.floor(now-began),...diagnosticState(now),originalClosureObserved:false,scope:'VALIDATED_C_TERMINAL_NOT_ORIGINAL_JOIN'})); } catch { /* No authority or original settlement from diagnostics. */ } }
            if (record.status === "STOPPED_NO_FORK" || !record.ok || record.code !== 0 || record.signal !== 0 || !f.resources || !f.resources.selfPeakBytes || !f.resources.rootPeakBytes) failure("WORKER_TERMINAL_REJECTED");
          } else throw unavailable();
        }
        if (status.length > 2048) throw unavailable();
      });
      // Same original descriptors have been inherited. Their actual close acknowledgements remain joined.
      const closing = Promise.all([...f.handles].map((h) => close(f, h)));
      if (f.retired || f.options.signal.aborted) stop();
      await childClosed;
      if (!child.stdin!.destroyed) child.stdin!.destroy();
      await stdinClosed;
      await Promise.all(channels);
      if (!requests.destroyed) requests.destroy();
      await Promise.all(extraClosed);
      if (f.session) await f.session.joinRetired();
      if (originalGate) await originalGate;
      await closing;
      if (
        !terminal ||
        f.unknown ||
        status.length ||
        childCode !== 0 ||
        childSignal
      )
        throw unavailable();
      safe = true;
      f.closureKind =
        terminal.status === "STOPPED_NO_FORK"
          ? "NO_WORKER_FORK"
          : "OWNED_WORKER_REAPED";
      if (
        terminal.status !== "WORKER_CLOSED" ||
        !terminal.ok ||
        terminal.code !== 0 ||
        terminal.signal !== 0 ||
        errors.length !== 0 ||
        inputError
      )
        throw unavailable();
      check(f, deadline);
      strictNativeResourceObservation(f.resources);
      const sessionSource = f.session ? await f.session.join() : undefined;
      const result = (sessionSource ? { state: "SOURCE_VALIDATED_PENDING_NATIVE", next: "SOURCE_PROBE", sourceSha256: sessionSource.sha256, sourceBytes: sessionSource.bytes, structure: sessionSource.metadata } : JSON.parse(worker.toString("utf8"))) as ControlledSourceValidation;
      const expected = validateMp4Structure(f.input, {
        filename: "source.mp4",
        mime: "video/mp4",
      });
      data(result, [
        "state",
        "next",
        "sourceSha256",
        "sourceBytes",
        "structure",
      ]);
      if (
        result.state !== "SOURCE_VALIDATED_PENDING_NATIVE" ||
        result.next !== "SOURCE_PROBE" ||
        result.sourceSha256 !== hash(f.input) ||
        result.sourceBytes !== f.input.length ||
        JSON.stringify(result.structure) !== JSON.stringify(expected)
      )
        throw unavailable();
      check(f);
      resultValue = Object.freeze({
        ...result,
        structure: Object.freeze({ ...expected }),
      });
    } catch {
      if (f.spawnAttempted && !safe) f.unknown = true;
      failure();
    } finally {
      f.ioPending = false;
      if (f.cleanupGate) await f.cleanupGate.promise;
      await cleanup(f);
    }
    return resultValue;
  }
  return Object.freeze({
    prepare(
      input: Buffer,
      rawOptions: ControlledWorkerPreparation,
    ): ControlledWorkerInvocation {
      if (busy) throw unavailable();
      const o = data(rawOptions, [
        "owner",
        "signal",
        "deadline",
        "admitBroker",
        "admitWorker",
      ]);
      if (
        !o.owner ||
        typeof o.owner !== "object" ||
        !(o.signal instanceof AbortSignal) ||
        (o.signal as AbortSignal).aborted ||
        typeof o.admitBroker !== "function" ||
        typeof o.admitWorker !== "function" ||
        !Buffer.isBuffer(input) ||
        input.length < 1 ||
        input.length > 3145728
      )
        throw unavailable();
      const deadline = limit(o.deadline, performance.now() + 15000),
        handle = Object.freeze({}) as ControlledWorkerInvocation;
      let resolve!: (r: ControlledWorkerClosure) => void;
      const observed = new Promise<ControlledWorkerClosure>((r) => {
        resolve = r;
      });
      const f: Facts = {
        preflightReads: createOwnedPreflightScratch(),
        handle,
        input: Buffer.from(input),
        options: { ...o, deadline } as unknown as ControlledWorkerPreparation,
        admittedDeadline: deadline,
        started: false,
        retired: false,
        unknown: false,
        gatePending: false,
        ioPending: false,
        spawnAttempted: false,
        resolve,
        observed,
        handles: new Set(),
        closeTasks: new Map(),
        resourceSamples: 0,
      };
      if (whole) {
        f.session = new WholeVideoWorkerSession(f.input);
        let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; });
        f.cleanupGate = { promise, resolve };
        let resourceResolve!: () => void, resourceReject!: (error: Error) => void;
        const resourcePromise = new Promise<void>((yes, no) => { resourceResolve = yes; resourceReject = no; });
        void resourcePromise.catch(() => {});
        f.resourceReady = { promise: resourcePromise, resolve: resourceResolve, reject: resourceReject };
      }
      entries.set(handle, f);
      busy = f;
      return handle;
    },
    run(
      handle: ControlledWorkerInvocation,
    ): Promise<ControlledSourceValidation> {
      let f: Facts | undefined;
      try {
        f = facts(handle);
        if (f.started || f.retired) throw unavailable();
        f.started = true;
        check(f);
      } catch {
        if (f && !f.task && f.started && !f.ioPending) {
          f.retired = true;
          f.resourceReady?.reject(unavailable());
          complete(f);
        }
        return Promise.reject(unavailable());
      }
      return new Promise((resolve, reject) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const fail = () => {
          f.profile?.finish("FOREGROUND_FAILURE", false);
          f.resourceReady?.reject(unavailable());
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          f.rescheduleDeadline = undefined;
          f.options.signal.removeEventListener("abort", abort);
          reject(unavailable());
        };
        const pass = (v: ControlledSourceValidation) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          f.rescheduleDeadline = undefined;
          f.options.signal.removeEventListener("abort", abort);
          resolve(v);
        };
        const abort = () => {
          f.retired = true;
          f.session?.fail();
          f.stop?.();
          fail();
        };
        const armDeadline = () => {
          clearTimeout(timer);
          if (settled || f.retired) return;
          const deadline = Math.min(f.options.deadline, f.admittedDeadline);
          timer = setTimeout(() => {
            if (settled || f.retired) return;
            if (performance.now() < Math.min(f.options.deadline, f.admittedDeadline)) armDeadline();
            else abort();
          }, Math.max(1, Math.ceil(deadline - performance.now())));
        };
        f.rescheduleDeadline = armDeadline;
        armDeadline();
        f.options.signal.addEventListener("abort", abort, { once: true });
        f.fail = abort;
        const actual = execute(f, fail);
        f.task = actual.then(
          (result) => {
            f.taskSettled = true;
            if (f.closureReady) complete(f);
            if (result) {
              try {
                check(f);
                if (!f.receipt) throw unavailable();
                pass(result);
                f.profile?.finish("COMMAND_SUCCESS_ORIGINAL_CLOSED", true);
              } catch {
                fail();
              }
            }
          },
          () => {
            f.taskSettled = true;
            f.unknown = true;
            fail();
          },
        );
      });
    },
    async sourceValidated(handle: ControlledWorkerInvocation) {
      const f = facts(handle); if (!f.session || !f.resourceReady) throw unavailable();
      // These original channels can be delivered in either JS event order.
      // Neither a worker acknowledgment nor C write/flush order supplies the
      // other's facts. Keep both under the same original deadline/cancellation.
      const [source] = await Promise.all([f.session.sourceValidated(), f.resourceReady.promise]);
      check(f);
      f.profile?.finish("SOURCE_VALIDATED_ORIGINAL_RETAINED", false);
      check(f); return source;
    },
    validateNormalized(handle: ControlledWorkerInvocation, bytes: Buffer) { const f = facts(handle); if (!f.session) throw unavailable(); return f.session.validateNormalized(bytes); },
    validateThumbnail(handle: ControlledWorkerInvocation, bytes: Buffer) { const f = facts(handle); if (!f.session) throw unavailable(); return f.session.validateThumbnail(bytes); },
    finish(handle: ControlledWorkerInvocation) { const f = facts(handle); if (!f.session) throw unavailable(); return f.session.finish(); },
    releaseCleanup(handle: ControlledWorkerInvocation) {
      const f = facts(handle); if (!f.session) throw unavailable();
      f.cleanupAllowed = true; f.cleanupGate!.resolve();
    },
    resourceSnapshot(handle: ControlledWorkerInvocation): Readonly<NativeResourceObservation> {
      const f = facts(handle); return strictNativeResourceObservation(f.resourceSample);
    },
    scratchSnapshot(handle: ControlledWorkerInvocation) {
      const f = facts(handle); if (!f.scratch || f.scratch.sourceBytes !== f.input.length || f.scratch.sourceBytes < 1 || f.scratch.sourceBytes > 3145728) throw unavailable();
      return f.scratch;
    },
    resourceObservation(handle: ControlledWorkerInvocation, receipt: ControlledWorkerClosure): Readonly<NativeResourceObservation> {
      const f = facts(handle);
      if (!f.receipt || f.receipt !== receipt || f.closureKind !== "OWNED_WORKER_REAPED") throw unavailable();
      return strictNativeResourceObservation(f.resources);
    },
    retire(handle: ControlledWorkerInvocation) {
      const f = facts(handle);
      f.retired = true;
      f.resourceReady?.reject(unavailable());
      f.session?.fail();
      f.fail?.();
      f.stop?.();
      if (!f.started) complete(f);
      else void cleanup(f);
      return Object.freeze({
        state: f.receipt ? "CLOSED" : "RETAINED",
      } as const);
    },
    observeOriginal(handle: ControlledWorkerInvocation) {
      return facts(handle).observed;
    },
    inspectClosure(
      handle: ControlledWorkerInvocation,
      receipt: ControlledWorkerClosure,
    ) {
      const f = facts(handle);
      if (!f.receipt || f.receipt !== receipt) throw unavailable();
      return f.closureKind || "NO_BROKER_DISPATCH";
    },
    hasUnsettled(handle: ControlledWorkerInvocation) {
      return !facts(handle).receipt;
    },
  });
}
