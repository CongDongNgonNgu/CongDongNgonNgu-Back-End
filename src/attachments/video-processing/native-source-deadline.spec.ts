import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import * as probe from "./probe";
import { createSourceProbeObserver } from "./native-source-observer";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { validateMp4Structure } from "../video/mp4";
// Synthetic file/child boundaries exercise the real observer state machine;
// these are deadline regressions, not native execution or custody acceptance.
const files = require("node:fs/promises") as typeof import("node:fs/promises");
const processes = require("node:child_process") as typeof import("node:child_process");
const originalUid = Object.getOwnPropertyDescriptor(process, "getuid"), originalGid = Object.getOwnPropertyDescriptor(process, "getgid");

jest.mock("./native-identity", () => {
  const sha = (text: string) => require("node:crypto").createHash("sha256").update(text).digest("hex");
  return { MINIMAL_NATIVE: { ffprobe: { bytes: 1, sha256: sha("p") } }, assertMinimalNativeHost: () => {}, assertMinimalNativeManifest: () => {} };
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

it.each(["native-limit", "overall-deadline", "abort", "retire"])("rejects foreground when validation crosses %s but preserves original closure", async mode => {
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
  Object.defineProperty(process, "getuid", { configurable: true, value: () => 1000 });
  Object.defineProperty(process, "getgid", { configurable: true, value: () => 1000 });
  const bytes = Buffer.from(syntheticMp4.videoOnly.base64, "base64"), sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const metadata = validateMp4Structure(bytes, { filename: "source.mp4", mime: "video/mp4" });
  const broker = Buffer.alloc(64); Buffer.from("7f454c460201", "hex").copy(broker); broker.writeUInt16LE(3, 16); broker.writeUInt16LE(62, 18);
  const processorsDirectory = resolve("/owned/processors"), brokerDirectory = resolve("/owned/brokers");
  jest.spyOn(files, "open").mockImplementation((async (file: string) => {
    const content = file.endsWith("manifest.json") ? Buffer.from("{}") : file.endsWith("ffprobe") ? Buffer.from("p") : file.endsWith("time") ? Buffer.from("t") : broker;
    let cursor = 0;
    return { fd: 42, stat: async () => ({ isFile: () => true, size: content.length, mode: 0o555 }), close: async () => {},
      read: async (target: Buffer, offset: number, length: number, position: number | null) => {
        const start = position ?? cursor, count = Math.min(length, Math.max(0, content.length - start));
        content.copy(target, offset, start, start + count); if (position === null) cursor += count;
        return { bytesRead: count, buffer: target };
      } };
  }) as any);
  const control = new PassThrough(), input = new PassThrough(); input.resume();
  const child = Object.assign(new EventEmitter(), { stdio: Array.from({ length: 13 }, () => new PassThrough()) });
  child.stdio[0] = control; child.stdio[10] = input;
  const nonce = "a".repeat(64), frame = (status: string, extra = {}) => child.stdio[1].write(JSON.stringify({ kind: "SOURCE_PROBE", sequence: 0, nonce, status, ...extra }) + "\n");
  jest.spyOn(processes, "spawn").mockImplementation((() => {
    setImmediate(() => {
      child.stdio[4].end(Buffer.from("p")); child.stdio[9].end(Buffer.from("t")); child.stdio[11].end(bytes);
      frame("CHALLENGE", { clockUs: 1000000, guardUs: 16000000, uid: process.getuid?.(), gid: process.getgid?.(), parentPid: process.pid });
      frame("SCRATCH",{nativeBytes:1,timeBytes:1,sourceBytes:bytes.length,outputCapBytes:0,metricCapBytes:4096});
    });
    return child;
  }) as any);
  control.on("data", () => {
    frame("STARTED"); child.stdio[5].end(Buffer.from("{}")); child.stdio[6].end(); child.stdio[12].end(Buffer.from("PHASE30_RSS_KIB=1\n"));
    frame("RESOURCES", {selfPeakBytes:1024,rootPeakBytes:2048,rootUserCpuMicros:100,rootSystemCpuMicros:50});frame("COMMAND_CLOSED", { commandOk: true, rootCode: 0, rootSignal: 0, rootResult: "EXITED", stdoutEof: true, stderrEof: true, records: 1 });
    child.stdio[1].end(); child.stdio[2].end(); control.end();
    setImmediate(() => child.emit("close", 0, null));
  });
  const abort = new AbortController(), deadline = performance.now() + 1000;
  const observer = createSourceProbeObserver({ processorsDirectory, brokerDirectory, brokerSha256: sha(broker), source: bytes, sourceSha256: sha(bytes) });
  const invocation = observer.prepare({ signal: abort.signal, deadline, admitBroker: async () => deadline, admitCommand: async () => deadline - 500 });
  const validate = jest.spyOn(probe, "inspectProbe").mockImplementation(() => {
    // Moving only the monotonic clock models synchronous validation: timers cannot run until it returns.
    if (mode === "native-limit" || mode === "overall-deadline") jest.spyOn(performance, "now").mockReturnValue(mode === "native-limit" ? deadline - 499 : deadline + 1);
    if (mode === "abort") abort.abort();
    if (mode === "retire") observer.retire(invocation);
    return { width: metadata.width, height: metadata.height, frameRate: metadata.frameRate, durationSeconds: 1 };
  });
  const result = observer.run(invocation).then(value => ({ value, code: "" }), error => ({ value: undefined, code: error.message }));
  const outcome = await result, receipt = await observer.observeOriginal(invocation);
  expect(validate).toHaveBeenCalledTimes(1);
  expect(outcome.value).toBeUndefined();
  expect(outcome.code).toBe(mode === "abort" || mode === "retire" ? "PROCESSING_CANCELLED" : "PROCESSING_TIMEOUT");
  expect(observer.inspectClosure(invocation, receipt)).toBe("COMMAND_CLOSED");
  expect(observer.state(invocation)).toBe("CLOSED"); expect(observer.hasUnsettled(invocation)).toBe(false);
});
