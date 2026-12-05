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

it.each([Infinity, "999999999999999"])("rejects raw global deadline %s before any command factory", deadline => {
  const boundary = require("./time-version-admission") as typeof import("./time-version-admission");
  const versions = require("./native-time-observer") as typeof import("./native-time-observer");
  const factories = [jest.spyOn(versions, "createNativeTimeObserver"), jest.spyOn(versions, "createFfmpegVersionObserver"), jest.spyOn(versions, "createFfprobeVersionObserver"), jest.spyOn(native, "createSourceProbeObserver"), jest.spyOn(native, "createSourceDecodeObserver")];
  const original = config(), gate = jest.fn(async () => performance.now() + 100);
  try {
    expect(() => boundary.createVideoSourceChecksAdmission({ owner: {}, channel: {}, signal: new AbortController().signal, deadline: deadline as number,
      configuration: { processorsDirectory: original.processorsDirectory, brokerDirectory: original.brokerDirectory, timeBrokerSha256: original.brokerSha256, ffmpegVersionBrokerSha256: original.brokerSha256, ffprobeVersionBrokerSha256: original.brokerSha256, sourceProbeBrokerSha256: original.brokerSha256, sourceDecodeBrokerSha256: original.brokerSha256, source: original.source, sourceSha256: original.sourceSha256 }, admitBroker: gate, admitCommand: gate })).toThrow("VIDEO_COMMAND_ADMISSION_UNAVAILABLE");
    for (const factory of factories) expect(factory).not.toHaveBeenCalled();
    expect(gate).not.toHaveBeenCalled();
  } finally { for (const factory of factories) factory.mockRestore(); }
});

it('early source timer callbacks retain the same absolute deadline', async () => {
  jest.useFakeTimers(); const timers=jest.spyOn(global,'setTimeout');
  const observer=native.createSourceProbeObserver(config()), invocation=observer.prepare({...options(),deadline:performance.now()+500});
  try {const callback=timers.mock.calls[0][0] as ()=>void;jest.advanceTimersByTime(400);callback();expect(observer.state(invocation)).toBe('ISSUED');jest.advanceTimersByTime(101);const receipt=await observer.observeOriginal(invocation);expect(observer.inspectClosure(invocation,receipt)).toBe('NO_BROKER_DISPATCH');}
  finally {observer.retire(invocation);timers.mockRestore();jest.useRealTimers();}
});

it.each(['enabled','disabled','logger-throws'])('reports one bounded original source failure (%s)',async mode=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const output=jest.spyOn(console,'info').mockImplementation(()=>{if(mode==='logger-throws')throw Error('private logger detail');});jest.useFakeTimers();
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID=mode==='disabled'?'other':'srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';
  const observer=native.createSourceDecodeObserver(config()),invocation=observer.prepare({...options(),deadline:performance.now()+500});jest.advanceTimersByTime(501);
  const receipt=await observer.observeOriginal(invocation);expect(observer.inspectClosure(invocation,receipt)).toBe('NO_BROKER_DISPATCH');await expect(observer.run(invocation)).rejects.toThrow();observer.retire(invocation);
  if(mode==='disabled')expect(output).not.toHaveBeenCalled();else{expect(output).toHaveBeenCalledTimes(1);expect(JSON.parse(output.mock.calls[0][0])).toEqual({kind:'DIAGNOSTIC_NATIVE_SOURCE_FAILURE',command:'SOURCE_DECODE',code:'PROCESSING_TIMEOUT',state:'ISSUED',elapsedMs:expect.any(Number),expired:true,brokerSpawnIntent:false,commandPermitIntent:false,nativeStarted:false});}
 }finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();jest.useRealTimers();}
});
