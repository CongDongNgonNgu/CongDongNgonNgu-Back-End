import { createHash } from "node:crypto";
import { validateMp4Structure } from "../video/mp4";
import { validateImageStructure } from "../validation/image";
import {
  createWholeVideoJob,
  type WholeVideoJobStartup,
  type WholeVideoJobPreparation,
  type WholeVideoJobInvocation,
  type WholeVideoJobClosure,
  type WholeVideoJobResult,
} from "./whole-video-job";
import type { ProcessedVideo } from "./video-processor";
const fail = (): never => {
  throw Error("CONTROLLED_VIDEO_PROCESSOR_UNAVAILABLE");
};
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const processors = new WeakSet<object>();
declare const invocationBrand: unique symbol;
declare const closureBrand: unique symbol;
export interface ControlledVideoInvocation {
  readonly [invocationBrand]: true;
}
export interface ControlledVideoClosure {
  readonly [closureBrand]: true;
}
interface Facts {
  owner: object;
  deadline: number;
  signal: AbortSignal;
  sourceHash: string;
  input: WholeVideoJobInvocation;
  bound: { deadline: number };
  original: Promise<ControlledVideoClosure>;
  receipt?: ControlledVideoClosure;
  jobReceipt?: WholeVideoJobClosure;
  used: boolean;
  failed: boolean;
  retired: boolean;
  taskSettled: boolean;
  originalResult?: Readonly<WholeVideoJobResult>;
  result?: Readonly<ProcessedVideo>;
}
/** Actual original processing adapter; no ordinary process or publication grant. */
export class ControlledVideoProcessor {
  readonly #job: ReturnType<typeof createWholeVideoJob>;
  readonly #facts = new WeakMap<object, Facts>();
  #busy?: Facts;
  #resourceClosed=false;
  constructor(startup: WholeVideoJobStartup) {
    const job = createWholeVideoJob(startup);
    this.#job = Object.freeze({
      prepare: job.prepare.bind(job),
      run: job.run.bind(job),
      retire: job.retire.bind(job),
      observeOriginal: job.observeOriginal.bind(job),
      inspectClosure: job.inspectClosure.bind(job),
      inspectResult: job.inspectResult.bind(job),
      hasUnsettled: job.hasUnsettled.bind(job),
    });
    processors.add(this);
  }
  #get(invocation: ControlledVideoInvocation): Facts {
    return this.#facts.get(invocation) ?? fail();
  }
  #release(f: Facts) {
    if (this.#busy === f && f.receipt && (!f.used || f.taskSettled))
      this.#busy = undefined;
  }
  /** Final component seal only; busy clears exclusively after genuine original receipt/task settlement. */
  sealResourcePhase():boolean{this.#resourceClosed=true;return this.#busy===undefined;}
  prepareObserved(
    bytes: Buffer,
    declaration: { filename: string; mime: string },
    raw: WholeVideoJobPreparation,
  ): ControlledVideoInvocation {
    if(this.#resourceClosed)return fail();
    const began = performance.now(),
      keys = [
        "owner",
        "signal",
        "deadline",
        "admitWorkerBroker",
        "admitWorker",
        "admitNativeBroker",
        "admitNativeCommand",
      ];
    if (
      this.#busy ||
      !raw ||
      Object.getPrototypeOf(raw) !== Object.prototype ||
      Reflect.ownKeys(raw).length !== keys.length
    )
      return fail();
    const data: Record<string, unknown> = {};
    for (const key of keys) {
      const d = Object.getOwnPropertyDescriptor(raw, key);
      if (!d?.enumerable || !("value" in d)) return fail();
      data[key] = d.value;
    }
    const preparation = data as unknown as WholeVideoJobPreparation;
    if (
      !preparation.owner ||
      typeof preparation.owner !== "object" ||
      !(preparation.signal instanceof AbortSignal) ||
      preparation.signal.aborted ||
      typeof preparation.deadline !== "number" ||
      !Number.isFinite(preparation.deadline) ||
      preparation.deadline <= began ||
      !Buffer.isBuffer(bytes) ||
      bytes.length < 1 ||
      bytes.length > 3145728
    )
      return fail();
    const deadline = Math.min(preparation.deadline, began + 15000),
      source = Buffer.from(bytes);
    validateMp4Structure(source, declaration);
    const sourceHash = hash(source);
    if (performance.now() >= deadline || preparation.signal.aborted)
      return fail();
    const bound = { deadline };
    const workerGate = (callback: () => Promise<number>) => async () => {
      const value = await callback();
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value <= performance.now() ||
        value > bound.deadline
      )
        return fail();
      bound.deadline = value;
      return value;
    };
    const input = this.#job.prepare(source, {
        ...preparation,
        deadline,
        admitWorkerBroker: workerGate(preparation.admitWorkerBroker),
        admitWorker: workerGate(preparation.admitWorker),
      }),
      invocation = Object.freeze({}) as ControlledVideoInvocation;
    const f: Facts = {
      owner: preparation.owner,
      signal: preparation.signal,
      deadline,
      sourceHash,
      input,
      bound,
      used: false,
      failed: false,
      retired: false,
      taskSettled: false,
      original: undefined as any,
    };
    this.#facts.set(invocation, f);
    this.#busy = f;
    // The ONE original observer is registered before run invokes any gate/OS start.
    f.original = this.#job.observeOriginal(input).then((receipt) => {
      if (
        this.#job.inspectClosure(input, receipt) !== "OWNED_JOB_CLOSED" ||
        this.#job.hasUnsettled(input)
      )
        return fail();
      f.jobReceipt = receipt;
      f.receipt = Object.freeze({}) as ControlledVideoClosure;
      this.#release(f);
      return f.receipt;
    });
    void f.original.catch(() => {});
    return invocation;
  }
  async runObserved(
    invocation: ControlledVideoInvocation,
  ): Promise<Readonly<ProcessedVideo>> {
    const f = this.#get(invocation);
    if (f.used || f.failed || f.retired) return fail();
    f.used = true;
    try {
      const original = await this.#job.run(f.input);
      f.originalResult = original;
      await f.original;
      const actual = this.#job.inspectResult(f.input, f.jobReceipt!, original);
      if (
        f.failed ||
        f.retired ||
        f.signal.aborted ||
        performance.now() >= Math.min(f.deadline, f.bound.deadline) ||
        original.resourceAcceptance !== "OBSERVED_LIMITS_VERIFIED" ||
        actual.sourceSha256 !== f.sourceHash ||
        original.sourceSha256 !== f.sourceHash ||
        !Number.isSafeInteger(actual.observedPeakRssBytes) ||
        actual.observedPeakRssBytes < 1 ||
        actual.observedPeakRssBytes > 201326592 ||
        !Number.isSafeInteger(actual.scratchReservationBytes) ||
        actual.scratchReservationBytes < 1 ||
        actual.scratchReservationBytes > 67108864 ||
        !Buffer.isBuffer(original.normalized) ||
        original.normalized.length < 1 ||
        original.normalized.length > 3145728 ||
        !Buffer.isBuffer(original.thumbnail) ||
        original.thumbnail.length < 1 ||
        original.thumbnail.length > 262144
      )
        return fail();
      const normal = Buffer.from(original.normalized),
        thumb = Buffer.from(original.thumbnail);
      const video = validateMp4Structure(normal, {
          filename: "normalized.mp4",
          mime: "video/mp4",
        }),
        image = validateImageStructure(thumb, {
          filename: "thumbnail.jpg",
          mime: "image/jpeg",
        });
      if (
        video.seiUnits ||
        image.metadataBytes ||
        Math.max(image.width, image.height) > 320 ||
        video.width !== original.width ||
        video.height !== original.height ||
        video.durationSeconds !== original.durationSeconds ||
        image.width !== original.thumbnailWidth ||
        image.height !== original.thumbnailHeight ||
        hash(normal) !== actual.normalizedSha256 ||
        hash(thumb) !== actual.thumbnailSha256
      )
        return fail();
      const result = Object.freeze({
        normalized: normal,
        thumbnail: thumb,
        width: video.width,
        height: video.height,
        durationSeconds: video.durationSeconds,
        thumbnailWidth: image.width,
        thumbnailHeight: image.height,
        peakRssBytes: actual.observedPeakRssBytes,
        nativeRssObserved: true,
      });
      if (
        f.failed ||
        f.retired ||
        f.signal.aborted ||
        performance.now() >= Math.min(f.deadline, f.bound.deadline)
      )
        return fail();
      f.result = result;
      return result;
    } catch (error) {
      f.failed = true;
      this.#job.retire(f.input);
      throw error;
    } finally {
      f.taskSettled = true;
      this.#release(f);
    }
  }
  retireObserved(invocation: ControlledVideoInvocation): void {
    const f = this.#get(invocation);
    f.retired = true;
    this.#job.retire(f.input);
  }
  observeOriginal(
    invocation: ControlledVideoInvocation,
  ): Promise<ControlledVideoClosure> {
    return this.#get(invocation).original;
  }
  inspectClosure(
    invocation: ControlledVideoInvocation,
    receipt: ControlledVideoClosure,
  ): "OWNED_VIDEO_CLOSED" {
    const f = this.#get(invocation);
    if (!f.receipt || f.receipt !== receipt) return fail();
    return "OWNED_VIDEO_CLOSED";
  }
  verifyObserved(
    invocation: ControlledVideoInvocation,
    owner: object,
    purpose: "SUCCESS" | "RETIREMENT",
    result?: Readonly<ProcessedVideo>,
  ): boolean {
    try {
      const f = this.#get(invocation);
      if (
        f.owner !== owner ||
        !f.receipt ||
        !f.jobReceipt ||
        this.#job.hasUnsettled(f.input) ||
        this.#job.inspectClosure(f.input, f.jobReceipt) !== "OWNED_JOB_CLOSED"
      )
        return false;
      if (purpose === "RETIREMENT")
        return result === undefined && (!f.used || f.taskSettled);
      if (
        purpose !== "SUCCESS" ||
        f.failed ||
        f.retired ||
        !result ||
        result !== f.result ||
        !f.originalResult
      )
        return false;
      const actual = this.#job.inspectResult(
        f.input,
        f.jobReceipt,
        f.originalResult,
      );
      return (
        result.nativeRssObserved === true &&
        result.peakRssBytes === actual.observedPeakRssBytes &&
        hash(result.normalized) === actual.normalizedSha256 &&
        hash(result.thumbnail) === actual.thumbnailSha256 &&
        result.width === f.originalResult.width &&
        result.height === f.originalResult.height &&
        result.durationSeconds === f.originalResult.durationSeconds &&
        result.thumbnailWidth === f.originalResult.thumbnailWidth &&
        result.thumbnailHeight === f.originalResult.thumbnailHeight
      );
    } catch {
      return false;
    }
  }
}
export function isControlledVideoProcessor(
  value: unknown,
): value is ControlledVideoProcessor {
  return !!value && typeof value === "object" && processors.has(value);
}
