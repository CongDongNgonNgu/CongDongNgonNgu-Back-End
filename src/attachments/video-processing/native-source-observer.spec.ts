import { resolve } from "node:path";
import { createHash } from "node:crypto";
import * as native from "./native-source-observer";
import { syntheticMp4 } from "../video/synthetic-fixtures";
const source = () => Buffer.from(syntheticMp4.videoOnly.base64, "base64");
const config = () => { const bytes = source(); return { processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/brokers"), brokerSha256: "a".repeat(64), source: bytes, sourceSha256: createHash("sha256").update(bytes).digest("hex") }; };
const options = () => ({ signal: new AbortController().signal, deadline: performance.now() + 1000, admitBroker: jest.fn(async () => performance.now() + 500), admitCommand: jest.fn(async () => performance.now() + 500) });
it.each(["createSourceProbeObserver", "createSourceDecodeObserver"])("owns unused original %s without any native dispatch", async name => {
  const create = (native as any)[name]; expect(typeof create).toBe("function");
  const observer = create(config()), preparation = options(), invocation = observer.prepare(preparation);
  observer.retire(invocation); const receipt = await observer.observeOriginal(invocation);
  expect(observer.inspectClosure(invocation, receipt)).toBe("NO_BROKER_DISPATCH"); expect(observer.hasUnsettled(invocation)).toBe(false);
  expect(preparation.admitBroker).not.toHaveBeenCalled(); expect(preparation.admitCommand).not.toHaveBeenCalled();
  await expect(observer.run(invocation)).rejects.toThrow();
});
it("captures validated source bytes and rejects mismatched provenance before any I/O", () => {
  const create = (native as any).createSourceProbeObserver; expect(typeof create).toBe("function");
  expect(() => create({ ...config(), sourceSha256: "b".repeat(64) })).toThrow();
  expect(() => create({ ...config(), source: Buffer.alloc(3145729) })).toThrow();
  let reads = 0; const raw = config(); Object.defineProperty(raw, "source", { enumerable: true, get() { reads++; return source(); } });
  expect(() => create(raw)).toThrow(); expect(reads).toBe(0);
});

it("rejects foreign and copied source invocation/closure capabilities", async () => {
  const create = (native as any).createSourceProbeObserver, first = create(config()), second = create(config()), a = first.prepare(options()), b = second.prepare(options());
  expect(() => second.retire(a)).toThrow(); expect(() => first.retire({ ...a })).toThrow();
  first.retire(a); second.retire(b); const receipt = await first.observeOriginal(a);
  expect(() => first.inspectClosure(a, { ...receipt })).toThrow(); expect(() => second.inspectClosure(b, receipt)).toThrow();
});
it("expires an unused original source invocation without any replacement or renewed deadline", async () => {
  jest.useFakeTimers(); try {
    const observer = (native as any).createSourceDecodeObserver(config()), preparation = options(), invocation = observer.prepare(preparation);
    jest.advanceTimersByTime(1001); const receipt = await observer.observeOriginal(invocation);
    expect(observer.inspectClosure(invocation, receipt)).toBe("NO_BROKER_DISPATCH"); expect(preparation.admitBroker).not.toHaveBeenCalled();
    await expect(observer.run(invocation)).rejects.toThrow();
  } finally { jest.useRealTimers(); }
});
it.each(["source", "brokerSha256", "sourceSha256"])("rejects a startup accessor %s without executing it", name => {
  const raw = config(); let calls = 0; Object.defineProperty(raw, name, { enumerable: true, get() { calls++; return "a".repeat(64); } });
  expect(() => (native as any).createSourceDecodeObserver(raw)).toThrow(); expect(calls).toBe(0);
});
it("rejects actual untrusted invalid source framing before any preparation can run", () => {
  const bytes = Buffer.from("not-an-mp4"); expect(() => (native as any).createSourceProbeObserver({ ...config(), source: bytes, sourceSha256: createHash("sha256").update(bytes).digest("hex") })).toThrow();
});
it("has a genuine no-dispatch receipt on actual unsupported host/missing artifact failure", async () => {
  const observer = (native as any).createSourceProbeObserver(config()), preparation = options(), invocation = observer.prepare(preparation);
  await expect(observer.run(invocation)).rejects.toThrow(); const receipt = await observer.observeOriginal(invocation);
  expect(observer.inspectClosure(invocation, receipt)).toBe("NO_BROKER_DISPATCH"); expect(preparation.admitBroker).not.toHaveBeenCalled(); expect(preparation.admitCommand).not.toHaveBeenCalled();
});
