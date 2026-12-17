import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  chmod,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { validateImageStructure } from "../validation/image";
export class ImageProcessingError extends Error {
  constructor(
    readonly code:
      | "PROCESSING_INVALID"
      | "PROCESSING_TIMEOUT"
      | "PROCESSING_MEMORY_LIMIT"
      | "PROCESSING_CANCELLED"
      | "PROCESSING_UNAVAILABLE",
  ) {
    super(code);
    this.name = "ImageProcessingError";
  }
}
export interface ProcessedImage {
  normalized: Buffer;
  thumbnail: Buffer;
  width: number;
  height: number;
  thumbnailWidth: number;
  thumbnailHeight: number;
  peakRssBytes: number;
}
declare const invocationBrand: unique symbol;
export interface ObservedImageInvocation {
  readonly [invocationBrand]: true;
}
export interface ImageObservationOptions {
  owner: object;
  signal: AbortSignal;
  deadline: number;
  admitSpawn: () => Promise<number>;
}
interface ImageInvocationFacts {
  owner: object;
  input: Buffer;
  declaration: { filename: string; mime: string };
  signal: AbortSignal;
  deadline: number;
  admitSpawn: () => Promise<number>;
  abort: AbortController;
  consumed: boolean;
  retired: boolean;
  taskSettled: boolean;
  allocationAttempted: boolean;
  directory?: string;
  removed: boolean;
  child?: ChildProcess;
  childClosed: boolean;
  spawnAttempted: boolean;
  started: boolean;
  result?: ProcessedImage;
  resultHash?: string;
  cleanup?: Promise<void>;
}
const unavailable = (): never => {
  throw new ImageProcessingError("PROCESSING_UNAVAILABLE");
};
function dataRecord(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== keys.length
  )
    return unavailable();
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !d.enumerable || !("value" in d)) return unavailable();
    out[key] = d.value;
  }
  return out;
}
function resultHash(r: ProcessedImage): string {
  const fields = dataRecord(r, [
    "normalized",
    "thumbnail",
    "width",
    "height",
    "thumbnailWidth",
    "thumbnailHeight",
    "peakRssBytes",
  ]);
  if (!Buffer.isBuffer(fields.normalized) || !Buffer.isBuffer(fields.thumbnail))
    return unavailable();
  // Frame each output independently: an equal concatenation cannot move its boundary.
  const hash = createHash("sha256").update(
    JSON.stringify([
      [
        fields.normalized.length,
        createHash("sha256").update(fields.normalized).digest("hex"),
      ],
      [
        fields.thumbnail.length,
        createHash("sha256").update(fields.thumbnail).digest("hex"),
      ],
    ]),
  );
  hash.update(
    JSON.stringify(
      [
        "width",
        "height",
        "thumbnailWidth",
        "thumbnailHeight",
        "peakRssBytes",
      ].map((k) => fields[k]),
    ),
  );
  return hash.digest("hex");
}
interface Options {
  temporaryRoot?: string;
  workerFile?: string;
  deadlineMs?: number;
}
/** Resource limits are watchdogs, not an OS process/network sandbox. Enablement requires exact Linux runtime gates. */
const originalImageProcessors = new WeakSet<object>();
/** Original successful constructor identity only; no config/liveness/native proof. */
export function isOriginalImageProcessor(value: unknown): value is ImageProcessor {
  return !!value && typeof value === 'object' && originalImageProcessors.has(value);
}
export class ImageProcessor {
  private closed = false;
  private readonly observations = new WeakMap<
    ObservedImageInvocation,
    ImageInvocationFacts
  >();
  private observed?: ImageInvocationFacts;
  /** Conservative original constructor cap only; no reservation or freshness grant. */
  observationDeadline(limit: number): number {
    const now = performance.now();
    if (
      this.closed ||
      typeof limit !== "number" ||
      !Number.isFinite(limit) ||
      limit <= now
    )
      return unavailable();
    return Math.min(limit, now + this.deadline);
  }
  prepareObserved(
    bytes: Buffer,
    declaration: { filename: string; mime: string },
    options: ImageObservationOptions,
  ): ObservedImageInvocation {
    if (this.closed || this.active.size || this.observed) return unavailable();
    const v = dataRecord(options, [
        "owner",
        "signal",
        "deadline",
        "admitSpawn",
      ]),
      d = dataRecord(declaration, ["filename", "mime"]),
      now = performance.now();
    if (
      !v.owner ||
      typeof v.owner !== "object" ||
      !(v.signal instanceof AbortSignal) ||
      v.signal.aborted ||
      typeof v.deadline !== "number" ||
      !Number.isFinite(v.deadline) ||
      v.deadline <= now ||
      v.deadline > now + this.deadline ||
      typeof v.admitSpawn !== "function" ||
      typeof d.filename !== "string" ||
      typeof d.mime !== "string" ||
      !Buffer.isBuffer(bytes) ||
      bytes.length > 4194304
    )
      return unavailable();
    const f: ImageInvocationFacts = {
      owner: v.owner,
      input: Buffer.alloc(0),
      declaration: { filename: d.filename, mime: d.mime },
      signal: v.signal,
      deadline: v.deadline,
      admitSpawn: v.admitSpawn as () => Promise<number>,
      abort: new AbortController(),
      consumed: false,
      retired: false,
      taskSettled: false,
      allocationAttempted: false,
      removed: false,
      childClosed: false,
      spawnAttempted: false,
      started: false,
    };
    this.observed = f;
    try {
      f.input = Buffer.from(bytes);
      validateImageStructure(f.input, f.declaration);
      const h = Object.freeze({}) as ObservedImageInvocation;
      this.observations.set(h, f);
      return h;
    } catch (e) {
      if (this.observed === f) this.observed = undefined;
      throw e;
    }
  }
  runObserved(invocation: ObservedImageInvocation): Promise<ProcessedImage> {
    const f = this.observations.get(invocation);
    if (!f || f.consumed || f.retired || this.observed !== f)
      return Promise.reject(new ImageProcessingError("PROCESSING_UNAVAILABLE"));
    f.consumed = true;
    const signal = AbortSignal.any([f.signal, f.abort.signal]);
    const task = Promise.resolve().then(() => {
      this.checkObserved(f);
      return this.run(f.input, f.declaration, signal, f);
    });
    this.active.add(task);
    const settle = () => {
      f.taskSettled = true;
      f.input = Buffer.alloc(0);
      this.active.delete(task);
      this.releaseObserved(f);
    };
    return task.then(
      (result) => {
        try {
          if (!f.started) return unavailable();
          this.checkObserved(f);
          f.resultHash = resultHash(result);
          f.result = result;
          return result;
        } finally {
          settle();
        }
      },
      (e) => {
        settle();
        throw e;
      },
    );
  }
  retireObserved(invocation: ObservedImageInvocation): {
    state: "QUIET" | "RETAINED";
  } {
    const f = this.observations.get(invocation);
    if (!f) return unavailable();
    f.retired = true;
    f.abort.abort();
    if (!f.consumed) {
      f.taskSettled = true;
      f.input = Buffer.alloc(0);
    }
    if (this.quietObserved(f)) {
      this.releaseObserved(f);
      return { state: "QUIET" };
    }
    // Only actual task settlement permits a retry of that original known directory.
    if (
      f.taskSettled &&
      (!f.spawnAttempted || f.childClosed) &&
      f.directory &&
      !f.removed &&
      !f.cleanup
    ) {
      const cleanup = this.removeOwned(f.directory).then(() => {
        f.removed = true;
        this.releaseObserved(f);
      });
      f.cleanup = cleanup;
      void cleanup.then(
        () => {
          f.cleanup = undefined;
        },
        () => {
          f.cleanup = undefined;
        },
      );
    }
    return { state: "RETAINED" };
  }
  verifyObserved(
    invocation: ObservedImageInvocation,
    owner: object,
    purpose: "SUCCESS" | "RETIREMENT",
    result?: ProcessedImage,
  ): boolean {
    try {
      const f = this.observations.get(invocation);
      if (!f || f.owner !== owner || !this.quietObserved(f)) return false;
      if (purpose === "RETIREMENT") return f.retired;
      return (
        purpose === "SUCCESS" &&
        !f.retired &&
        f.started &&
        f.result !== undefined &&
        f.result === result &&
        f.resultHash === resultHash(result!)
      );
    } catch {
      return false;
    }
  }
  private checkObserved(f: ImageInvocationFacts): void {
    if (this.closed || f.retired || f.signal.aborted || f.abort.signal.aborted)
      throw new ImageProcessingError("PROCESSING_CANCELLED");
    if (performance.now() >= f.deadline)
      throw new ImageProcessingError("PROCESSING_TIMEOUT");
  }
  private quietObserved(f: ImageInvocationFacts): boolean {
    return (
      f.taskSettled &&
      (!f.allocationAttempted || (!!f.directory && f.removed)) &&
      (!f.spawnAttempted || f.childClosed)
    );
  }
  private releaseObserved(f: ImageInvocationFacts): void {
    if (this.observed === f && this.quietObserved(f)) this.observed = undefined;
  }
  private async removeOwned(directory: string): Promise<void> {
    if (
      !resolve(directory).startsWith(this.root + sep) ||
      !directory.startsWith(join(this.root, "attachment-image-"))
    )
      return unavailable();
    await rm(directory, { recursive: true, force: true });
  }
  private readonly children = new Set<ChildProcess>();
  private readonly active = new Set<Promise<unknown>>();
  private readonly root: string;
  private readonly worker: string;
  private readonly deadline: number;
  constructor(options: Options = {}) {
    this.root = resolve(options.temporaryRoot ?? tmpdir());
    this.worker = options.workerFile ?? join(__dirname, "image-worker.js");
    if (!isAbsolute(this.worker) || !this.worker.endsWith(".js"))
      throw new ImageProcessingError("PROCESSING_UNAVAILABLE");
    this.deadline = options.deadlineMs ?? 30000;
    if (
      !Number.isSafeInteger(this.deadline) ||
      this.deadline < 1 ||
      this.deadline > 30000
    )
      throw new ImageProcessingError("PROCESSING_UNAVAILABLE");
    originalImageProcessors.add(this);
  }
  process(
    bytes: Buffer,
    declaration: { filename: string; mime: string },
    signal?: AbortSignal,
  ): Promise<ProcessedImage> {
    if (this.closed || signal?.aborted)
      return Promise.reject(new ImageProcessingError("PROCESSING_CANCELLED"));
    if (this.active.size || this.observed)
      return Promise.reject(new ImageProcessingError("PROCESSING_UNAVAILABLE"));
    const task = this.run(bytes, declaration, signal);
    this.active.add(task);
    void task.finally(() => this.active.delete(task)).catch(() => undefined);
    return task;
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    if (this.observed) {
      this.observed.retired = true;
      this.observed.abort.abort();
      if (!this.observed.consumed) {
        const f = this.observed;
        f.taskSettled = true;
        f.input = Buffer.alloc(0);
        this.releaseObserved(f);
      }
    }
    for (const child of this.children) child.kill("SIGKILL");
    await Promise.allSettled([...this.active]);
  }
  private async run(
    bytes: Buffer,
    declaration: { filename: string; mime: string },
    signal?: AbortSignal,
    observation?: ImageInvocationFacts,
  ): Promise<ProcessedImage> {
    // Validate before disk allocation/native loading; copy prevents caller mutation after admission.
    const structure = validateImageStructure(bytes, declaration),
      input = Buffer.from(bytes);
    if (observation) {
      this.checkObserved(observation);
      observation.allocationAttempted = true;
    }
    const directory = await mkdtemp(join(this.root, "attachment-image-"));
    if (observation) observation.directory = directory;
    try {
      await chmod(directory, 0o700);
      if (this.closed || signal?.aborted)
        throw new ImageProcessingError("PROCESSING_CANCELLED");
      await writeFile(join(directory, "input"), input, {
        mode: 0o600,
        flag: "wx",
      });
      if (observation) {
        this.checkObserved(observation);
        const admitted = await observation.admitSpawn();
        if (
          typeof admitted !== "number" ||
          !Number.isFinite(admitted) ||
          admitted > observation.deadline
        )
          return unavailable();
        observation.deadline = Math.min(observation.deadline, admitted);
        this.checkObserved(observation);
      }
      const peakRssBytes = await this.execute(
        directory,
        structure.format,
        signal,
        observation,
      );
      const readOutput = async (
        name: string,
        maximum: number,
      ): Promise<Buffer> => {
        if (observation) this.checkObserved(observation);
        const path = join(directory, name),
          info = await stat(path);
        if (!info.isFile() || info.size < 1 || info.size > maximum)
          throw new ImageProcessingError("PROCESSING_INVALID");
        return readFile(path);
      };
      const normalized = await readOutput("normalized.webp", 4194304),
        thumbnail = await readOutput("thumbnail.webp", 262144);
      const normal = validateImageStructure(normalized, {
        filename: "normalized.webp",
        mime: "image/webp",
      });
      const thumb = validateImageStructure(thumbnail, {
        filename: "thumbnail.webp",
        mime: "image/webp",
      });
      if (
        normal.metadataBytes ||
        thumb.metadataBytes ||
        Math.max(thumb.width, thumb.height) > 320
      )
        throw new ImageProcessingError("PROCESSING_INVALID");
      if (observation) this.checkObserved(observation);
      if (this.closed || signal?.aborted)
        throw new ImageProcessingError("PROCESSING_CANCELLED");
      return {
        normalized,
        thumbnail,
        width: normal.width,
        height: normal.height,
        thumbnailWidth: thumb.width,
        thumbnailHeight: thumb.height,
        peakRssBytes,
      };
    } finally {
      // Only a path returned by this mkdtemp call, never a caller filename/prefix listing.
      // An unacknowledged spawn might still own these files; retain its directory.
      if (
        !observation ||
        !observation.spawnAttempted ||
        observation.childClosed
      ) {
        await this.removeOwned(directory);
        if (observation) observation.removed = true;
      }
    }
  }
  private execute(
    directory: string,
    format: string,
    signal?: AbortSignal,
    observation?: ImageInvocationFacts,
  ): Promise<number> {
    return new Promise((accept, reject) => {
      if (this.closed || signal?.aborted) {
        reject(new ImageProcessingError("PROCESSING_CANCELLED"));
        return;
      }
      const environment: NodeJS.ProcessEnv = {
        UV_THREADPOOL_SIZE: "1",
        VIPS_CONCURRENCY: "1",
        OMP_NUM_THREADS: "1",
        TMPDIR: directory,
        TMP: directory,
        TEMP: directory,
      };
      // Windows native DLL loading needs the system root, but never inherits secrets, NODE_OPTIONS, PATH or proxy variables.
      if (process.platform === "win32" && process.env.SystemRoot)
        environment.SystemRoot = process.env.SystemRoot;
      if (observation) this.checkObserved(observation);
      if (observation) observation.spawnAttempted = true;
      const child = spawn(
        process.execPath,
        [
          "--max-old-space-size=64",
          "--max-semi-space-size=4",
          this.worker,
          directory,
          format,
        ],
        {
          shell: false,
          windowsHide: true,
          cwd: directory,
          env: environment,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        },
      );
      this.children.add(child);
      if (observation) {
        observation.child = child;
        child.once("spawn", () => {
          observation.started = true;
        });
      }
      let peak = 0,
        failure: ImageProcessingError | undefined,
        finished = false,
        sampling = false;
      const stop = (code: ImageProcessingError["code"]) => {
        if (finished) return;
        failure ??= new ImageProcessingError(code);
        child.kill("SIGKILL");
      };
      const observe = (rss: number) => {
        if (!Number.isSafeInteger(rss) || rss < 1) {
          stop("PROCESSING_UNAVAILABLE");
          return;
        }
        peak = Math.max(peak, rss);
        if (rss > 192 * 1024 * 1024) stop("PROCESSING_MEMORY_LIMIT");
      };
      const cancel = () => stop("PROCESSING_CANCELLED");
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      const timer = setTimeout(
        () => stop("PROCESSING_TIMEOUT"),
        observation
          ? Math.max(0, observation.deadline - performance.now())
          : this.deadline,
      );
      const monitor = setInterval(() => {
        if (process.platform !== "linux" || !child.pid || sampling || finished)
          return;
        sampling = true;
        void readFile("/proc/" + child.pid + "/status", "utf8")
          .then((status) => {
            const rss = /^VmHWM:\s+(\d+)\s+kB$/m.exec(status);
            if (!finished && rss) observe(Number(rss[1]) * 1024);
          })
          .catch((error) => {
            if (!finished && error.code !== "ENOENT")
              stop("PROCESSING_UNAVAILABLE");
          })
          .finally(() => {
            sampling = false;
          });
      }, 25);
      child.on("message", (message) => {
        if (finished) return;
        if (!message || typeof message !== "object" || !("rss" in message)) {
          stop("PROCESSING_INVALID");
          return;
        }
        if (typeof message.rss !== "number") {
          stop("PROCESSING_UNAVAILABLE");
          return;
        }
        observe(message.rss);
        if ("failure" in message)
          stop(
            message.failure === "PROCESSING_TIMEOUT"
              ? "PROCESSING_TIMEOUT"
              : "PROCESSING_INVALID",
          );
      });
      child.once("error", () => {
        failure ??= new ImageProcessingError("PROCESSING_UNAVAILABLE");
      });
      child.once("close", (code) => {
        if (observation) observation.childClosed = true;
        finished = true;
        signal?.removeEventListener("abort", cancel);
        clearTimeout(timer);
        clearInterval(monitor);
        this.children.delete(child);
        if (this.closed)
          reject(new ImageProcessingError("PROCESSING_CANCELLED"));
        else if (failure) reject(failure);
        else if (code !== 0 || !peak)
          reject(new ImageProcessingError("PROCESSING_INVALID"));
        else accept(peak);
      });
    });
  }
}
