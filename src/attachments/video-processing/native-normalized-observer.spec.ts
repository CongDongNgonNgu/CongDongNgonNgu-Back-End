import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import * as mp4 from "../video/mp4";
import * as native from "./native-source-observer";
import * as sequence from "./time-version-admission";
import { syntheticMp4 } from "../video/synthetic-fixtures";
const crypto = require("node:crypto") as typeof import("node:crypto");
const config = () => { const source = Buffer.from(syntheticMp4.videoOnly.base64, "base64"); return { processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/brokers"), normalizeBrokerSha256: "a".repeat(64), normalizeAudioBrokerSha256: "b".repeat(64), source, sourceSha256: createHash("sha256").update(source).digest("hex") }; };
const options = () => ({ signal: new AbortController().signal, deadline: performance.now() + 1000, admitBroker: jest.fn(async () => performance.now() + 500), admitCommand: jest.fn(async () => performance.now() + 500) });
it("exports actual fixed normalize and owner-bound output observer factories", () => { for (const name of ["createNormalizeObserver", "createOutputProbeObserver", "createOutputDecodeObserver"]) expect(typeof (native as any)[name]).toBe("function"); expect(typeof (sequence as any).createVideoNormalizedChecksAdmission).toBe("function"); });
it("retires an unused real normalize invocation without either native gate", async () => { const create = (native as any).createNormalizeObserver; expect(typeof create).toBe("function"); const observer = create(config()), preparation = options(), invocation = observer.prepare(preparation); observer.retire(invocation); const receipt = await observer.observeOriginal(invocation); expect(observer.inspectClosure(invocation, receipt)).toBe("NO_BROKER_DISPATCH"); expect(observer.hasUnsettled(invocation)).toBe(false); expect(preparation.admitBroker).not.toHaveBeenCalled(); expect(preparation.admitCommand).not.toHaveBeenCalled(); });
it("rejects caller-generated normalized bytes or copied result declarations as forwarding authority", () => { for (const name of ["createOutputProbeObserver", "createOutputDecodeObserver"]) { const create = (native as any)[name]; expect(typeof create).toBe("function"); const c = config(); expect(() => create({ processorsDirectory: c.processorsDirectory, brokerDirectory: c.brokerDirectory, brokerSha256: "a".repeat(64), normalization: { normalized: c.source, normalizedSha256: c.sourceSha256, normalizedBytes: c.source.length } })).toThrow(); } });

it.each(["normalizeBrokerSha256", "normalizeAudioBrokerSha256", "source"])("rejects normalize startup accessor %s without reading it", key => { const raw = config(); let reads = 0; Object.defineProperty(raw, key, { enumerable: true, get() { reads++; return "a".repeat(64); } }); expect(() => (native as any).createNormalizeObserver(raw)).toThrow(); expect(reads).toBe(0); });
it("rejects source provenance mismatch before either normalize audio branch", () => { expect(() => (native as any).createNormalizeObserver({ ...config(), sourceSha256: "f".repeat(64) })).toThrow(); });
it.each([NaN, Infinity, "100"])("rejects original eight-stage deadline %s before artifact preparation", deadline => { const c = config(), o = options(); expect(() => (sequence as any).createVideoNormalizedChecksAdmission({ owner: {}, channel: {}, ...o, deadline, configuration: { processorsDirectory: c.processorsDirectory, brokerDirectory: c.brokerDirectory, timeBrokerSha256: "a".repeat(64), ffmpegVersionBrokerSha256: "b".repeat(64), ffprobeVersionBrokerSha256: "c".repeat(64), sourceProbeBrokerSha256: "d".repeat(64), sourceDecodeBrokerSha256: "e".repeat(64), source: c.source, sourceSha256: c.sourceSha256, normalizeBrokerSha256: "f".repeat(64), normalizeAudioBrokerSha256: "1".repeat(64), outputProbeBrokerSha256: "2".repeat(64), outputDecodeBrokerSha256: "3".repeat(64) } })).toThrow(); expect(o.admitBroker).not.toHaveBeenCalled(); });

// Call-through measurements exclude fixture decoding/config hashing and keep the real parser.
it("owns, hashes and structurally parses normalize input once", () => {
  const c = config(), expected = Buffer.from(c.source);
  const copies = jest.spyOn(Buffer, "from"), hashes = jest.spyOn(crypto, "createHash"), parses = jest.spyOn(mp4, "validateMp4Structure");
  try {
    native.createNormalizeObserver(c);
    const sourceCopies = copies.mock.calls.flatMap((args, i) => Buffer.isBuffer(args[0]) && args[0].length === expected.length ? [copies.mock.results[i].value as Buffer] : []);
    expect({ copies: sourceCopies.length, hashes: hashes.mock.calls.filter(args => args[0] === "sha256").length, parses: parses.mock.calls.length }).toEqual({ copies: 1, hashes: 1, parses: 1 });
    expect(parses.mock.calls[0][0]).toBe(sourceCopies[0]);
    c.source.fill(0); c.source = Buffer.alloc(1); c.sourceSha256 = "f".repeat(64);
    expect(sourceCopies[0]).toEqual(expected);
  } finally { jest.restoreAllMocks(); }
});
it("keeps malformed media ahead of invalid directory and hash mismatch ahead of parsing", () => {
  const c = config(), source = Buffer.from("not-an-mp4"), sourceSha256 = createHash("sha256").update(source).digest("hex");
  expect(() => native.createNormalizeObserver({ ...c, source, sourceSha256, processorsDirectory: "relative" })).toThrow("ATTACHMENT_INVALID_CONTENT");
  const parse = jest.spyOn(mp4, "validateMp4Structure");
  try {
    expect(() => native.createNormalizeObserver({ ...c, source, sourceSha256: "f".repeat(64) })).toThrow("PROCESSING_UNAVAILABLE");
    expect(parse).not.toHaveBeenCalled();
    expect(() => native.createNormalizeObserver({ ...c, processorsDirectory: "relative" })).toThrow("PROCESSING_UNAVAILABLE");
  } finally { parse.mockRestore(); }
});
it.each(["normalizeBrokerSha256", "normalizeAudioBrokerSha256"])("checks selected and unselected normalize pin %s", key => {
  expect(() => native.createNormalizeObserver({ ...config(), [key]: "invalid" })).toThrow("PROCESSING_UNAVAILABLE");
});
it.each(["snapshot", "normalizeSnapshot", "sourceSnapshot", "structure"])("rejects public snapshot field %s without executing its getter", key => {
  const c = config(); let reads = 0;
  Object.defineProperty(c, key, { enumerable: true, get() { reads++; return {}; } });
  expect(() => native.createNormalizeObserver(c)).toThrow("PROCESSING_UNAVAILABLE");
  expect(reads).toBe(0);
});

const files = require("node:fs/promises") as typeof import("node:fs/promises");
const processes = require("node:child_process") as typeof import("node:child_process");
const originalUid = Object.getOwnPropertyDescriptor(process, "getuid"), originalGid = Object.getOwnPropertyDescriptor(process, "getgid");

jest.mock("./native-identity", () => {
  const sha = (text: string) => require("node:crypto").createHash("sha256").update(text).digest("hex");
  return { MINIMAL_NATIVE: { ffprobe: { bytes: 1, sha256: sha("p") }, ffmpeg: { bytes: 1, sha256: sha("p") } }, assertMinimalNativeHost: () => {}, assertMinimalNativeManifest: () => {} };
});
jest.mock("./native-distribution", () => ({ MINIMAL_NATIVE_DISTRIBUTION: [] }));
jest.mock("./native-time", () => ({
  NATIVE_TIME: { bytes: 1, sha256: require("node:crypto").createHash("sha256").update("t").digest("hex") },
  NATIVE_TIME_DISTRIBUTION: [], assertNativeTimeHost: () => {}, assertNativeTimeManifest: () => {},
}));

afterEach(() => {
  jest.restoreAllMocks(); jest.useRealTimers();
  for (const [key, descriptor] of [["getuid", originalUid], ["getgid", originalGid]] as const) {
    if (descriptor) Object.defineProperty(process, key, descriptor); else delete (process as any)[key];
  }
});


// The existing lifecycle harness uses synthetic child/file boundaries around the real observer.
// Real MP4 parsing remains enabled; this does not claim native execution or runtime custody.
it.each(["videoOnly", "withAudio"] as const)("streams detached original %s bytes to the selected normalize broker", async fixture => {
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
  Object.defineProperty(process, "getuid", { configurable: true, value: () => 1000 });
  Object.defineProperty(process, "getgid", { configurable: true, value: () => 1000 });
  const bytes = Buffer.from(syntheticMp4[fixture].base64, "base64"), original = Buffer.from(bytes);
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const broker = Buffer.alloc(64); Buffer.from("7f454c460201", "hex").copy(broker); broker.writeUInt16LE(3, 16); broker.writeUInt16LE(62, 18);
  const brokerPaths: string[] = [];
  jest.spyOn(files, "open").mockImplementation((async (file: string) => {
    const content = file.endsWith("manifest.json") ? Buffer.from("{}") : file.endsWith("ffmpeg") ? Buffer.from("p") : file.endsWith("time") ? Buffer.from("t") : broker;
    if (file.includes("native-normalize-")) brokerPaths.push(file);
    let cursor = 0;
    return { fd: 42, stat: async () => ({ isFile: () => true, size: content.length, mode: 0o555 }), close: async () => {},
      read: async (target: Buffer, offset: number, length: number, position: number | null) => {
        const start = position ?? cursor, count = Math.min(length, Math.max(0, content.length - start));
        content.copy(target, offset, start, start + count); if (position === null) cursor += count;
        return { bytesRead: count, buffer: target };
      } };
  }) as any);
  const control = new PassThrough(), input = new PassThrough(), received: Buffer[] = [];
  input.on("data", chunk => received.push(Buffer.from(chunk)));
  const child = Object.assign(new EventEmitter(), { stdio: Array.from({ length: 14 }, () => new PassThrough()) });
  child.stdio[0] = control; child.stdio[10] = input;
  const frame = (status: string, extra = {}) => child.stdio[1].write(JSON.stringify({ kind: "NORMALIZE", sequence: 0, nonce: "a".repeat(64), status, ...extra }) + "\n");
  jest.spyOn(processes, "spawn").mockImplementation((() => {
    setImmediate(() => {
      child.stdio[4].end(Buffer.from("p")); child.stdio[9].end(Buffer.from("t")); child.stdio[11].end(original);
      frame("CHALLENGE", { clockUs: 1000000, guardUs: 16000000, uid: 1000, gid: 1000, parentPid: process.pid });
      frame("SCRATCH", { nativeBytes: 1, timeBytes: 1, sourceBytes: original.length, outputCapBytes: 3145728, metricCapBytes: 3145728 });
    }); return child;
  }) as any);
  control.on("data", () => {
    frame("STARTED"); child.stdio[5].end(); child.stdio[6].end(); child.stdio[12].end("PHASE30_RSS_KIB=1\n"); child.stdio[13].end(original);
    frame("RESOURCES", { selfPeakBytes: 1024, rootPeakBytes: 2048, rootUserCpuMicros:100, rootSystemCpuMicros:50 });
    frame("COMMAND_CLOSED", { commandOk: true, rootCode: 0, rootSignal: 0, rootResult: "EXITED", stdoutEof: true, stderrEof: true, records: 1 });
    child.stdio[1].end(); child.stdio[2].end(); control.end(); setImmediate(() => child.emit("close", 0, null));
  });
  const c = { ...config(), source: bytes, sourceSha256: sha(bytes), normalizeBrokerSha256: fixture === "videoOnly" ? sha(broker) : "f".repeat(64), normalizeAudioBrokerSha256: fixture === "withAudio" ? sha(broker) : "f".repeat(64) };
  const observer = native.createNormalizeObserver(c), deadline = performance.now() + 1000;
  c.source.fill(0); c.source = Buffer.alloc(1); c.sourceSha256 = "f".repeat(64); c.normalizeBrokerSha256 = "f".repeat(64); c.normalizeAudioBrokerSha256 = "f".repeat(64);
  const invocation = observer.prepare({ signal: new AbortController().signal, deadline, admitBroker: async () => deadline, admitCommand: async () => deadline - 100 });
  const result = await observer.run(invocation), receipt = await observer.observeOriginal(invocation);
  expect(Buffer.concat(received)).toEqual(original); expect(result.sourceSha256).toBe(sha(original)); expect(result.normalized).toEqual(original);
  expect(brokerPaths).toEqual([expect.stringContaining(fixture === "withAudio" ? "native-normalize-audio-broker" : "native-normalize-video-broker")]);
  expect(observer.inspectClosure(invocation, receipt)).toBe("COMMAND_CLOSED"); expect(observer.hasUnsettled(invocation)).toBe(false);
});

it.each(["createNormalizeObserver", "createSourceProbeObserver", "createSourceDecodeObserver"] as const)("rejects public snapshot declarations through %s", factory => {
  const c = config(), snapshot = { source: c.source, sourceHash: c.sourceSha256, structure: mp4.validateMp4Structure(c.source, { filename: "source.mp4", mime: "video/mp4" }) };
  const input = factory === "createNormalizeObserver" ? c : { processorsDirectory: c.processorsDirectory, brokerDirectory: c.brokerDirectory, brokerSha256: c.normalizeBrokerSha256, source: c.source, sourceSha256: c.sourceSha256 };
  expect(() => (native[factory] as (configuration: unknown) => unknown)({ ...input, normalizeSnapshot: snapshot })).toThrow("PROCESSING_UNAVAILABLE");
});
