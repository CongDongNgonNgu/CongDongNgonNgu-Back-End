import { Readable } from "node:stream";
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
  | "NORMALIZED_PUBLICATION_HEAD";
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
  successful: boolean;
  expected: Readonly<AttachmentStoredObject>;
}
interface Facts {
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
  kind: "source" | "normalized",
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
    value.sizeBytes > 65536 ||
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
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options))
  )
    return fail();
  const names = ["owner", "source", "deadline", "signal", "admit"];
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
  const abort = new AbortController();
  const f = {
    owner: own.owner,
    source: receipt(own.source as AttachmentStoredObject, "source"),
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
      if (!slots.includes(slot) || f.sealed || f.released) return fail();
      if (f.reads.has(slot)) return fail();
      const expected =
        slot === "NORMALIZED_PUBLICATION_HEAD" ? f.normalized : f.source;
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
    ) => {
      forward(f);
      if (
        f.normalized ||
        claim.manifest.locator.kind !== "normalized" ||
        claim.attachmentId !== f.source.locator.attachmentId ||
        claim.manifest.locator.attachmentId !== claim.attachmentId ||
        claim.objectId !== claim.manifest.locator.objectId ||
        handle.id !== claim.supervisionId ||
        originalPutState(handle) !== "SETTLED" ||
        !verifyPutLocalClosure(claim, handle, closure)
      )
        return fail();
      const observed = originalPutReceipt(handle);
      if (
        !observed ||
        !sameLocator(observed.locator, claim.manifest.locator) ||
        observed.sha256 !== claim.manifest.sha256 ||
        observed.sizeBytes !== claim.manifest.sizeBytes
      )
        return fail();
      f.normalized = receipt(observed, "normalized");
    },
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
    seal: (localClosed: () => Promise<void>) => {
      if (f.quiet) return f.quiet;
      if (typeof localClosed !== "function")
        return Promise.reject(new AttachmentStorageError("CONFLICT"));
      f.sealed = true;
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
    },
    release: () => {
      f.released = true;
      f.sealed = true;
      abort.abort();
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
      ["UNUSED", "UNSENT"].includes(f.moderation) &&
      [...f.reads.values()].every((e) => ["UNUSED", "UNSENT"].includes(e.state))
    );
  if (purpose !== "SUCCESS") return false;
  return (
    !!f.normalized &&
    f.moderation === "SETTLED" &&
    f.decision === "ALLOW" &&
    slots.every((s) => {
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
