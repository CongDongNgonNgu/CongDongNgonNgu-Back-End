import children = require("node:child_process");
import files = require("node:fs/promises");
import { writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { ImageProcessor } from "./image-processor";
describe("original observed image invocation", () => {
  let root: string,
    bytes: Buffer,
    output: Buffer,
    spawn: jest.SpyInstance,
    child: EventEmitter & { kill: jest.Mock },
    closeNow: () => void,
    automatic: boolean;
  beforeAll(async () => {
    bytes = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    output = await sharp(bytes).webp().toBuffer();
  });
  beforeEach(async () => {
    root = await files.mkdtemp(join(tmpdir(), "image-observation-proof-"));
    automatic = true;
    child = Object.assign(new EventEmitter(), { kill: jest.fn(() => true) });
    spawn = jest.spyOn(children, "spawn").mockImplementation(((
      _exe: any,
      args: any,
    ) => {
      const directory = args[3];
      writeFileSync(join(directory, "normalized.webp"), output);
      writeFileSync(join(directory, "thumbnail.webp"), output);
      closeNow = () => child.emit("close", 0);
      queueMicrotask(() => {
        child.emit("spawn");
        child.emit("message", { rss: 1000000 });
        if (automatic) closeNow();
      });
      return child;
    }) as any);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (!resolve(root).startsWith(join(tmpdir(), "image-observation-proof-")))
      throw Error("unsafe owned proof");
    await files.rm(root, { recursive: true, force: true });
  });
  const service = () =>
    new ImageProcessor({
      temporaryRoot: root,
      workerFile: resolve("fixed-image-worker.js"),
    }) as any;
  const declaration = { filename: "x.png", mime: "image/png" };
  const opts = (owner = {}, extra: any = {}) => ({
    owner,
    signal: new AbortController().signal,
    deadline: performance.now() + 20000,
    admitSpawn: async () => performance.now() + 10000,
    ...extra,
  });
  const wait = async (test: () => boolean) => {
    const until = performance.now() + 2000;
    while (!test() && performance.now() < until)
      await new Promise((r) => setTimeout(r, 5));
    expect(test()).toBe(true);
  };
  it("bounds prepared input custody and retires never-started work without I/O", async () => {
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    expect(spawn).not.toHaveBeenCalled();
    expect(await files.readdir(root)).toEqual([]);
    expect(() => p.prepareObserved(bytes, declaration, opts())).toThrow();
    await expect(p.process(bytes, declaration)).rejects.toThrow();
    expect(p.verifyObserved(h, owner, "SUCCESS")).toBe(false);
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    expect(p.retireObserved(h)).toEqual({ state: "QUIET" });
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(true);
    await expect(p.runObserved(h)).rejects.toThrow();
    const next = p.prepareObserved(bytes, declaration, opts());
    p.retireObserved(h);
    expect(() => p.prepareObserved(bytes, declaration, opts())).toThrow();
    p.retireObserved(next);
  });
  it("requires original instance/owner and never evaluates option getters", () => {
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    expect(p.verifyObserved({ ...h }, owner, "RETIREMENT")).toBe(false);
    expect(p.verifyObserved(h, {}, "RETIREMENT")).toBe(false);
    expect(() => service().retireObserved(h)).toThrow();
    p.retireObserved(h);
    const getter = jest.fn(() => async () => 0),
      o = opts();
    Object.defineProperty(o, "admitSpawn", { enumerable: true, get: getter });
    expect(() => p.prepareObserved(bytes, declaration, o)).toThrow();
    expect(getter).not.toHaveBeenCalled();
    const next = p.prepareObserved(bytes, declaration, opts());
    p.retireObserved(next);
  });
  it("clears failed preparation without stranding a native slot", () => {
    const p = service();
    expect(() =>
      p.prepareObserved(Buffer.from("bad"), declaration, opts()),
    ).toThrow();
    const h = p.prepareObserved(bytes, declaration, opts());
    p.retireObserved(h);
  });
  it("correlates actual started original output and denies substitution or late publication after retirement", async () => {
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner)),
      result = await p.runObserved(h);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(true);
    const originalNormal = result.normalized,
      originalThumb = result.thumbnail,
      joined = Buffer.concat([originalNormal, originalThumb]);
    result.normalized = joined.subarray(0, originalNormal.length + 1);
    result.thumbnail = joined.subarray(originalNormal.length + 1);
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(false);
    result.normalized = originalNormal;
    result.thumbnail = originalThumb;
    expect(p.verifyObserved(h, owner, "SUCCESS", { ...result })).toBe(false);
    result.width += 1;
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(false);
    result.width -= 1;
    result.normalized[0] ^= 1;
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(false);
    result.normalized[0] ^= 1;
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(true);
    expect(p.retireObserved(h)).toEqual({ state: "QUIET" });
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(false);
    await expect(p.runObserved(h)).rejects.toThrow();
  });
  it("seals queued dispatch synchronously while original gate remains pending", async () => {
    let release!: (n: number) => void;
    const gate = new Promise<number>((r) => (release = r)),
      p = service(),
      owner = {},
      admit = jest.fn(() => gate),
      h = p.prepareObserved(
        bytes,
        declaration,
        opts(owner, { admitSpawn: admit }),
      ),
      task = p.runObserved(h);
    const outcome = task.catch((e: any) => e);
    await wait(() => admit.mock.calls.length === 1);
    expect(p.retireObserved(h)).toEqual({ state: "RETAINED" });
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    release(performance.now() + 1000);
    await outcome;
    expect(spawn).not.toHaveBeenCalled();
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(true);
    expect(await files.readdir(root)).toEqual([]);
  });
  it("rechecks a stricter returned deadline synchronously before spawn", async () => {
    const p = service(),
      owner = {},
      h = p.prepareObserved(
        bytes,
        declaration,
        opts(owner, { admitSpawn: async () => performance.now() - 1 }),
      );
    await expect(p.runObserved(h)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(p.retireObserved(h)).toEqual({ state: "QUIET" });
  });
  it("does not mistake exit, kill or cancellation for original child close", async () => {
    automatic = false;
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner)),
      task = p.runObserved(h),
      outcome = task.catch((e: any) => e);
    await wait(() => spawn.mock.calls.length === 1);
    child.emit("exit", 0);
    expect(p.retireObserved(h)).toEqual({ state: "RETAINED" });
    expect(child.kill).toHaveBeenCalled();
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    await expect(p.process(bytes, declaration)).rejects.toThrow();
    closeNow();
    await outcome;
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(true);
    expect(await files.readdir(root)).toEqual([]);
  });
  it("retains original local cleanup debt after rm failure and retries only its owned path", async () => {
    const original = files.rm,
      remove = jest
        .spyOn(files, "rm")
        .mockRejectedValueOnce(Error("lost removal"));
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    await expect(p.runObserved(h)).rejects.toThrow();
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    await expect(p.process(bytes, declaration)).rejects.toThrow();
    remove.mockImplementation(original);
    expect(p.retireObserved(h)).toEqual({ state: "RETAINED" });
    await wait(() => p.verifyObserved(h, owner, "RETIREMENT"));
    expect(await files.readdir(root)).toEqual([]);
    expect(
      remove.mock.calls.every(
        ([path]) => typeof path === "string" && path.startsWith(root),
      ),
    ).toBe(true);
    const next = p.prepareObserved(bytes, declaration, opts());
    p.retireObserved(h);
    expect(() => p.prepareObserved(bytes, declaration, opts())).toThrow();
    p.retireObserved(next);
  });
  it("requires actual spawn even when a synthetic child closes successfully without it", async () => {
    spawn.mockImplementation(((_e: any, args: any) => {
      writeFileSync(join(args[3], "normalized.webp"), output);
      writeFileSync(join(args[3], "thumbnail.webp"), output);
      queueMicrotask(() => {
        child.emit("message", { rss: 1000000 });
        child.emit("close", 0);
      });
      return child;
    }) as any);
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    await expect(p.runObserved(h)).rejects.toThrow();
    expect(p.verifyObserved(h, owner, "SUCCESS")).toBe(false);
    expect(p.retireObserved(h)).toEqual({ state: "QUIET" });
  });

  it("checks the original deadline after a blocked gate even if its timer cannot run", async () => {
    const p = service(),
      owner = {},
      original = performance.now() + 100,
      options = opts(owner, {
        deadline: original,
        admitSpawn: async () => {
          while (performance.now() < original + 2) {}
          return original;
        },
      }),
      h = p.prepareObserved(bytes, declaration, options);
    await expect(p.runObserved(h)).rejects.toMatchObject({
      code: "PROCESSING_TIMEOUT",
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(p.retireObserved(h)).toEqual({ state: "QUIET" });
  });
  it("snapshots input and declaration before caller mutation", async () => {
    const p = service(),
      owner = {},
      input = Buffer.from(bytes),
      decl = { ...declaration },
      h = p.prepareObserved(input, decl, opts(owner));
    input.fill(0);
    decl.mime = "application/pdf";
    const result = await p.runObserved(h);
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    p.retireObserved(h);
  });
  it("does not release a busy owner while an actual original output read is pending", async () => {
    const original = files.readFile;
    let release!: (v: Buffer) => void;
    const blocked = new Promise<Buffer>((r) => (release = r)),
      read = jest
        .spyOn(files, "readFile")
        .mockImplementation(((path: any, ...args: any[]) =>
          String(path).endsWith("normalized.webp")
            ? blocked
            : (original as any)(path, ...args)) as any),
      p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner)),
      task = p.runObserved(h),
      outcome = task.catch((e: any) => e);
    await wait(() =>
      read.mock.calls.some(([path]) =>
        String(path).endsWith("normalized.webp"),
      ),
    );
    expect(p.retireObserved(h)).toEqual({ state: "RETAINED" });
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    await expect(p.process(bytes, declaration)).rejects.toThrow();
    release(output);
    await outcome;
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(true);
    expect(p.verifyObserved(h, owner, "SUCCESS")).toBe(false);
  });
  it("retains uncertain local allocation acknowledgement without fabricating an owned directory", async () => {
    jest
      .spyOn(files, "mkdtemp")
      .mockRejectedValueOnce(Error("unknown allocation"));
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    await expect(p.runObserved(h)).rejects.toThrow("unknown allocation");
    expect(p.retireObserved(h)).toEqual({ state: "RETAINED" });
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    await expect(p.process(bytes, declaration)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });
  it("retires prepared input on processor shutdown without stranding its original observation", async () => {
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    await p.shutdown();
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(true);
    await expect(p.runObserved(h)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("retains uncertain synchronous spawn acknowledgement and never removes possibly live original files", async () => {
    spawn.mockImplementation(() => {
      throw Error("unknown spawn acknowledgement");
    });
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    await expect(p.runObserved(h)).rejects.toThrow(
      "unknown spawn acknowledgement",
    );
    expect(p.retireObserved(h)).toEqual({ state: "RETAINED" });
    expect(p.verifyObserved(h, owner, "RETIREMENT")).toBe(false);
    expect((await files.readdir(root)).length).toBe(1);
    await expect(p.process(bytes, declaration)).rejects.toThrow();
  });

  it("does not signal a closed original child from a late stale diagnostic", async () => {
    const p = service(),
      owner = {},
      h = p.prepareObserved(bytes, declaration, opts(owner));
    const result = await p.runObserved(h);
    child.emit("message", { rss: 201326593 });
    expect(child.kill).not.toHaveBeenCalled();
    expect(p.verifyObserved(h, owner, "SUCCESS", result)).toBe(true);
    p.retireObserved(h);
  });
});
