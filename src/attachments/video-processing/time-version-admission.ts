import { createNativeTimeObserver, NativeTimeClosure, NativeTimeInvocation, NativeTimeObserverConfiguration } from "./native-time-observer";
import { createVideoCommandAdmission, VideoCommandOffer, VideoCommandRequest, VideoCommandTicket } from "./video-command-admission";
export interface TimeVersionAdmissionOptions {
  readonly owner: object;
  readonly channel: object;
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly configuration: NativeTimeObserverConfiguration;
  /** Trusted fresh gates bind the original parent ticket/request to the existing SQL tuple. */
  readonly admitBroker: (ticket: VideoCommandTicket, request: Readonly<VideoCommandRequest>, deadline: number) => Promise<number>;
  readonly admitCommand: (ticket: VideoCommandTicket, request: Readonly<VideoCommandRequest>, deadline: number) => Promise<number>;
}
const unavailable = (): never => { throw Error("VIDEO_COMMAND_ADMISSION_UNAVAILABLE"); };
interface Entry {
  invocation: NativeTimeInvocation;
  original: Promise<NativeTimeClosure>;
  deadline: number;
  request?: Readonly<VideoCommandRequest>;
  foreground?: Promise<Readonly<{ version: string }>>;
}
/** Actual first-command source binding; no worker, remaining-nine-command or publication grant. */
export function createTimeVersionAdmission(input: TimeVersionAdmissionOptions) {
  const keys = ["owner", "channel", "signal", "deadline", "configuration", "admitBroker", "admitCommand"];
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== keys.length) return unavailable();
  const raw: Record<string, unknown> = {};
  for (const key of keys) { const d = Object.getOwnPropertyDescriptor(input, key); if (!d || !d.enumerable || !("value" in d)) return unavailable(); raw[key] = d.value; }
  const { owner, channel, signal, deadline, configuration, admitBroker, admitCommand } = raw as unknown as TimeVersionAdmissionOptions;
  if (typeof admitBroker !== "function" || typeof admitCommand !== "function") return unavailable();
  const observer = createNativeTimeObserver(configuration);
  const entries = new WeakMap<VideoCommandTicket, Entry>();
  let current: Entry | undefined, offered = false;
  const entry = (ticket: VideoCommandTicket): Entry => { const value = entries.get(ticket); return value || unavailable(); };
  const protocol = createVideoCommandAdmission({
    owner, channel, signal, deadline,
    observeOriginalClose(ticket) {
      const commandDeadline = Math.min(deadline, performance.now() + 1000);
      const gate = (callback: TimeVersionAdmissionOptions["admitBroker"]) => {
        const value = entry(ticket);
        if (!value.request) return unavailable();
        return callback(ticket, value.request, value.deadline);
      };
      const invocation = observer.prepare({ signal, deadline: commandDeadline,
        admitBroker: () => gate(admitBroker), admitCommand: () => gate(admitCommand) });
      const original = observer.observeOriginal(invocation);
      current = { invocation, original, deadline: commandDeadline };
      entries.set(ticket, current);
      return original;
    },
    inspectOriginalClose(ticket, receipt) { return observer.inspectClosure(entry(ticket).invocation, receipt as NativeTimeClosure); },
    async admit(ticket, request) {
      const value = entry(ticket);
      if (request.kind !== "TIME_VERSION" || request.sequence !== 0 || value.request) return unavailable();
      value.request = request;
      // Protocol bookkeeping is not a processing grant. Both real gates run inside the original observer.
      return value.deadline;
    },
    sendPermit(ticket, permit) {
      const value = entry(ticket);
      if (!value.request || permit.kind !== value.request.kind || permit.sequence !== value.request.sequence || permit.nonce !== value.request.nonce || permit.deadline !== value.deadline || value.foreground) return unavailable();
      value.foreground = observer.run(value.invocation);
      void value.foreground.catch(() => { seal(); });
    },
  });
  function seal() { protocol.seal(); if (current) observer.retire(current.invocation); return protocol.state; }
  return Object.freeze({
    get state() { return protocol.state; },
    offerTime(): Readonly<VideoCommandOffer> { if (offered) return unavailable(); offered = true; return protocol.offerNext(); },
    async request(requestChannel: object, value: unknown): Promise<void> { try { await protocol.request(requestChannel, value); } catch (e) { seal(); throw e; } },
    result(ticket: VideoCommandTicket): Promise<Readonly<{ version: string }>> { return entry(ticket).foreground || Promise.reject(Error("VIDEO_COMMAND_ADMISSION_UNAVAILABLE")); },
    observeOriginal(ticket: VideoCommandTicket): Promise<NativeTimeClosure> { return entry(ticket).original; },
    inspectClosure(ticket: VideoCommandTicket, receipt: NativeTimeClosure) { return observer.inspectClosure(entry(ticket).invocation, receipt); },
    hasUnsettled(ticket: VideoCommandTicket) { return observer.hasUnsettled(entry(ticket).invocation); },
    seal,
  });
}
