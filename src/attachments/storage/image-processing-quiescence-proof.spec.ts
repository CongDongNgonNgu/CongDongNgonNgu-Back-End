import children = require("node:child_process");
import files = require("node:fs/promises");
import proof = require("./processing-quiescence-proof");
import { writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { randomUUID, createHash } from "node:crypto";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { ImageProcessor } from "../processing/image-processor";
import {
  createPutSupervisionAuthority,
  createPutLocalClosure,
} from "./put-supervision-proof";
import type { AttachmentPutClaim } from "../attachment-object-ledger";
import type { AttachmentStoredObject } from "./attachment-storage.port";
const tick = () => new Promise<void>((r) => setImmediate(r));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const verify = (p: any, s: any, o: object, purpose: "SUCCESS" | "RETIREMENT") =>
  proof.verifyProcessingQuiescence(p, s, o, purpose);
describe("original IMAGE processing scope, no fabricated native success", () => {
  let root: string,
    input: Buffer,
    output: Buffer,
    automatic: boolean,
    child: EventEmitter & { kill: jest.Mock },
    spawn: jest.SpyInstance,
    closeChild: () => void;
  const scopes: any[] = [];
  beforeAll(async () => {
    input = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    output = await sharp(input).webp().toBuffer();
  });
  beforeEach(async () => {
    root = await files.mkdtemp(join(tmpdir(), "image-scope-observation-"));
    automatic = true;
    child = Object.assign(new EventEmitter(), { kill: jest.fn(() => true) });
    spawn = jest.spyOn(children, "spawn").mockImplementation(((
      _exe: any,
      args: any,
    ) => {
      const dir = args[3];
      writeFileSync(join(dir, "normalized.webp"), output);
      writeFileSync(join(dir, "thumbnail.webp"), output);
      closeChild = () => child.emit("close", 0);
      queueMicrotask(() => {
        child.emit("spawn");
        child.emit("message", { rss: 1000000 });
        if (automatic) closeChild();
      });
      return child;
    }) as any);
  });
  afterEach(async () => {
    for (const scope of scopes.splice(0)) scope.release();
    jest.restoreAllMocks();
    if (!resolve(root).startsWith(join(tmpdir(), "image-scope-observation-")))
      throw Error("unsafe ownedtest");
    await files.rm(root, { recursive: true, force: true });
  });
  function fixture(
    admitNative: () => Promise<number> = async () => performance.now() + 10000,
    durationMs = 20000,
    nativeMs = 30000,
  ) {
    const owner = {},
      controller = new AbortController(),
      source: AttachmentStoredObject = {
        locator: {
          attachmentId: randomUUID(),
          attemptId: randomUUID(),
          objectId: randomUUID(),
          kind: "source",
        },
        sizeBytes: input.length,
        sha256: sha(input),
        version: '"source-original"',
      },
      processor = new ImageProcessor({
        temporaryRoot: root,
        workerFile: resolve("fixed-reviewed-image-worker.js"),
        deadlineMs: nativeMs,
      }),
      scope = (proof as any).createImageProcessingObservationScope({
        owner,
        source,
        deadline: performance.now() + durationMs,
        signal: controller.signal,
        admit: async () => {},
        processor,
        admitNative,
      });
    scopes.push(scope);
    return {
      owner,
      controller,
      source,
      processor,
      scope,
      derivativeAttempt: randomUUID(),
      processingOwner: randomUUID(),
    };
  }
  async function read(
    f: ReturnType<typeof fixture>,
    slot: string,
    expected: AttachmentStoredObject,
    body?: Readable,
  ) {
    const t = f.scope.readTicket(slot),
      o = await proof.admitProcessingRead(
        t,
        slot === "SOURCE_GET" ? "GET" : "HEAD",
        expected.locator,
      );
    proof.startProcessingRead(o);
    proof.processingReadResponse(o, body);
    proof.validateProcessingRead(o, expected);
    return o;
  }
  async function sourceReads(f: ReturnType<typeof fixture>) {
    await read(f, "SOURCE_PREFLIGHT_HEAD", f.source);
    const body = Readable.from([input]);
    await read(f, "SOURCE_GET", f.source, body);
    body.resume();
    await new Promise<void>((r) => {
      if (body.closed) r();
      else body.once("close", r);
    });
  }
  async function put(
    f: ReturnType<typeof fixture>,
    kind: "normalized" | "thumbnail",
    bytes: Buffer = output,
  ) {
    const locator = {
        ...f.source.locator,
        kind,
        objectId: randomUUID(),
        attemptId: f.derivativeAttempt,
      },
      authority = createPutSupervisionAuthority(locator),
      receipt = {
        locator,
        sizeBytes: bytes.length,
        sha256: sha(bytes),
        version: '"' + kind + '"',
      },
      claim: AttachmentPutClaim = {
        attachmentId: locator.attachmentId,
        objectId: locator.objectId,
        claimId: randomUUID(),
        attachmentVersion: 1,
        leaseOwner: f.processingOwner,
        objectVersion: 1,
        supervisionId: authority.handle.id,
        manifest: { locator, sizeBytes: bytes.length, sha256: receipt.sha256 },
      };
    authority.start();
    authority.recordReceipt(receipt);
    authority.settle();
    const closure = await createPutLocalClosure(
      claim,
      authority.handle,
      async () => {},
    );
    return { claim, authority, receipt, closure };
  }
  async function native(f: ReturnType<typeof fixture>) {
    f.scope.activate();
    await sourceReads(f);
    return f.scope.runImage(input, {
      filename: "source.png",
      mime: "image/png",
    });
  }
  async function complete(f: ReturnType<typeof fixture>) {
    const result = await native(f),
      normal = await put(f, "normalized", result.normalized),
      thumb = await put(f, "thumbnail", result.thumbnail);
    f.scope.bindNormalized(
      normal.claim,
      normal.authority.handle,
      normal.closure,
    );
    f.scope.bindThumbnail(thumb.claim, thumb.authority.handle, thumb.closure);
    await f.scope.observeModeration(async () => "ALLOW");
    await read(f, "SOURCE_PUBLICATION_HEAD", f.source);
    await read(f, "NORMALIZED_PUBLICATION_HEAD", normal.receipt);
    await read(f, "THUMBNAIL_PUBLICATION_HEAD", thumb.receipt);
    return { result, normal, thumb };
  }
  async function wait(predicate: () => boolean) {
    const until = performance.now() + 2000;
    while (!predicate() && performance.now() < until)
      await new Promise((r) => setTimeout(r, 5));
    expect(predicate()).toBe(true);
  }
  it("retires original never-prepared ticket after unknown processing claim without native or local work", async () => {
    const f = fixture(),
      p = await f.scope.seal(async () => {});
    expect(verify(p, f.scope, f.owner, "RETIREMENT")).toBe(true);
    expect(verify(p, f.scope, f.owner, "SUCCESS")).toBe(false);
    await expect(
      f.scope.runImage(input, { filename: "source.png", mime: "image/png" }),
    ).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(await files.readdir(root)).toEqual([]);
  });
  it("requires actual native result, five original reads, both PUT receipts/closures and ALLOW for success", async () => {
    const f = fixture();
    await complete(f);
    const p = await f.scope.sealSuccess(async () => {});
    expect(verify(p, f.scope, f.owner, "SUCCESS")).toBe(true);
    expect(verify({ ...p }, f.scope, f.owner, "SUCCESS")).toBe(false);
    expect(verify(p, f.scope, {}, "SUCCESS")).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(await files.readdir(root)).toEqual([]);
  });
  it("closes queued native dispatch while original admission remains unresolved", async () => {
    let enter!: () => void, release!: (n: number) => void;
    const entered = new Promise<void>((r) => (enter = r)),
      gate = new Promise<number>((r) => (release = r)),
      f = fixture(() => {
        enter();
        return gate;
      });
    const task = native(f),
      outcome = task.catch((e) => e);
    await entered;
    let done = false;
    const quiet = f.scope
      .seal(async () => {})
      .then((p: any) => {
        done = true;
        return p;
      });
    await tick();
    expect(done).toBe(false);
    release(performance.now() + 5000);
    await outcome;
    const p = await quiet;
    expect(verify(p, f.scope, f.owner, "RETIREMENT")).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  });
  it("holds native custody after exit/cancel until actual original child closes", async () => {
    automatic = false;
    const f = fixture(),
      task = native(f),
      outcome = task.catch((e) => e);
    await wait(() => spawn.mock.calls.length === 1);
    child.emit("exit", 0);
    f.controller.abort();
    let done = false;
    const quiet = f.scope
      .seal(async () => {})
      .then((p: any) => {
        done = true;
        return p;
      });
    await tick();
    expect(done).toBe(false);
    expect(f.scope.hasUnsettled).toBe(true);
    await expect(
      f.processor.process(input, { filename: "source.png", mime: "image/png" }),
    ).rejects.toThrow();
    closeChild();
    await outcome;
    expect(verify(await quiet, f.scope, f.owner, "RETIREMENT")).toBe(true);
  });
  it("retains failed actual owned directory removal until original explicit native retirement retry", async () => {
    const original = files.rm,
      remove = jest
        .spyOn(files, "rm")
        .mockRejectedValueOnce(Error("owned removal unknown")),
      f = fixture();
    await expect(native(f)).rejects.toThrow();
    let done = false;
    const quiet = f.scope
      .seal(async () => {})
      .then((p: any) => {
        done = true;
        return p;
      });
    await tick();
    expect(done).toBe(false);
    expect(f.scope.hasUnsettled).toBe(true);
    remove.mockImplementation(original);
    f.scope.retryNativeRetirement();
    await wait(() => {
      f.scope.retryNativeRetirement();
      return done;
    });
    expect(verify(await quiet, f.scope, f.owner, "RETIREMENT")).toBe(true);
    expect(await files.readdir(root)).toEqual([]);
  });
  it("rejects changed complete input hash before native prepare without losing retirement", async () => {
    const f = fixture();
    f.scope.activate();
    await sourceReads(f);
    const changed = Buffer.from(input);
    changed[changed.length - 1] ^= 1;
    await expect(
      f.scope.runImage(changed, { filename: "source.png", mime: "image/png" }),
    ).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(
      verify(
        await f.scope.seal(async () => {}),
        f.scope,
        f.owner,
        "RETIREMENT",
      ),
    ).toBe(true);
  });
  it("denies mutable native output boundary redistribution and scalar substitution before successful sealing", async () => {
    for (const mode of ["boundary", "scalar"]) {
      const f = fixture(),
        { result } = await complete(f);
      if (mode === "boundary") {
        const all = Buffer.concat([result.normalized, result.thumbnail]);
        result.normalized = all.subarray(0, result.normalized.length + 1);
        result.thumbnail = all.subarray(result.normalized.length);
      } else result.width++;
      await expect(f.scope.sealSuccess(async () => {})).rejects.toThrow();
      const p = await f.scope.seal(async () => {});
      expect(verify(p, f.scope, f.owner, "SUCCESS")).toBe(false);
    }
  });
  it("never substitutes normalized original PUT/closure for the thumbnail variant", async () => {
    const f = fixture();
    await native(f);
    const n = await put(f, "normalized"),
      t = await put(f, "thumbnail");
    expect(() =>
      f.scope.bindThumbnail(n.claim, n.authority.handle, n.closure),
    ).toThrow();
    expect(() =>
      f.scope.bindThumbnail(t.claim, t.authority.handle, n.closure),
    ).toThrow();
    f.scope.bindNormalized(n.claim, n.authority.handle, n.closure);
    f.scope.bindThumbnail(t.claim, t.authority.handle, t.closure);
    expect(() =>
      f.scope.bindThumbnail(t.claim, t.authority.handle, t.closure),
    ).toThrow();
    await f.scope.seal(async () => {});
  });
  it("requires fifth actual successful thumbnail HEAD rather than only quiet unused ticket", async () => {
    const f = fixture();
    await native(f);
    const n = await put(f, "normalized"),
      t = await put(f, "thumbnail");
    f.scope.bindNormalized(n.claim, n.authority.handle, n.closure);
    f.scope.bindThumbnail(t.claim, t.authority.handle, t.closure);
    await f.scope.observeModeration(async () => "ALLOW");
    await read(f, "SOURCE_PUBLICATION_HEAD", f.source);
    await read(f, "NORMALIZED_PUBLICATION_HEAD", n.receipt);
    await expect(f.scope.sealSuccess(async () => {})).rejects.toThrow();
    const p = await f.scope.seal(async () => {});
    expect(verify(p, f.scope, f.owner, "SUCCESS")).toBe(false);
  });
  it("retains original fifth SDK response until actual settlement after retirement seal", async () => {
    const f = fixture();
    await native(f);
    const t = await put(f, "thumbnail");
    f.scope.bindThumbnail(t.claim, t.authority.handle, t.closure);
    const ticket = f.scope.readTicket("THUMBNAIL_PUBLICATION_HEAD"),
      o = await proof.admitProcessingRead(ticket, "HEAD", t.receipt.locator);
    proof.startProcessingRead(o);
    let done = false;
    const quiet = f.scope
      .seal(async () => {})
      .then((p: any) => {
        done = true;
        return p;
      });
    f.scope.release();
    await tick();
    expect(done).toBe(false);
    proof.processingReadResponse(o, undefined);
    proof.validateProcessingRead(o, t.receipt);
    expect(verify(await quiet, f.scope, f.owner, "RETIREMENT")).toBe(true);
  });
  it("snapshots actual ImageProcessor prototype methods and refuses arbitrary processor-shaped objects", async () => {
    const f = fixture();
    const run = jest
      .spyOn(f.processor, "runObserved")
      .mockImplementation(async () => {
        throw Error("replacement instance method");
      });
    await complete(f);
    const p = await f.scope.sealSuccess(async () => {});
    expect(verify(p, f.scope, f.owner, "SUCCESS")).toBe(true);
    expect(run).not.toHaveBeenCalled();
    const fake = {
      prepareObserved: jest.fn(),
      runObserved: jest.fn(),
      retireObserved: jest.fn(),
      verifyObserved: jest.fn(() => true),
    };
    expect(() =>
      (proof as any).createImageProcessingObservationScope({
        owner: {},
        source: f.source,
        deadline: performance.now() + 1000,
        signal: new AbortController().signal,
        admit: async () => {},
        processor: fake,
        admitNative: async () => performance.now() + 500,
      }),
    ).toThrow();
  });
  it("never upgrades an acknowledged retirement seal into success or dispatches a second invocation", async () => {
    const f = fixture();
    await complete(f);
    const retired = await f.scope.seal(async () => {});
    expect(verify(retired, f.scope, f.owner, "SUCCESS")).toBe(false);
    await expect(
      f.scope.runImage(input, { filename: "source.png", mime: "image/png" }),
    ).rejects.toThrow();
    try {
      const later = await f.scope.sealSuccess(async () => {});
      expect(verify(later, f.scope, f.owner, "SUCCESS")).toBe(false);
    } catch {}
    expect(spawn).toHaveBeenCalledTimes(1);
  });
  it("retains original output-file work after native close until that original read settles", async () => {
    const original = files.readFile;
    let release!: (value: Buffer) => void;
    const read = jest
        .spyOn(files, "readFile")
        .mockImplementation(((path: any, ...args: any[]) =>
          String(path).endsWith("normalized.webp")
            ? new Promise<Buffer>((r) => (release = r))
            : (original as any)(path, ...args)) as any),
      f = fixture(),
      work = native(f),
      outcome = work.catch((e) => e);
    await wait(() =>
      read.mock.calls.some(([p]) => String(p).endsWith("normalized.webp")),
    );
    let done = false;
    const quiet = f.scope
      .seal(async () => {})
      .then((p: any) => {
        done = true;
        return p;
      });
    await tick();
    expect(done).toBe(false);
    expect(f.scope.hasUnsettled).toBe(true);
    release(output);
    await outcome;
    expect(verify(await quiet, f.scope, f.owner, "RETIREMENT")).toBe(true);
  });
  it("denies thumbnail HEAD validation against a normalized original receipt even when sizes and hashes match", async () => {
    const f = fixture();
    await native(f);
    const n = await put(f, "normalized"),
      t = await put(f, "thumbnail");
    f.scope.bindNormalized(n.claim, n.authority.handle, n.closure);
    f.scope.bindThumbnail(t.claim, t.authority.handle, t.closure);
    const ticket = f.scope.readTicket("THUMBNAIL_PUBLICATION_HEAD");
    await expect(
      proof.admitProcessingRead(ticket, "HEAD", n.receipt.locator),
    ).rejects.toThrow();
    const o = await proof.admitProcessingRead(
      ticket,
      "HEAD",
      t.receipt.locator,
    );
    proof.startProcessingRead(o);
    proof.processingReadResponse(o, undefined);
    expect(() => proof.validateProcessingRead(o, n.receipt)).toThrow();
    await f.scope.seal(async () => {});
  });
  it("keeps IMAGE source caps explicit instead of widening the legacy TEXT factory", async () => {
    for (const size of [65537, 4194304]) {
      const source: AttachmentStoredObject = {
          locator: {
            attachmentId: randomUUID(),
            objectId: randomUUID(),
            attemptId: randomUUID(),
            kind: "source",
          },
          sizeBytes: size,
          sha256: "a".repeat(64),
          version: '"declared-source"',
        },
        options = {
          owner: {},
          source,
          deadline: performance.now() + 1000,
          signal: new AbortController().signal,
          admit: async () => {},
        };
      expect(() => proof.createProcessingObservationScope(options)).toThrow();
      const scope = (proof as any).createImageProcessingObservationScope({
        ...options,
        processor: new ImageProcessor({
          temporaryRoot: root,
          workerFile: resolve("fixed-reviewed-image-worker.js"),
        }),
        admitNative: async () => performance.now() + 500,
      });
      scopes.push(scope);
      expect(
        verify(
          await scope.seal(async () => {}),
          scope,
          options.owner,
          "RETIREMENT",
        ),
      ).toBe(true);
    }
    const source: AttachmentStoredObject = {
      locator: {
        attachmentId: randomUUID(),
        objectId: randomUUID(),
        attemptId: randomUUID(),
        kind: "source",
      },
      sizeBytes: 4194305,
      sha256: "a".repeat(64),
      version: '"too-large"',
    };
    expect(() =>
      (proof as any).createImageProcessingObservationScope({
        owner: {},
        source,
        deadline: performance.now() + 1000,
        signal: new AbortController().signal,
        admit: async () => {},
        processor: new ImageProcessor({
          temporaryRoot: root,
          workerFile: resolve("fixed-reviewed-image-worker.js"),
        }),
        admitNative: async () => performance.now() + 500,
      }),
    ).toThrow();
  });
  it("rejects own option getters without invoking them or allocating native work", () => {
    const f = fixture(),
      getter = jest.fn(() => async () => performance.now() + 500),
      options: any = {
        owner: {},
        source: f.source,
        deadline: performance.now() + 1000,
        signal: new AbortController().signal,
        admit: async () => {},
        processor: f.processor,
      };
    Object.defineProperty(options, "admitNative", {
      enumerable: true,
      get: getter,
    });
    expect(() =>
      (proof as any).createImageProcessingObservationScope(options),
    ).toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });
  it("keeps the original prepared 30s cap when a valid native gate returns a longer run deadline", async () => {
    const f = fixture(async () => performance.now() + 50000, 60000);
    const result = await native(f);
    expect(result.normalized.equals(output)).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    const p = await f.scope.seal(async () => {});
    expect(verify(p, f.scope, f.owner, "RETIREMENT")).toBe(true);
  });
  it.each([NaN, Infinity, "future-string"] as const)(
    "rejects nonfinite or nonnumeric native deadline %s without coercion or spawn",
    async (deadline) => {
      const f = fixture(
        async () =>
          (deadline === "future-string"
            ? String(performance.now() + 5000)
            : deadline) as number,
      );
      await expect(native(f)).rejects.toThrow();
      expect(spawn).not.toHaveBeenCalled();
      expect(
        verify(
          await f.scope.seal(async () => {}),
          f.scope,
          f.owner,
          "RETIREMENT",
        ),
      ).toBe(true);
    },
  );
  it("honors a genuine processor constructor cap shorter than the scope and native admission deadline", async () => {
    const f = fixture(async () => performance.now() + 10000, 20000, 2000),
      result = await native(f);
    expect(result.normalized.equals(output)).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(
      verify(
        await f.scope.seal(async () => {}),
        f.scope,
        f.owner,
        "RETIREMENT",
      ),
    ).toBe(true);
  });
  it("exposes only a finite original processor deadline bound without reserving or dispatching work", async () => {
    const f = fixture(async () => performance.now() + 10000, 20000, 2000),
      before = performance.now(),
      bound = (f.processor as any).observationDeadline(before + 20000),
      after = performance.now();
    expect(bound).toBeGreaterThan(before);
    expect(bound).toBeLessThanOrEqual(after + 2000);
    const short = performance.now() + 50;
    expect((f.processor as any).observationDeadline(short)).toBe(short);
    for (const limit of [NaN, Infinity, "100", performance.now() - 1])
      expect(() => (f.processor as any).observationDeadline(limit)).toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(await files.readdir(root)).toEqual([]);
    await f.processor.shutdown();
    expect(() =>
      (f.processor as any).observationDeadline(performance.now() + 500),
    ).toThrow();
    await f.scope.seal(async () => {});
  });
  it("never renews a short original processor cap while its native gate is delayed past that cap", async () => {
    const gate = jest.fn(async () => {
      const until = performance.now() + 125;
      while (performance.now() < until) {}
      return performance.now() + 10000;
    });
    const f = fixture(gate, 20000, 100);
    await expect(native(f)).rejects.toThrow();
    expect(gate).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
    expect(
      verify(
        await f.scope.seal(async () => {}),
        f.scope,
        f.owner,
        "RETIREMENT",
      ),
    ).toBe(true);
  });
  it.each(["ABORT", "NATIVE_DEADLINE"] as const)(
    "returns %s promptly while original owned removal remains pending, retaining native custody until the actual task closes",
    async (mode) => {
      const originalRm = files.rm;
      let release!: () => void,
        entered = false;
      const pending = new Promise<void>((r) => (release = r));
      jest.spyOn(files, "rm").mockImplementation(async (path, options) => {
        if (String(path).startsWith(join(root, "attachment-image-"))) {
          entered = true;
          await pending;
        }
        return originalRm(path, options);
      });
      const f = fixture(
          undefined,
          20000,
          mode === "NATIVE_DEADLINE" ? 500 : 30000,
        ),
        work = native(f),
        outcome = work.then(
          () => ({ failed: false, code: undefined as string | undefined }),
          (error) => ({ failed: true, code: error.code as string | undefined }),
        );
      let closed = false;
      try {
        await wait(() => entered);
        if (mode === "ABORT") f.controller.abort();
        let probe: NodeJS.Timeout | undefined;
        const prompt = await Promise.race([
          outcome.then(() => true),
          new Promise<boolean>((r) => {
            probe = setTimeout(() => r(false), mode === "ABORT" ? 100 : 1500);
          }),
        ]).finally(() => {
          if (probe) clearTimeout(probe);
        });
        expect(prompt).toBe(true);
        expect((await outcome).failed).toBe(true);
        expect((await outcome).code).toBe(
          mode === "ABORT" ? "PROCESSING_CANCELLED" : "PROCESSING_TIMEOUT",
        );
        const quiet = f.scope
          .seal(async () => {})
          .then((p: any) => {
            closed = true;
            return p;
          });

        expect(closed).toBe(false);
        expect(f.scope.hasUnsettled).toBe(true);
        await expect(
          f.processor.process(input, {
            filename: "source.png",
            mime: "image/png",
          }),
        ).rejects.toThrow();
        release();
        await wait(() => f.scope.retryNativeRetirement());
        expect(verify(await quiet, f.scope, f.owner, "RETIREMENT")).toBe(true);
        expect(verify(await quiet, f.scope, f.owner, "SUCCESS")).toBe(false);
      } finally {
        release();
        await outcome;
      }
    },
  );
});
