import { resolve } from "node:path";
import * as native from "./native-time-observer";
import * as boundary from "./time-version-admission";
const create = (input: any): any => (boundary as any).createVideoVersionAdmission(input);
const options = () => ({ owner: {}, channel: {}, signal: new AbortController().signal, deadline: performance.now() + 500,
  configuration: { processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/brokers"), timeBrokerSha256: "a".repeat(64), ffmpegVersionBrokerSha256: "b".repeat(64), ffprobeVersionBrokerSha256: "c".repeat(64) },
  admitBroker: jest.fn(async () => performance.now() + 100), admitCommand: jest.fn(async () => performance.now() + 100) });
it("exports an actual fixed three-version binding", () => expect(typeof (boundary as any).createVideoVersionAdmission).toBe("function"));
it("retires an unused first original without offering a second version", async () => {
  const input = options(), manager = create(input), offer = manager.offerNextVersion();
  expect(offer.request).toMatchObject({ kind: "TIME_VERSION", sequence: 0 });
  expect(() => manager.offerNextVersion()).toThrow();
  manager.seal(); const receipt = await manager.observeOriginal(offer.ticket);
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(manager.hasUnsettled(offer.ticket)).toBe(false);
  expect(manager.state).toBe("SEALED_CLOSED"); expect(manager.versionsComplete).toBe(false);
  expect(() => manager.offerNextVersion()).toThrow(); expect(input.admitBroker).not.toHaveBeenCalled();
});
it("rejects copied tickets and foreign original receipts across sequences", async () => {
  const first = create(options()), second = create(options()), a = first.offerNextVersion(), b = second.offerNextVersion();
  first.seal(); second.seal(); const receipt = await first.observeOriginal(a.ticket);
  expect(() => first.hasUnsettled({ ...a.ticket })).toThrow();
  expect(() => second.inspectClosure(b.ticket, receipt)).toThrow();
});
it("rejects startup pin accessors without invoking them", () => {
  const input = options(); let calls = 0;
  Object.defineProperty(input.configuration, "ffmpegVersionBrokerSha256", { enumerable: true, get() { calls++; return "b".repeat(64); } });
  expect(() => create(input)).toThrow(); expect(calls).toBe(0);
});

function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise, resolve, reject }; }
// Synthetic observer outcomes exercise composition ordering only; actual Linux tests prove OS facts.
function syntheticObserver() {
  const foreground = deferred<any>(), original = deferred<any>(), receipts = new WeakMap<object, string>();
  let invocation: object, started = false, closed = false;
  const close = (kind = "COMMAND_CLOSED") => { if (!closed) { closed = true; const receipt = Object.freeze({}); receipts.set(receipt, kind); original.resolve(receipt); } };
  const port = {
    prepare: jest.fn((_options: { deadline: number }) => { invocation = Object.freeze({}); return invocation; }),
    run: jest.fn(() => { started = true; return foreground.promise; }),
    retire: () => { foreground.reject(Error("PROCESSING_CANCELLED")); if (!started) close("NO_BROKER_DISPATCH"); },
    observeOriginal: () => original.promise,
    inspectClosure: (value: object, receipt: object) => { if (value !== invocation || !receipts.has(receipt)) throw Error("FOREIGN"); return receipts.get(receipt); },
    scratchObservation:()=>Object.freeze({nativeBytes:1024,timeBytes:0,sourceBytes:0,outputCapBytes:0,metricCapBytes:0}),
    resourceObservation:():Readonly<{selfPeakBytes:number;rootPeakBytes:number}>=>Object.freeze({selfPeakBytes:1024,rootPeakBytes:2048}),
    hasUnsettled: () => !closed,
    state: () => closed ? "CLOSED" : "ISSUED",
  };
  return { port, close, succeed: () => foreground.resolve(Object.freeze({ version: "synthetic version" })), fail: () => foreground.reject(Error("PROCESSING_TIMEOUT")) };
}
function syntheticSequence(budgetMs=500) {
  const ports = [syntheticObserver(), syntheticObserver(), syntheticObserver()];
  jest.spyOn(native, "createNativeTimeObserver").mockReturnValue(ports[0].port as any);
  jest.spyOn(native, "createFfmpegVersionObserver").mockReturnValue(ports[1].port as any);
  jest.spyOn(native, "createFfprobeVersionObserver").mockReturnValue(ports[2].port as any);
  const input = options(); input.deadline=performance.now()+budgetMs; const manager = create(input);
  return { ports, input, manager };
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });
it("holds an actual-closure-shaped synthetic receipt until the original foreground outcome settles", async () => {
  const f = syntheticSequence(), offer = f.manager.offerNextVersion();
  await f.manager.request(f.input.channel, offer.request);
  f.ports[0].close(); await tick();
  expect(f.manager.hasUnsettled(offer.ticket)).toBe(true); expect(() => f.manager.offerNextVersion()).toThrow();
  f.ports[0].fail(); await expect(f.manager.result(offer.ticket)).rejects.toThrow("PROCESSING_TIMEOUT");
  const receipt = await f.manager.observeOriginal(offer.ticket);
  expect(f.manager.inspectClosure(offer.ticket, receipt)).toBe("COMMAND_CLOSED");
  expect(f.manager.state).toBe("SEALED_CLOSED"); expect(() => f.manager.offerNextVersion()).toThrow();
  expect(f.ports[1].port.prepare).not.toHaveBeenCalled();
});
it("offers exactly three ordered versions only after both success and owned original closure", async () => {
  const f = syntheticSequence(); const nonces = new Set<string>();
  for (const [sequence, kind] of ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION"].entries()) {
    const offer = f.manager.offerNextVersion(); expect(offer.request).toMatchObject({ kind, sequence });
    expect(nonces.has(offer.request.nonce)).toBe(false); nonces.add(offer.request.nonce);
    await f.manager.request(f.input.channel, offer.request);
    f.ports[sequence].succeed(); await f.manager.result(offer.ticket); expect(() => f.manager.offerNextVersion()).toThrow();
    f.ports[sequence].close(); await f.manager.observeOriginal(offer.ticket);
    expect(f.manager.versionsComplete).toBe(sequence === 2);
  }
  expect(f.manager.state).toBe("PROTOCOL_OPEN"); expect(() => f.manager.offerNextVersion()).toThrow();
});
it("a denied second version seals without preparing its successor", async () => {
  const f = syntheticSequence(), first = f.manager.offerNextVersion();
  await f.manager.request(f.input.channel, first.request); f.ports[0].succeed(); f.ports[0].close();
  await f.manager.result(first.ticket); await f.manager.observeOriginal(first.ticket);
  const second = f.manager.offerNextVersion(); await f.manager.request(f.input.channel, second.request);
  f.ports[1].fail(); f.ports[1].close("NO_COMMAND_FORK");
  await expect(f.manager.result(second.ticket)).rejects.toThrow(); await f.manager.observeOriginal(second.ticket);
  expect(f.manager.versionsComplete).toBe(false); expect(f.manager.state).toBe("SEALED_CLOSED");
  expect(() => f.manager.offerNextVersion()).toThrow(); expect(f.ports[2].port.prepare).not.toHaveBeenCalled();
});
it("rejects a replay while retaining the same original execution and retirement", async () => {
  const f = syntheticSequence(), offer = f.manager.offerNextVersion(); await f.manager.request(f.input.channel, offer.request);
  await expect(f.manager.request(f.input.channel, offer.request)).rejects.toThrow();
  expect(f.ports[0].port.run).toHaveBeenCalledTimes(1); expect(f.manager.hasUnsettled(offer.ticket)).toBe(true);
  await expect(f.manager.result(offer.ticket)).rejects.toThrow(); f.ports[0].close(); await f.manager.observeOriginal(offer.ticket);
  expect(f.manager.state).toBe("SEALED_CLOSED"); expect(() => f.manager.offerNextVersion()).toThrow();
});
it("never renews the overall 15 second deadline between version commands", async () => {
  jest.useFakeTimers(); const ports = [syntheticObserver(), syntheticObserver(), syntheticObserver()];
  jest.spyOn(native, "createNativeTimeObserver").mockReturnValue(ports[0].port as any);
  jest.spyOn(native, "createFfmpegVersionObserver").mockReturnValue(ports[1].port as any);
  jest.spyOn(native, "createFfprobeVersionObserver").mockReturnValue(ports[2].port as any);
  const input = { ...options(), deadline: performance.now() + 60000 }, manager = create(input), offer = manager.offerNextVersion();
  await manager.request(input.channel, offer.request); ports[0].succeed(); ports[0].close(); await manager.result(offer.ticket); await manager.observeOriginal(offer.ticket);
  jest.advanceTimersByTime(15001); expect(() => manager.offerNextVersion()).toThrow(); expect(ports[1].port.prepare).not.toHaveBeenCalled();
});

it("cancels an unused real original without creating any next invocation", async () => {
  const controller = new AbortController(), input = { ...options(), signal: controller.signal }, manager = create(input), offer = manager.offerNextVersion();
  controller.abort(); const receipt = await manager.observeOriginal(offer.ticket);
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH"); expect(manager.hasUnsettled(offer.ticket)).toBe(false);
  expect(manager.state).toBe("SEALED_CLOSED"); expect(() => manager.offerNextVersion()).toThrow(); expect(input.admitBroker).not.toHaveBeenCalled();
});

it("consumes only original receipt metrics and refuses the next invocation on observed resource excess",async()=>{const f=syntheticSequence(),offer=f.manager.offerNextVersion();f.ports[0].port.resourceObservation=()=>({selfPeakBytes:201326592,rootPeakBytes:1});await f.manager.request(f.input.channel,offer.request);f.ports[0].succeed();f.ports[0].close();await f.manager.result(offer.ticket);await f.manager.observeOriginal(offer.ticket);expect(()=>f.manager.offerNextVersion()).toThrow();expect(f.ports[1].port.prepare).not.toHaveBeenCalled();expect(f.manager.resourceSnapshot()).toEqual({closedCommands:0,maximumCommandBytes:0,maximumScratchReservationBytes:1024});});
it("records detached original command resources before exposing the next offer",async()=>{const f=syntheticSequence(),offer=f.manager.offerNextVersion();await f.manager.request(f.input.channel,offer.request);f.ports[0].succeed();f.ports[0].close();await f.manager.result(offer.ticket);await f.manager.observeOriginal(offer.ticket);expect(f.manager.resourceSnapshot()).toEqual({closedCommands:1,maximumCommandBytes:3072,maximumScratchReservationBytes:1024});expect(Object.isFrozen(f.manager.resourceSnapshot())).toBe(true);f.manager.seal();});

it('version prefix preparation retains the original remaining whole-job deadline',async()=>{
 const f=syntheticSequence(5000),offer=f.manager.offerNextVersion();
 try{expect(f.ports[0].port.prepare.mock.calls[0][0].deadline).toBe(f.input.deadline);}finally{f.manager.seal();await f.manager.observeOriginal(offer.ticket);}
});
