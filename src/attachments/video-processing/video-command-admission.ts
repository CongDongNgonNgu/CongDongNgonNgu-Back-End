import { randomBytes } from "node:crypto";
export const VIDEO_COMMAND_KINDS = Object.freeze([
  "TIME_VERSION",
  "FFMPEG_VERSION",
  "FFPROBE_VERSION",
  "SOURCE_PROBE",
  "SOURCE_DECODE",
  "NORMALIZE",
  "OUTPUT_PROBE",
  "OUTPUT_DECODE",
  "THUMBNAIL",
  "THUMBNAIL_DECODE",
] as const);
export type VideoCommandKind = (typeof VIDEO_COMMAND_KINDS)[number];
export type VideoCommandProtocolState =
  "PROTOCOL_OPEN" | "PROTOCOL_COMPLETE" | "SEALED_PENDING" | "SEALED_CLOSED";
declare const originalTicket: unique symbol;
export interface VideoCommandTicket {
  readonly [originalTicket]: true;
}
export interface VideoCommandRequest {
  readonly kind: VideoCommandKind;
  readonly sequence: number;
  readonly nonce: string;
}
export interface VideoCommandOffer {
  readonly ticket: VideoCommandTicket;
  readonly request: Readonly<VideoCommandRequest>;
}
export interface VideoCommandPermit extends VideoCommandRequest {
  readonly deadline: number;
}
export type VideoCommandOriginalKind = "COMMAND_CLOSED" | "NO_COMMAND_FORK" | "NO_BROKER_DISPATCH";
export interface VideoCommandAdmissionOptions {
  readonly owner: object;
  readonly channel: object;
  readonly signal: AbortSignal;
  readonly deadline: number;
  /** Trusted native/SQL gate; never a worker-supplied callback. */
  readonly admit: (
    ticket: VideoCommandTicket,
    request: Readonly<VideoCommandRequest>,
  ) => Promise<number>;
  /** Synchronous original-channel submission only, never delivery/STARTED proof. */
  readonly sendPermit: (
    ticket: VideoCommandTicket,
    permit: Readonly<VideoCommandPermit>,
  ) => void;
  /** Future trusted ORIGINAL observer, not an IPC completion message or OS attestation here. */
  readonly observeOriginalClose: (ticket: VideoCommandTicket) => Promise<unknown>;
  /** Trusted owner-bound inspection of the actual original receipt, never worker IPC. */
  readonly inspectOriginalClose: (ticket: VideoCommandTicket, receipt: unknown) => VideoCommandOriginalKind;
}
export interface VideoCommandAdmission {
  readonly state: VideoCommandProtocolState;
  offerNext(): Readonly<VideoCommandOffer>;
  request(channel: object, value: unknown): Promise<void>;
  seal(): VideoCommandProtocolState;
}
const owners = new WeakSet<object>();
const unavailable = (): never => {
  throw Error("VIDEO_COMMAND_ADMISSION_UNAVAILABLE");
};
function record(
  value: unknown,
  names: readonly string[],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== names.length
  )
    return unavailable();
  const out: Record<string, unknown> = {};
  for (const key of names) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !d.enumerable || !("value" in d)) return unavailable();
    out[key] = d.value;
  }
  return out;
}
interface Current {
  offer: Readonly<VideoCommandOffer>;
  consumed: boolean;
  gatePending: boolean;
  observerPending: boolean;
  closeKnown: boolean;
  commandClosed: boolean;
  observerUncertain: boolean;
  sendUncertain: boolean;
  sendIntent: boolean;
  sendReturned: boolean;
}
/** Finite protocol bookkeeping ONLY. No worker/process/SQL/provider wiring.
 * A trusted future original observer is a composition boundary, not independent
 * proof of OS closure. Neither permits nor PROTOCOL_COMPLETE attest native
 * STARTED, quiescence, processing SUCCESS or authorization to publish output. */
export function createVideoCommandAdmission(
  input: VideoCommandAdmissionOptions,
): VideoCommandAdmission {
  const own = record(input, [
    "owner",
    "channel",
    "signal",
    "deadline",
    "admit",
    "sendPermit",
    "observeOriginalClose",
    "inspectOriginalClose",
  ]);
  const {
    owner,
    channel,
    signal,
    deadline,
    admit,
    sendPermit,
    observeOriginalClose,
    inspectOriginalClose,
  } = own;
  if (
    !owner ||
    typeof owner !== "object" ||
    !channel ||
    typeof channel !== "object" ||
    !(signal instanceof AbortSignal) ||
    signal.aborted ||
    typeof deadline !== "number" ||
    !Number.isFinite(deadline) ||
    deadline <= performance.now() ||
    typeof admit !== "function" ||
    typeof sendPermit !== "function" ||
    typeof observeOriginalClose !== "function" ||
    typeof inspectOriginalClose !== "function" ||
    owners.has(owner)
  )
    return unavailable();
  owners.add(owner);
  let sealed = false,
    index = 0,
    current: Current | undefined;
  const state = (): VideoCommandProtocolState =>
    sealed
      ? current &&
        (current.gatePending ||
          current.observerPending ||
          current.observerUncertain ||
          current.sendUncertain)
        ? "SEALED_PENDING"
        : "SEALED_CLOSED"
      : index === VIDEO_COMMAND_KINDS.length
        ? "PROTOCOL_COMPLETE"
        : "PROTOCOL_OPEN";
  const seal = () => {
    sealed = true;
    signal.removeEventListener("abort", stop);
    return state();
  };
  const stop = () => {
    seal();
  };
  signal.addEventListener("abort", stop, { once: true });
  const live = () => {
    if (sealed || signal.aborted || performance.now() >= deadline) {
      seal();
      return unavailable();
    }
  };
  const advance = (entry: Current) => {
    // Late original closure remains recorded, but cannot complete an expired protocol.
    if (!sealed && (signal.aborted || performance.now() >= deadline)) seal();
    if (
      !sealed &&
      current === entry &&
      !entry.gatePending &&
      entry.sendReturned &&
      entry.closeKnown &&
      entry.commandClosed
    ) {
      current = undefined;
      index++;
      if (index === VIDEO_COMMAND_KINDS.length)
        signal.removeEventListener("abort", stop);
    }
  };
  const manager: VideoCommandAdmission = {
    get state() {
      if (
        !sealed &&
        index < VIDEO_COMMAND_KINDS.length &&
        (signal.aborted || performance.now() >= deadline)
      )
        seal();
      return state();
    },
    seal,
    offerNext() {
      live();
      if (current || index >= VIDEO_COMMAND_KINDS.length) return unavailable();
      const ticket = Object.freeze({}) as VideoCommandTicket,
        request = Object.freeze({
          kind: VIDEO_COMMAND_KINDS[index],
          sequence: index,
          nonce: randomBytes(32).toString("hex"),
        });
      const entry: Current = {
        offer: Object.freeze({ ticket, request }),
        consumed: false,
        gatePending: false,
        observerPending: true,
        closeKnown: false,
        commandClosed: false,
        observerUncertain: false,
        sendUncertain: false,
        sendIntent: false,
        sendReturned: false,
      };
      current = entry;
      try {
        // Attach the one original observer before any admission await or send.
        const observed: unknown = observeOriginalClose(ticket);
        if (!(observed instanceof Promise)) return unavailable();
        void observed.then(
          (receipt: unknown) => {
            entry.observerPending = false;
            let kind: unknown;
            try { kind = inspectOriginalClose(ticket, receipt); } catch { /* Invalid capability stays uncertain. */ }
            if (!["COMMAND_CLOSED", "NO_COMMAND_FORK", "NO_BROKER_DISPATCH"].includes(kind as string)) {
              entry.observerUncertain = true;
              seal();
              return;
            }
            entry.closeKnown = true;
            entry.sendUncertain = false;
            entry.commandClosed = kind === "COMMAND_CLOSED";
            if (!entry.commandClosed) { seal(); return; }
            if (!entry.sendIntent) {
              entry.observerUncertain = true;
              seal();
              return;
            }
            // A late original close settles submission uncertainty, never reopens dispatch.
            entry.sendUncertain = false;
            advance(entry);
          },
          () => {
            entry.observerPending = false;
            entry.observerUncertain = true;
            seal();
          },
        );
      } catch {
        entry.observerPending = false;
        entry.observerUncertain = true;
        seal();
        return unavailable();
      }
      return entry.offer;
    },
    async request(requestChannel, value) {
      let entry: Current | undefined;
      try {
        live();
        entry = current;
        const raw = record(value, ["kind", "sequence", "nonce"]);
        if (
          requestChannel !== channel ||
          !entry ||
          entry.consumed ||
          raw.kind !== entry.offer.request.kind ||
          raw.sequence !== entry.offer.request.sequence ||
          raw.nonce !== entry.offer.request.nonce
        )
          return unavailable();
        entry.consumed = true;
        entry.gatePending = true;
        try {
          const gateLimit: unknown = await admit(
            entry.offer.ticket,
            entry.offer.request,
          );
          live();
          if (
            typeof gateLimit !== "number" ||
            !Number.isFinite(gateLimit) ||
            gateLimit > deadline ||
            performance.now() >= gateLimit
          )
            return unavailable();
          const permit = Object.freeze({
            ...entry.offer.request,
            deadline: gateLimit,
          });
          // No await between final restrictive checks, MAYBE marker and original send.
          live();
          if (performance.now() >= gateLimit) return unavailable();
          entry.sendIntent = true;
          const returned: unknown = sendPermit(entry.offer.ticket, permit);
          if (returned !== undefined) {
            if (returned instanceof Promise) void returned.catch(() => {});
            return unavailable();
          }
          entry.sendReturned = true;
          live();
          if (performance.now() >= gateLimit) return unavailable();
        } finally {
          entry.gatePending = false;
          advance(entry);
        }
      } catch {
        if (entry?.sendIntent && !entry.sendReturned)
          entry.sendUncertain = !entry.closeKnown;
        seal();
        return unavailable();
      }
    },
  };
  return Object.freeze(manager);
}
