import { createHash } from "node:crypto";
import {
  ImageProcessor,
  ImageProcessingError,
  type ObservedImageInvocation,
  type ProcessedImage,
} from "../processing/image-processor";
import { Readable } from "node:stream";
import { ControlledVideoProcessor, isControlledVideoProcessor, type ControlledVideoInvocation } from "../video-processing/controlled-video-processor";
import type { ProcessedVideo } from "../video-processing/video-processor";
import type { VideoCommandTicket, VideoCommandRequest } from "../video-processing/video-command-admission";
import { AttachmentStorageError } from "./attachment-storage.port";
import {
  originalPutState,
  originalPutReceipt,
  verifyPutLocalClosure,
} from "./put-supervision-proof";
import type { AttachmentPutClaim } from "../attachment-object-ledger";
import type {
  AttachmentObjectLocator,
  AttachmentStoredObject,
  AttachmentPutSupervision,
} from "./attachment-storage.port";
import type { PutLocalClosure } from "./put-supervision-proof";
export type ProcessingReadSlot =
  | "SOURCE_PREFLIGHT_HEAD"
  | "SOURCE_GET"
  | "SOURCE_PUBLICATION_HEAD"
  | "NORMALIZED_PUBLICATION_HEAD"
  | "THUMBNAIL_PUBLICATION_HEAD";
export type ProcessingObservationSlot = ProcessingReadSlot | "MODERATION";
export type ProcessingModerationDecision = "ALLOW" | "REJECT" | "QUARANTINE";
declare const ticketBrand: unique symbol;
declare const observationBrand: unique symbol;
declare const quietBrand: unique symbol;
export interface ProcessingReadTicket {
  readonly [ticketBrand]: true;
}
export interface ProcessingReadObservation {
  readonly [observationBrand]: true;
}
export interface ProcessingQuiescence {
  readonly [quietBrand]: true;
}
export interface ProcessingObservationScope {
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly hasUnsettled: boolean;
  activate(): void;
  readTicket(slot: ProcessingReadSlot): ProcessingReadTicket;
  bindNormalized(
    claim: AttachmentPutClaim,
    handle: AttachmentPutSupervision,
    closure: PutLocalClosure,
  ): void;
  observeModeration(
    invoke: () => Promise<ProcessingModerationDecision>,
  ): Promise<ProcessingModerationDecision>;
  seal(localClosed: () => Promise<void>): Promise<ProcessingQuiescence>;
  release(): void;
}
export interface ImageProcessingObservationScope extends ProcessingObservationScope {
  runImage(
    bytes: Buffer,
    declaration: { filename: string; mime: string },
  ): Promise<ProcessedImage>;
  bindThumbnail(
    claim: AttachmentPutClaim,
    handle: AttachmentPutSupervision,
    closure: PutLocalClosure,
  ): void;
  sealSuccess(localClosed: () => Promise<void>): Promise<ProcessingQuiescence>;
  retryNativeRetirement(): boolean;
}
export interface ImageProcessingObservationOptions extends ProcessingObservationOptions {
  processor: ImageProcessor;
  admitNative: () => Promise<number>;
}
export interface VideoProcessingGate {
  readonly phase: "WORKER_BROKER" | "WORKER" | "NATIVE_BROKER" | "NATIVE_COMMAND";
  readonly deadline: number;
  readonly ticket?: VideoCommandTicket;
  readonly request?: Readonly<VideoCommandRequest>;
}
export interface VideoProcessingObservationScope extends Omit<ImageProcessingObservationScope, "runImage"> {
  runVideo(bytes: Buffer, declaration: { filename: string; mime: string }): Promise<ProcessedVideo>;
}
export interface VideoProcessingObservationOptions extends ProcessingObservationOptions {
  processor: ControlledVideoProcessor;
  admitNative: (gate: Readonly<VideoProcessingGate>) => Promise<number>;
}
interface NativeFacts {
  state: "ISSUED" | "STARTED" | "SETTLED" | "UNSENT";
  deadline: (deadline: number) => number;
  prepare: (bytes: Buffer, declaration: { filename: string; mime: string }, options: { owner: object; signal: AbortSignal; deadline: number; admitSpawn: () => Promise<number> }) => object;
  run: (invocation: object) => Promise<ProcessedImage | ProcessedVideo>;
  retire: (invocation: object) => void;
  verify: (invocation: object, owner: object, purpose: "SUCCESS" | "RETIREMENT", result?: ProcessedImage | ProcessedVideo) => boolean;
  original?: (invocation: object) => Promise<unknown>;
  admit: () => Promise<number>;
  invocation?: object;
  result?: ProcessedImage | ProcessedVideo;
  quiet: boolean;
}
// Capture actual implementation methods, never caller-overridden promise adapters.
const imageMethods = Object.freeze({
  deadline: ImageProcessor.prototype.observationDeadline,
  prepare: ImageProcessor.prototype.prepareObserved,
  run: ImageProcessor.prototype.runObserved,
  retire: ImageProcessor.prototype.retireObserved,
  verify: ImageProcessor.prototype.verifyObserved,
});
const videoMethods = Object.freeze({ prepare: ControlledVideoProcessor.prototype.prepareObserved, run: ControlledVideoProcessor.prototype.runObserved, retire: ControlledVideoProcessor.prototype.retireObserved, verify: ControlledVideoProcessor.prototype.verifyObserved, original: ControlledVideoProcessor.prototype.observeOriginal });
export interface ProcessingObservationOptions {
  owner: object;
  source: AttachmentStoredObject;
  deadline: number;
  signal: AbortSignal;
  admit: (slot: ProcessingObservationSlot) => Promise<void>;
}

const slots: readonly ProcessingReadSlot[] = [
  "SOURCE_PREFLIGHT_HEAD",
  "SOURCE_GET",
  "SOURCE_PUBLICATION_HEAD",
  "NORMALIZED_PUBLICATION_HEAD",
];
const imageSlots: readonly ProcessingReadSlot[] = [
  ...slots,
  "THUMBNAIL_PUBLICATION_HEAD",
];
const fail = (): never => {
  throw new AttachmentStorageError("CONFLICT");
};
type State = "UNUSED" | "ADMITTING" | "STARTED" | "SETTLED" | "UNSENT";
interface Entry {
  slot: ProcessingReadSlot;
  scope: Facts;
  taken: boolean;
  state: State;
  sdkDone: boolean;
  response: boolean;
  bodySeen: boolean;
  bodyClosed: boolean;
  bodyEnded?: boolean;
  bodyFailed?: boolean;
  successful: boolean;
  expected: Readonly<AttachmentStoredObject>;
}
interface Facts {
  profile: "TEXT" | "IMAGE" | "VIDEO";
  requiredSlots: readonly ProcessingReadSlot[];
  native?: NativeFacts;
  thumbnail?: Readonly<AttachmentStoredObject>;
  derivatives: Map<
    string,
    {
      objectId: string;
      attemptId: string;
      claimId: string;
      supervisionId: string;
    }
  >;
  sealPurpose?: "SUCCESS" | "RETIREMENT";
  owner: object;
  source: Readonly<AttachmentStoredObject>;
  normalized?: Readonly<AttachmentStoredObject>;
  deadline: number;
  signal: AbortSignal;
  abort: AbortController;
  admit: ProcessingObservationOptions["admit"];
  active: boolean;
  sealed: boolean;
  released: boolean;
  localClosed: boolean;
  localPending: boolean;
  moderation: State;
  decision?: ProcessingModerationDecision;
  reads: Map<ProcessingReadSlot, Entry>;
  timer: ReturnType<typeof setTimeout>;
  quiet?: Promise<ProcessingQuiescence>;
  resolve?: (p: ProcessingQuiescence) => void;
  reject?: (e: unknown) => void;
  proof?: ProcessingQuiescence;
}
const owners = new WeakSet<object>();
const scopes = new WeakMap<ProcessingObservationScope, Facts>(),
  tickets = new WeakMap<ProcessingReadTicket, Entry>(),
  observations = new WeakMap<ProcessingReadObservation, Entry>(),
  proofs = new WeakMap<ProcessingQuiescence, Facts>();
const sameLocator = (a: AttachmentObjectLocator, b: AttachmentObjectLocator) =>
  a.attachmentId === b.attachmentId &&
  a.objectId === b.objectId &&
  a.attemptId === b.attemptId &&
  a.kind === b.kind;
const sameReceipt = (a: AttachmentStoredObject, b: AttachmentStoredObject) =>
  sameLocator(a.locator, b.locator) &&
  a.sha256 === b.sha256 &&
  a.sizeBytes === b.sizeBytes &&
  a.version === b.version;
function receipt(
  value: AttachmentStoredObject,
  kind: "source" | "normalized" | "thumbnail",
  profile: "TEXT" | "IMAGE" | "VIDEO" = "TEXT",
): Readonly<AttachmentStoredObject> {
  const id = (v: unknown) =>
    typeof v === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      v,
    );
  if (
    !value ||
    !value.locator ||
    value.locator.kind !== kind ||
    ![
      value.locator.attachmentId,
      value.locator.attemptId,
      value.locator.objectId,
    ].every(id) ||
    !Number.isSafeInteger(value.sizeBytes) ||
    value.sizeBytes < 1 ||
    value.sizeBytes >
      (profile === "TEXT" ? 65536 : kind === "thumbnail" ? 262144 : profile === "VIDEO" ? 3145728 : 4194304) ||
    !/^[a-f0-9]{64}$/.test(value.sha256) ||
    typeof value.version !== "string" ||
    !/^[\x21-\x7e]{1,256}$/.test(value.version)
  )
    return fail();
  return Object.freeze({
    ...value,
    locator: Object.freeze({ ...value.locator }),
  });
}
function pending(f: Facts): boolean {
  return (
    (!!f.native && !f.native.quiet) ||
    f.localPending ||
    f.moderation === "ADMITTING" ||
    f.moderation === "STARTED" ||
    [...f.reads.values()].some(
      (e) =>
        e.state === "ADMITTING" ||
        e.state === "STARTED" ||
        (e.sdkDone && !e.bodyClosed),
    )
  );
}
function changed(f: Facts): void {
  if (f.sealed && f.localClosed && !pending(f) && f.resolve && !f.proof) {
    const p = Object.freeze({}) as ProcessingQuiescence;
    f.proof = p;
    proofs.set(p, f);
    clearTimeout(f.timer);
    f.resolve(p);
  }
}
function forward(f: Facts): void {
  if (
    !f.active ||
    f.sealed ||
    f.released ||
    f.signal.aborted ||
    performance.now() >= f.deadline
  )
    throw new AttachmentStorageError("UNAVAILABLE");
}
function original(o: ProcessingReadObservation): Entry {
  const e = observations.get(o);
  if (!e) return fail();
  return e;
}
/** Trusted manager factory only. The owner anchor and tickets are correlation,
 * never ACL, SQL freshness, provider or runtime authority. */
export function createProcessingObservationScope(
  options: ProcessingObservationOptions,
): ProcessingObservationScope {
  return createScope(options, "TEXT");
}
export function createImageProcessingObservationScope(
  options: ImageProcessingObservationOptions,
): ImageProcessingObservationScope {
  return createScope(options, "IMAGE") as ImageProcessingObservationScope;
}
export function createVideoProcessingObservationScope(options: VideoProcessingObservationOptions): VideoProcessingObservationScope { return createScope(options, "VIDEO") as VideoProcessingObservationScope; }
function createScope(
  options: ProcessingObservationOptions | ImageProcessingObservationOptions | VideoProcessingObservationOptions,
  profile: "TEXT" | "IMAGE" | "VIDEO",
): ProcessingObservationScope {
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options))
  )
    return fail();
  const names = [
    "owner",
    "source",
    "deadline",
    "signal",
    "admit",
    ...(profile !== "TEXT" ? ["processor", "admitNative"] : []),
  ];
  if (
    Reflect.ownKeys(options).length !== names.length ||
    Reflect.ownKeys(options).some(
      (k) => typeof k !== "string" || !names.includes(k),
    )
  )
    return fail();
  const own = Object.create(null) as Record<string, unknown>;
  for (const n of names) {
    const d = Object.getOwnPropertyDescriptor(options, n);
    if (!d || !d.enumerable || !("value" in d)) return fail();
    own[n] = d.value;
  }
  if (
    !own.owner ||
    typeof own.owner !== "object" ||
    typeof own.deadline !== "number" ||
    !Number.isFinite(own.deadline) ||
    own.deadline < 0 ||
    own.deadline - performance.now() > 600000 ||
    !(own.signal instanceof AbortSignal) ||
    typeof own.admit !== "function"
  )
    return fail();
  if (owners.has(own.owner as object)) return fail();
  if (
    profile !== "TEXT" &&
    (!((profile === "IMAGE" && own.processor instanceof ImageProcessor) || (profile === "VIDEO" && own.processor instanceof ControlledVideoProcessor && isControlledVideoProcessor(own.processor))) ||
      typeof own.admitNative !== "function")
  )
    return fail();
  const abort = new AbortController();
  const f = {
    owner: own.owner,
    source: receipt(own.source as AttachmentStoredObject, "source", profile),
    profile,
    requiredSlots: profile !== "TEXT" ? imageSlots : slots,
    derivatives: new Map(),
    deadline: own.deadline,
    signal: AbortSignal.any([own.signal, abort.signal]),
    abort,
    admit: own.admit as ProcessingObservationOptions["admit"],
    active: false,
    sealed: false,
    released: false,
    localClosed: false,
    localPending: false,
    moderation: "UNUSED",
    reads: new Map(),
  } as Facts;
  if (profile === "IMAGE") {
    const processor = own.processor as ImageProcessor;
    f.native = {
      state: "ISSUED",
      quiet: false,
      deadline: imageMethods.deadline.bind(processor),
      prepare: (bytes, declaration, options) => imageMethods.prepare.call(processor, bytes, declaration, options),
      run: invocation => imageMethods.run.call(processor, invocation as ObservedImageInvocation),
      retire: invocation => imageMethods.retire.call(processor, invocation as ObservedImageInvocation),
      verify: (invocation, owner, purpose, result) => imageMethods.verify.call(processor, invocation as ObservedImageInvocation, owner, purpose, result as ProcessedImage | undefined),
      admit: own.admitNative as () => Promise<number>,
    };
  }
  if (profile === "VIDEO") {
    const processor = own.processor as ControlledVideoProcessor;
    const admit = own.admitNative as VideoProcessingObservationOptions["admitNative"];
    let phase = 0, activeTicket: VideoCommandTicket | undefined, activeRequest: Readonly<VideoCommandRequest> | undefined;
    const seen = new WeakSet<object>();
    const kinds = ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION", "SOURCE_PROBE", "SOURCE_DECODE", "NORMALIZE", "OUTPUT_PROBE", "OUTPUT_DECODE", "THUMBNAIL", "THUMBNAIL_DECODE"];
    const fresh = async (kind: VideoProcessingGate["phase"], deadline: number, ticket?: VideoCommandTicket, request?: Readonly<VideoCommandRequest>) => {
      forward(f);
      const expected = phase < 2 ? phase === 0 ? "WORKER_BROKER" : "WORKER" : phase % 2 === 0 ? "NATIVE_BROKER" : "NATIVE_COMMAND";
      if (kind !== expected || phase >= 22 || typeof deadline !== "number" || !Number.isFinite(deadline) || deadline > f.deadline || performance.now() >= deadline) return fail();
      if (phase >= 2) {
        const sequence = Math.floor((phase - 2) / 2);
        if (!ticket || !request || request.kind !== kinds[sequence] || request.sequence !== sequence || !/^[a-f0-9]{64}$/.test(request.nonce)) return fail();
        if (kind === "NATIVE_BROKER") { if (seen.has(ticket)) return fail(); seen.add(ticket); activeTicket = ticket; activeRequest = request; }
        else if (ticket !== activeTicket || request !== activeRequest) return fail();
      }
      phase++;
      const limit = await admit(Object.freeze({ phase: kind, deadline, ...(ticket ? { ticket, request } : {}) }));
      forward(f);
      if (typeof limit !== "number" || !Number.isFinite(limit) || limit > deadline || performance.now() >= limit) return fail();
      return limit;
    };
    f.native = {
      state: "ISSUED", quiet: false, deadline: external => Math.min(external, performance.now() + 15000),
      prepare: (bytes, declaration, options) => videoMethods.prepare.call(processor, bytes, declaration, {
        owner: options.owner, signal: options.signal, deadline: options.deadline,
        admitWorkerBroker: () => fresh("WORKER_BROKER", options.deadline), admitWorker: () => fresh("WORKER", options.deadline),
        admitNativeBroker: (ticket, request, deadline) => fresh("NATIVE_BROKER", deadline, ticket, request),
        admitNativeCommand: (ticket, request, deadline) => fresh("NATIVE_COMMAND", deadline, ticket, request),
      }),
      run: invocation => videoMethods.run.call(processor, invocation as ControlledVideoInvocation),
      retire: invocation => videoMethods.retire.call(processor, invocation as ControlledVideoInvocation),
      verify: (invocation, owner, purpose, result) => (purpose !== "SUCCESS" || phase === 22) && videoMethods.verify.call(processor, invocation as ControlledVideoInvocation, owner, purpose, result as ProcessedVideo | undefined),
      original: invocation => videoMethods.original.call(processor, invocation as ControlledVideoInvocation),
      admit: async () => f.deadline,
    };
  }
  const retryNative = () => {
    const n = f.native;
    if (!n) return true;
    if (!n.invocation) {
      if (f.sealed && n.state !== "STARTED") {
        n.state = "UNSENT";
        n.quiet = true;
      }
      return n.quiet;
    }
    if (n.quiet) return true;
    n.retire(n.invocation);
    n.quiet = n.verify(n.invocation, f.owner, "RETIREMENT");
    return n.quiet;
  };
  const nativeSuccess = () =>
    !!f.native?.invocation &&
    !!f.native.result &&
    f.native.verify(f.native.invocation, f.owner, "SUCCESS", f.native.result);
  const bindDerivative = (
    kind: "normalized" | "thumbnail",
    claim: AttachmentPutClaim,
    handle: AttachmentPutSupervision,
    closure: PutLocalClosure,
  ) => {
    forward(f);
    if (
      (kind === "normalized" ? f.normalized : f.thumbnail) ||
      (kind === "thumbnail" && profile === "TEXT") ||
      claim.manifest.locator.kind !== kind ||
      claim.attachmentId !== f.source.locator.attachmentId ||
      claim.manifest.locator.attachmentId !== claim.attachmentId ||
      claim.objectId !== claim.manifest.locator.objectId ||
      handle.id !== claim.supervisionId ||
      originalPutState(handle) !== "SETTLED" ||
      !verifyPutLocalClosure(claim, handle, closure)
    )
      return fail();
    if (profile !== "TEXT") {
      if (!nativeSuccess()) return fail();
      const bytes = f.native!.result![kind];
      if (
        claim.manifest.sizeBytes !== bytes.length ||
        claim.manifest.sha256 !==
          createHash("sha256").update(bytes).digest("hex") ||
        claim.objectId === f.source.locator.objectId ||
        claim.manifest.locator.attemptId === f.source.locator.attemptId
      )
        return fail();
      for (const other of f.derivatives.values())
        if (
          other.objectId === claim.objectId ||
          other.claimId === claim.claimId ||
          other.supervisionId === claim.supervisionId ||
          other.attemptId !== claim.manifest.locator.attemptId
        )
          return fail();
    }
    const observed = originalPutReceipt(handle);
    if (
      !observed ||
      !sameLocator(observed.locator, claim.manifest.locator) ||
      observed.sha256 !== claim.manifest.sha256 ||
      observed.sizeBytes !== claim.manifest.sizeBytes
    )
      return fail();
    const actual = receipt(observed, kind, profile);
    if (kind === "normalized") f.normalized = actual;
    else f.thumbnail = actual;
    f.derivatives.set(kind, {
      objectId: claim.objectId,
      attemptId: claim.manifest.locator.attemptId,
      claimId: claim.claimId,
      supervisionId: claim.supervisionId,
    });
  };
  const imageSuccessReady = () =>
    nativeSuccess() &&
    !!f.normalized &&
    !!f.thumbnail &&
    f.moderation === "SETTLED" &&
    f.decision === "ALLOW" &&
    f.requiredSlots.every((slot) => {
      const e = f.reads.get(slot);
      return (
        !!e &&
        e.state === "SETTLED" &&
        e.response &&
        e.bodyClosed &&
        e.successful &&
        (slot !== "SOURCE_GET" || e.bodySeen)
      );
    });
  const seal = (
    localClosed: () => Promise<void>,
    purpose: "SUCCESS" | "RETIREMENT",
  ) => {
    if (f.quiet) return f.quiet;
    if (typeof localClosed !== "function")
      return Promise.reject(new AttachmentStorageError("CONFLICT"));
    if (profile !== "TEXT" && purpose === "SUCCESS" && !imageSuccessReady()) {
      const quiet = seal(localClosed, "RETIREMENT");
      void quiet.catch(() => undefined);
      return Promise.reject(new AttachmentStorageError("CONFLICT"));
    }
    f.sealed = true;
    f.sealPurpose = purpose;
    if (profile !== "TEXT" && purpose === "RETIREMENT") retryNative();
    f.localPending = true;
    f.quiet = new Promise((resolve, reject) => {
      f.resolve = resolve;
      f.reject = reject;
    });
    void Promise.resolve()
      .then(localClosed)
      .then(
        () => {
          f.localPending = false;
          f.localClosed = true;
          changed(f);
        },
        (error) => {
          f.localPending = false;
          clearTimeout(f.timer);
          f.reject!(error);
        },
      );
    changed(f);
    return f.quiet;
  };
  f.timer = setTimeout(
    () => abort.abort(),
    Math.max(0, f.deadline - performance.now()),
  );
  f.timer.unref?.();
  const scope: ProcessingObservationScope = Object.freeze({
    get signal() {
      return f.signal;
    },
    get deadline() {
      return f.deadline;
    },
    get hasUnsettled() {
      return pending(f);
    },
    activate: () => {
      if (
        f.active ||
        f.sealed ||
        f.released ||
        f.signal.aborted ||
        performance.now() >= f.deadline
      )
        return fail();
      f.active = true;
    },
    readTicket: (slot: ProcessingReadSlot) => {
      if (!f.requiredSlots.includes(slot) || f.sealed || f.released)
        return fail();
      if (f.reads.has(slot)) return fail();
      const expected =
        slot === "NORMALIZED_PUBLICATION_HEAD"
          ? f.normalized
          : slot === "THUMBNAIL_PUBLICATION_HEAD"
            ? f.thumbnail
            : f.source;
      if (!expected) return fail();
      const e: Entry = {
        slot,
        scope: f,
        taken: false,
        state: "UNUSED",
        sdkDone: false,
        response: false,
        bodySeen: false,
        bodyClosed: true,
        successful: false,
        expected,
      };
      f.reads.set(slot, e);
      const t = Object.freeze({}) as ProcessingReadTicket;
      tickets.set(t, e);
      return t;
    },
    bindNormalized: (
      claim: AttachmentPutClaim,
      handle: AttachmentPutSupervision,
      closure: PutLocalClosure,
    ) => bindDerivative("normalized", claim, handle, closure),
    observeModeration: async (
      invoke: () => Promise<ProcessingModerationDecision>,
    ) => {
      if (typeof invoke !== "function" || f.moderation !== "UNUSED")
        return fail();
      forward(f);
      f.moderation = "ADMITTING";
      try {
        await f.admit("MODERATION");
        forward(f);
      } catch (e) {
        f.moderation = "UNSENT";
        changed(f);
        throw e;
      }
      f.moderation = "STARTED";
      try {
        const decision = await invoke();
        if (!["ALLOW", "REJECT", "QUARANTINE"].includes(decision))
          return fail();
        f.decision = decision;
        return decision;
      } finally {
        f.moderation = "SETTLED";
        changed(f);
      }
    },
    seal: (localClosed: () => Promise<void>) => seal(localClosed, "RETIREMENT"),
    ...(profile !== "TEXT"
      ? {
          [profile === "VIDEO" ? "runVideo" : "runImage"]: async (
            bytes: Buffer,
            declaration: { filename: string; mime: string },
          ): Promise<ProcessedImage | ProcessedVideo> => {
            const n = f.native!;
            forward(f);
            if (n.state !== "ISSUED") return fail();
            n.state = "STARTED";
            let actual: Promise<ProcessedImage | ProcessedVideo> | undefined;
            try {
              const get = f.reads.get("SOURCE_GET");
              if (
                !get ||
                get.state !== "SETTLED" ||
                !get.successful ||
                !get.bodySeen ||
                !get.bodyClosed ||
                (profile === "VIDEO" && (!get.bodyEnded || get.bodyFailed)) ||
                !Buffer.isBuffer(bytes) ||
                bytes.length !== f.source.sizeBytes ||
                createHash("sha256").update(bytes).digest("hex") !==
                  f.source.sha256
              )
                return fail();
              const invocationDeadline = n.deadline(f.deadline);
              n.invocation = n.prepare(bytes, declaration, {
                owner: f.owner,
                signal: f.signal,
                deadline: invocationDeadline,
                admitSpawn: async () => {
                  forward(f);
                  const deadline = await n.admit();
                  forward(f);
                  if (
                    typeof deadline !== "number" ||
                    !Number.isFinite(deadline)
                  )
                    return fail();
                  return Math.min(invocationDeadline, f.deadline, deadline);
                },
              });
              // Only settlement of the captured original task can close native
              // bookkeeping. Foreground cancellation must not impersonate it.
              const original = n.original?.(n.invocation);
              const run = n.run(n.invocation);
              // Foreground rejection never settles the original process/cleanup task.
              const outcome = run.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
              actual = (original ? Promise.all([outcome, original]).then(([result]) => result) : outcome).then(result => { if (!result.ok) throw result.error; return result.value; }).then(
                (result) => {
                  n.result = result;
                  n.state = "SETTLED";
                  if (f.sealed || f.signal.aborted) {
                    n.retire(n.invocation!);
                    n.quiet = n.verify(n.invocation!, f.owner, "RETIREMENT");
                  } else
                    n.quiet = n.verify(
                      n.invocation!,
                      f.owner,
                      "SUCCESS",
                      result,
                    );
                  changed(f);
                  if (!n.quiet) return fail();
                  return result;
                },
                (error) => {
                  n.state = "SETTLED";
                  n.retire(n.invocation!);
                  n.quiet = n.verify(n.invocation!, f.owner, "RETIREMENT");
                  changed(f);
                  throw error;
                },
              );
              let timer: NodeJS.Timeout | undefined;
              let stop = () => {};
              try {
                const foreground = new Promise<never>((_resolve, reject) => {
                  stop = () => {
                    n.retire(n.invocation!);
                    reject(
                      new ImageProcessingError(
                        f.signal.aborted
                          ? "PROCESSING_CANCELLED"
                          : "PROCESSING_TIMEOUT",
                      ),
                    );
                  };
                  f.signal.addEventListener("abort", stop, { once: true });
                  timer = setTimeout(
                    stop,
                    Math.max(0, invocationDeadline - performance.now()),
                  );
                  timer.unref?.();
                  if (
                    f.signal.aborted ||
                    performance.now() >= invocationDeadline
                  )
                    stop();
                });
                const earlyFailure = run.then(() => new Promise<never>(() => {}));
                void actual.catch(() => {});
                const result = await Promise.race([actual, foreground, earlyFailure]);
                forward(f);
                return result;
              } finally {
                if (timer) clearTimeout(timer);
                f.signal.removeEventListener("abort", stop);
              }
            } catch (error) {
              if (!actual) n.state = n.invocation ? "SETTLED" : "UNSENT";
              if (n.invocation) {
                n.retire(n.invocation);
                n.quiet = n.verify(n.invocation, f.owner, "RETIREMENT");
              } else n.quiet = true;
              throw error;
            } finally {
              changed(f);
            }
          },
          bindThumbnail: (
            claim: AttachmentPutClaim,
            handle: AttachmentPutSupervision,
            closure: PutLocalClosure,
          ) => bindDerivative("thumbnail", claim, handle, closure),
          sealSuccess: (localClosed: () => Promise<void>) =>
            seal(localClosed, "SUCCESS"),
          retryNativeRetirement: () => {
            if (!f.sealed) return fail();
            const quiet = retryNative();
            changed(f);
            return quiet;
          },
        }
      : {}),
    release: () => {
      f.released = true;
      f.sealed = true;
      abort.abort();
      if (f.native && f.sealPurpose !== "SUCCESS") retryNative();
      changed(f);
    },
  });
  owners.add(f.owner);
  scopes.set(scope, f);
  return scope;
}
export function verifyProcessingQuiescence(
  proof: ProcessingQuiescence,
  scope: ProcessingObservationScope,
  owner: object,
  purpose: "RETIREMENT" | "SUCCESS" | "NEVER_DISPATCHED",
): boolean {
  const f = scopes.get(scope);
  if (
    !f ||
    proofs.get(proof) !== f ||
    f.owner !== owner ||
    !f.sealed ||
    !f.localClosed ||
    pending(f)
  )
    return false;
  if (purpose === "RETIREMENT") return true;
  if (purpose === "NEVER_DISPATCHED")
    return (
      !f.active &&
      !f.normalized &&
      !f.thumbnail &&
      (!f.native || f.native.state === "UNSENT") &&
      ["UNUSED", "UNSENT"].includes(f.moderation) &&
      [...f.reads.values()].every((e) => ["UNUSED", "UNSENT"].includes(e.state))
    );
  if (purpose !== "SUCCESS") return false;
  return (
    !!f.normalized &&
    (f.profile === "TEXT" ||
      (f.sealPurpose === "SUCCESS" &&
        !!f.thumbnail &&
        !!f.native?.invocation &&
        !!f.native.result &&
        f.native.verify(
          f.native.invocation,
          f.owner,
          "SUCCESS",
          f.native.result,
        ))) &&
    f.moderation === "SETTLED" &&
    f.decision === "ALLOW" &&
    f.requiredSlots.every((s) => {
      const e = f.reads.get(s);
      return (
        !!e &&
        e.state === "SETTLED" &&
        e.response &&
        e.bodyClosed &&
        e.successful &&
        (s !== "SOURCE_GET" || e.bodySeen)
      );
    })
  );
}
/** Adapter-internal admission. Native/session errors deliberately pass through. */
export async function admitProcessingRead(
  ticket: ProcessingReadTicket,
  method: "HEAD" | "GET",
  locator: AttachmentObjectLocator,
): Promise<ProcessingReadObservation> {
  const e = tickets.get(ticket);
  if (
    !e ||
    e.taken ||
    method !== (e.slot === "SOURCE_GET" ? "GET" : "HEAD") ||
    !sameLocator(locator, e.expected.locator)
  )
    return fail();
  e.taken = true;
  try {
    forward(e.scope);
    e.state = "ADMITTING";
    await e.scope.admit(e.slot);
    forward(e.scope);
  } catch (error) {
    e.state = "UNSENT";
    changed(e.scope);
    throw error;
  }
  const o = Object.freeze({}) as ProcessingReadObservation;
  observations.set(o, e);
  return o;
}
export function startProcessingRead(
  observation: ProcessingReadObservation,
): void {
  const e = original(observation);
  if (e.state !== "ADMITTING") return fail();
  try {
    forward(e.scope);
  } catch (error) {
    e.state = "UNSENT";
    changed(e.scope);
    throw error;
  }
  e.state = "STARTED";
}
/** These observers remain live after seal/release; late original responses cannot escape custody. */
export function processingReadResponse(
  observation: ProcessingReadObservation,
  body: unknown,
): void {
  const e = original(observation);
  if (e.state !== "STARTED" || e.sdkDone) return fail();
  e.sdkDone = true;
  e.state = "SETTLED";
  e.response = true;
  if (body !== undefined) {
    e.bodySeen = true;
    e.bodyClosed = false;
    if (body instanceof Readable) {
      if (e.scope.profile === "VIDEO" && e.slot === "SOURCE_GET") {
        const ended = () => { e.bodyEnded = true; changed(e.scope); };
        const failed = () => { e.bodyFailed = true; changed(e.scope); };
        // Registered on the exact original response before consumer iteration.
        // Existing getter state or destroy/close does not supply a past EOF.
        body.once("end", ended); body.once("error", failed);
        body.once("close", () => { body.removeListener("end", ended); body.removeListener("error", failed); });
      }
      if (body.closed) e.bodyClosed = true;
      else
        body.once("close", () => {
          e.bodyClosed = true;
          changed(e.scope);
        });
    }
  }
  changed(e.scope);
}
export function processingReadRejected(
  observation: ProcessingReadObservation,
): void {
  const e = original(observation);
  if (e.state !== "STARTED" || e.sdkDone) return fail();
  e.sdkDone = true;
  e.state = "SETTLED";
  changed(e.scope);
}
export function validateProcessingRead(
  observation: ProcessingReadObservation,
  observed: AttachmentStoredObject,
): void {
  const e = original(observation);
  if (!e.sdkDone || !e.response || !sameReceipt(e.expected, observed))
    return fail();
  e.successful = true;
  changed(e.scope);
}
export function processingReadSignal(
  observation: ProcessingReadObservation,
): AbortSignal {
  return original(observation).scope.signal;
}
export function processingReadExpected(
  observation: ProcessingReadObservation,
): Readonly<AttachmentStoredObject> {
  return original(observation).expected;
}

export function processingReadNotSent(
  observation: ProcessingReadObservation,
): void {
  const e = original(observation);
  if (e.state === "ADMITTING") {
    e.state = "UNSENT";
    changed(e.scope);
  }
}
