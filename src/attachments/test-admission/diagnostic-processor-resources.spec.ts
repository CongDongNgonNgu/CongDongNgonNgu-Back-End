import { syntheticMp4 } from "../video/synthetic-fixtures";
import { createHash } from "node:crypto";
const fs: typeof import("node:fs/promises") = require("node:fs/promises");
import { DiagnosticProcessBoot } from "./diagnostic-process-boot";
/** Explicit module model for original IO custody. Genuine Boot identity is tested separately. */
function fixture() {
  const abort = new AbortController(),
    close = { resolve: undefined as unknown as () => void };
  const bytes = Buffer.from("{}"),
    stat = {
      isFile: () => true,
      size: 2n,
      mode: 0o444n,
      dev: 1n,
      ino: 2n,
      mtimeNs: 1n,
      ctimeNs: 1n,
      nlink: 1n,
    };
  const handle = {
    stat: jest.fn(async () => stat),
    read: jest.fn(
      async (
        buffer: Buffer,
        _offset: number,
        length: number,
        position: number,
      ) => {
        const n = Math.min(length, Math.max(0, bytes.length - position));
        bytes.copy(buffer, 0, position, position + n);
        return { bytesRead: n, buffer };
      },
    ),
    close: jest.fn(
      () =>
        new Promise<void>((resolve) => {
          close.resolve = resolve;
        }),
    ),
  };
  const inspector = jest
    .spyOn(DiagnosticProcessBoot.prototype, "inspectProcessorResources")
    .mockReturnValue({
      sourceSha: "a".repeat(40),
      signal: abort.signal,
      deadline: performance.now() + 10000,
    });
  const opened = jest.spyOn(fs, "open").mockResolvedValue(handle as any);
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!,
    arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  Object.defineProperty(process, "platform", {
    value: "linux",
    configurable: true,
  });
  Object.defineProperty(process, "arch", { value: "x64", configurable: true });
  let factory: typeof import("./diagnostic-processor-resources").createDiagnosticProcessorResources;
  jest.isolateModules(() => {
    jest.doMock("./diagnostic-process-boot", () => ({ DiagnosticProcessBoot }));
    factory =
      require("./diagnostic-processor-resources").createDiagnosticProcessorResources;
  });
  return {
    abort,
    handle,
    close,
    opened,
    inspector,
    create: () =>
      factory!(
        {} as any,
        {} as any,
        createHash("sha256").update(bytes).digest("hex"),
      ),
    restore: () => {
      Object.defineProperty(process, "platform", platform);
      Object.defineProperty(process, "arch", arch);
      jest.restoreAllMocks();
      jest.dontMock("./diagnostic-process-boot");
    },
  };
}
it("retains original failed validation FileHandle close through foreground abort and final resource phase", async () => {
  const f = fixture();
  try {
    const owner = f.create(),
      load = owner.load();
    void load.catch(() => undefined);
    for (let i = 0; i < 15 && !f.handle.close.mock.calls.length; i++)
      await Promise.resolve();
    expect(f.handle.close).toHaveBeenCalledTimes(1);
    f.abort.abort();
    await expect(load).rejects.toThrow();
    let retired = false;
    const final = owner.finishResourcePhase();
    void final.then(() => {
      retired = true;
    });
    await Promise.resolve();
    expect(retired).toBe(false);
    expect(owner.snapshot().originalHandles).toBe(1);
    f.close.resolve();
    const receipt = await final;
    expect(owner.inspectClosure(receipt)).toBe(
      "OWNED_PROCESSOR_RESOURCE_PHASE_CLOSED",
    );
    expect(f.opened.mock.calls[0][0]).toMatch(
      /processors[\\/]phase30-diagnostic[\\/]resources\.json$/,
    );
  } finally {
    f.restore();
  }
});
it("rejects false or stopped original ACTIVE inspection before filesystem work", () => {
  const f = fixture();
  try {
    f.inspector.mockImplementation(() => {
      throw Error("ORIGINAL_BOOT_DENIED");
    });
    expect(f.create).toThrow("ORIGINAL_BOOT_DENIED");
    expect(f.opened).not.toHaveBeenCalled();
  } finally {
    f.restore();
  }
});

it("does not grant closure when original first open reentrantly starts final phase before returning", async () => {
  const f = fixture();
  try {
    const owner = f.create();
    let resolveOpen!: (handle: any) => void, final!: Promise<unknown>;
    const originalOpen = new Promise<any>((resolve) => {
      resolveOpen = resolve;
    });
    f.opened.mockImplementation(() => {
      final = owner.finishResourcePhase();
      return originalOpen;
    });
    const load = owner.load();
    void load.catch(() => undefined);
    let retired = false;
    void final.then(() => {
      retired = true;
    });
    await Promise.resolve();
    expect(retired).toBe(false);
    resolveOpen(f.handle);
    for (let i = 0; i < 15 && !f.handle.close.mock.calls.length; i++)
      await Promise.resolve();
    expect(f.handle.close).toHaveBeenCalledTimes(1);
    expect(retired).toBe(false);
    f.close.resolve();
    await expect(load).rejects.toThrow();
    await final;
    expect(owner.snapshot().state).toBe("RETIRED");
  } finally {
    f.restore();
  }
});
it.each(["construct", "ambiguous-scratch", "large-node", "large-node-abort"])(
  "constructs genuine processors or retains allocation uncertainty (%s; synthetic IO, not kernel proof)",
  async (mode) => {
    const hash = (bytes: Buffer) =>
        createHash("sha256").update(bytes).digest("hex"),
      sourceSha = "a".repeat(40),
      content = Buffer.from("approved-model-package"),
      pin = { bytes: content.length, sha256: hash(content) };
    const nodeContent = mode.startsWith("large-node")
      ? Buffer.alloc(8 * 1024 * 1024 + 7, 65)
      : content;
    const nodePin = { bytes: nodeContent.length, sha256: hash(nodeContent) };
    let nodeReads = 0,
      nodeBytes = 0;
    const abort = new AbortController(),
      inspector = jest
        .spyOn(DiagnosticProcessBoot.prototype, "inspectProcessorResources")
        .mockReturnValue({
          sourceSha,
          signal: abort.signal,
          deadline: performance.now() + 10000,
        });
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!,
      arch = Object.getOwnPropertyDescriptor(process, "arch")!;
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    Object.defineProperty(process, "arch", {
      value: "x64",
      configurable: true,
    });
    let owner: any, descriptor: Buffer, Image: any, Video: any;
    let reads = 0;
    try {
      jest.spyOn(fs, "open").mockImplementation(async (file) => {
        const bytes = String(file).endsWith("resources.json")
          ? descriptor
          : String(file) === process.execPath
            ? nodeContent
            : content;
        return {
          stat: async () => ({
            isFile: () => true,
            size: BigInt(bytes.length),
            mode: 0o555n,
            dev: 1n,
            ino: 2n,
            nlink: 1n,
            mtimeNs: 1n,
            ctimeNs: 1n,
          }),
          read: async (
            buffer: Buffer,
            _offset: number,
            length: number,
            at: number,
          ) => {
            const size = Math.min(length, Math.max(0, bytes.length - at));
            bytes.copy(buffer, 0, at, at + size);
            reads++;
            if (String(file) === process.execPath) {
              nodeReads++;
              nodeBytes += size;
              if (mode === "large-node-abort" && size) abort.abort();
            }
            return { bytesRead: size, buffer };
          },
          close: async () => {},
        } as any;
      });
      jest
        .spyOn(fs, "realpath")
        .mockImplementation(async (file) => String(file));
      jest
        .spyOn(fs, "mkdtemp")
        .mockImplementation(async (prefix) => String(prefix) + "owned-model");
      jest.spyOn(fs, "mkdir").mockResolvedValue(undefined);
      jest.spyOn(fs, "lstat").mockResolvedValue({
        isDirectory: () => true,
        isSymbolicLink: () => false,
        dev: 1n,
        ino: 2n,
      } as any);
      jest.spyOn(fs, "readdir").mockResolvedValue([]);
      jest.spyOn(fs, "rmdir").mockResolvedValue(undefined);
      jest.isolateModules(() => {
        jest.doMock("./diagnostic-process-boot", () => ({
          DiagnosticProcessBoot,
        }));
        jest.doMock("../video-processing/native-identity", () => ({
          ...jest.requireActual("../video-processing/native-identity"),
          MINIMAL_NATIVE: { ffmpeg: pin, ffprobe: pin },
        }));
        jest.doMock("../video-processing/native-time", () => ({
          ...jest.requireActual("../video-processing/native-time"),
          NATIVE_TIME: pin,
        }));
        const api = require("./processor-resource-descriptor");
        descriptor = Buffer.from(
          JSON.stringify({
            format: 1,
            sourceSha,
            node: nodePin,
            image: {
              entry: api.RESOURCE_IMAGE,
              sharpVersion: "0.35.5",
              lockSha256: pin.sha256,
              file: pin,
            },
            graph: Object.fromEntries(
              api.RESOURCE_GRAPH.map((name: string) => [name, pin]),
            ),
            workerBroker: pin,
            nativeBrokers: Object.fromEntries(
              Object.keys(api.RESOURCE_BROKERS).map((name) => [name, pin]),
            ),
            distributions: api.RESOURCE_DISTRIBUTIONS,
          }),
        );
        Image = require("../processing/image-processor").ImageProcessor;
        Video =
          require("../video-processing/controlled-video-processor").ControlledVideoProcessor;
        owner =
          require("./diagnostic-processor-resources").createDiagnosticProcessorResources(
            {},
            {},
            hash(descriptor),
          );
      });
      if (mode === "ambiguous-scratch") {
        jest.mocked(fs.mkdtemp).mockRejectedValue(Error("MKDTEMP_UNKNOWN"));
        await expect(owner.load()).rejects.toThrow("MKDTEMP_UNKNOWN");
        await expect(owner.finishResourcePhase()).rejects.toThrow();
        expect(owner.snapshot().state).toBe("UNKNOWN");
        return;
      }
      if (mode === "large-node-abort") {
        await expect(owner.load()).rejects.toThrow();
        const receipt = await owner.finishResourcePhase();
        expect(owner.inspectClosure(receipt)).toBe(
          "OWNED_PROCESSOR_RESOURCE_PHASE_CLOSED",
        );
        expect(nodeReads).toBe(1);
        expect(jest.mocked(fs.mkdtemp)).not.toHaveBeenCalled();
        return;
      }
      const result = await owner.load();
      if (mode === "large-node") {
        expect(nodeBytes).toBe(nodeContent.length);
        // Bound repeated full-manifest checks for an executable-sized input.
        expect(nodeReads).toBeLessThanOrEqual(16);
      }
      expect(result.imageProcessor).toBeInstanceOf(Image);
      expect(result.videoProcessor).toBeInstanceOf(Video);
      expect(reads).toBeGreaterThan(30);
      expect(inspector).toHaveBeenCalled();
      const observed = owner.observeOriginal().then((value: unknown) => {
        expect(owner.snapshot().pendingOriginalTasks).toBe(0);
        return value;
      });
      const final = owner.finishResourcePhase();
      void final.catch(() => undefined);
      let denied = false,
        late: any;
      const deadline = performance.now() + 10000;
      try {
        late = result.videoProcessor.prepareObserved(
          Buffer.from(syntheticMp4.videoOnly.base64, "base64"),
          { filename: "x.mp4", mime: "video/mp4" },
          {
            owner: {},
            signal: new AbortController().signal,
            deadline,
            admitWorkerBroker: async () => deadline,
            admitWorker: async () => deadline,
            admitNativeBroker: async () => deadline,
            admitNativeCommand: async () => deadline,
          },
        );
      } catch {
        denied = true;
      }
      if (late) result.videoProcessor.retireObserved(late);
      expect(denied).toBe(true);
      const receipt = await final;
      expect(await observed).toBe(receipt);
      expect(owner.inspectClosure(receipt)).toBe(
        "OWNED_PROCESSOR_RESOURCE_PHASE_CLOSED",
      );
      expect(() => owner.inspectClosure({ ...receipt })).toThrow();
      await expect(owner.load()).rejects.toThrow();
    } finally {
      Object.defineProperty(process, "platform", platform);
      Object.defineProperty(process, "arch", arch);
      jest.restoreAllMocks();
      for (const name of [
        "./diagnostic-process-boot",
        "../video-processing/native-identity",
        "../video-processing/native-time",
      ])
        jest.dontMock(name);
    }
  },
);
it("retains a failed original close and does not turn failed load into a resource receipt", async () => {
  const f = fixture();
  try {
    f.handle.close.mockImplementation(() =>
      Promise.reject(Error("ORIGINAL_CLOSE_FAILED")),
    );
    const owner = f.create();
    await expect(owner.load()).rejects.toThrow("ORIGINAL_CLOSE_FAILED");
    await expect(owner.finishResourcePhase()).rejects.toThrow();
    expect(owner.snapshot()).toMatchObject({
      state: "UNKNOWN",
      originalHandles: 1,
    });
  } finally {
    f.restore();
  }
});
