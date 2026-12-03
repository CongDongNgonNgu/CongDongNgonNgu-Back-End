import { Readable } from "node:stream";
declare const ticketBrand: unique symbol;
export type ReadTransferTicket = Readonly<{ [ticketBrand]: true }>;
interface Facts {
  signal: AbortSignal;
  admit: () => Promise<void>;
  validate: (value: unknown) => void;
  validated: boolean;
  used: boolean;
  admitted: boolean;
  started: boolean;
  settled: boolean;
  body?: Readable;
  bodyClosed: boolean;
  unknownBody: boolean;
  responseSeen: boolean;
  resolve: () => void;
  abort: () => void;
}
const facts = new WeakMap<object, Facts>();
const fail = (): never => {
  throw Error("ATTACHMENT_READ_OBSERVATION");
};
const original = (ticket: ReadTransferTicket) => facts.get(ticket) ?? fail();
function quiet(f: Facts) {
  if (f.settled && !f.unknownBody && (!f.body || f.bodyClosed)) {
    f.signal.removeEventListener("abort", f.abort);
    f.resolve();
  }
}
/** Internal generic send/body custody only; admission belongs to the original caller. */
export function createReadTransferObservation(
  signal: AbortSignal,
  admit: () => Promise<void>,
  validate: (value: unknown) => void = () => {},
) {
  const ticket = Object.freeze({}) as ReadTransferTicket;
  let resolve!: () => void;
  const closed = new Promise<void>((r) => (resolve = r));
  const f: Facts = {
    signal,
    admit,
    validate,
    validated: false,
    used: false,
    admitted: false,
    started: false,
    settled: false,
    bodyClosed: false,
    unknownBody: false,
    responseSeen: false,
    resolve,
    abort: () => f.body?.destroy(),
  };
  facts.set(ticket, f);
  signal.addEventListener("abort", f.abort, { once: true });
  return Object.freeze({ ticket, closed });
}
export async function admitReadTransfer(ticket: ReadTransferTicket) {
  const f = original(ticket);
  if (f.used) return fail();
  f.used = true;
  try {
    if (f.signal.aborted) return fail();
    await f.admit();
    if (f.signal.aborted) return fail();
    f.admitted = true;
    return f.signal;
  } catch (error) {
    f.settled = true;
    quiet(f);
    throw error;
  }
}
export function startReadTransfer(ticket: ReadTransferTicket) {
  const f = original(ticket);
  if (!f.admitted || f.started || f.settled || f.signal.aborted) return fail();
  f.started = true;
}
export function settleReadTransfer(ticket: ReadTransferTicket) {
  const f = original(ticket);
  f.settled = true;
  quiet(f);
}
export function readTransferBody(ticket: ReadTransferTicket, body: unknown) {
  const f = original(ticket);
  if (!f.started || f.responseSeen) return fail();
  f.responseSeen = true;
  if (!(body instanceof Readable)) {
    if (body !== undefined) f.unknownBody = true;
    return;
  }
  f.body = body;
  body.on("error", () => {});
  body.once("close", () => {
    f.bodyClosed = true;
    quiet(f);
  });
  if (body.closed) f.bodyClosed = true;
  if (f.signal.aborted) body.destroy();
  quiet(f);
}

export function validateReadTransfer(
  ticket: ReadTransferTicket,
  value: unknown,
) {
  const f = original(ticket);
  if (!f.started || !f.settled || f.validated || f.signal.aborted)
    return fail();
  f.validate(value);
  f.validated = true;
}
