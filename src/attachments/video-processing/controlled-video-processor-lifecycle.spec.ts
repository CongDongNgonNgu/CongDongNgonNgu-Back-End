import { createHash } from "node:crypto";
import sharp from "sharp";
import * as jobs from "./whole-video-job";
import * as images from "../validation/image";
import * as mp4 from "../video/mp4";
import { stripImageMetadata } from "../processing/strip-image-metadata";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { ControlledVideoProcessor } from "./controlled-video-processor";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
let jpeg: Buffer;
beforeAll(async () => {
  jpeg = stripImageMetadata(
    await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer(),
    "jpeg",
  ).bytes;
});
afterEach(() => jest.restoreAllMocks());
// Explicit module mock tests the adapter state machine, never actual native/resource evidence.
function fixture(mode = "success") {
  const source = Buffer.from(syntheticMp4.videoOnly.base64, "base64"),
    structure = mp4.validateMp4Structure(source, {
      filename: "x.mp4",
      mime: "video/mp4",
    });
  let close!: () => void;
  const original = new Promise<any>((resolve) => {
      close = () =>
        resolve(mode === "foreign-receipt" ? Object.freeze({}) : receipt);
    }),
    receipt = Object.freeze({}),
    invocation = Object.freeze({});
  let closed = false,
    observed = false,
    options!: jobs.WholeVideoJobPreparation;
  const result = Object.freeze({
    normalized: Buffer.from(source),
    thumbnail: Buffer.from(jpeg),
    sourceSha256: sha(source),
    normalizedSha256: sha(source),
    thumbnailSha256: sha(jpeg),
    width: structure.width,
    height: structure.height,
    durationSeconds: structure.durationSeconds,
    thumbnailWidth: 2,
    thumbnailHeight: 2,
    resourceAcceptance:
      mode === "no-resource" ? "PENDING" : "OBSERVED_LIMITS_VERIFIED",
    observedPeakRssBytes: 123456,
    scratchReservationBytes: 8192,
  }) as jobs.WholeVideoJobResult;
  const actualClose = () => {
    closed = true;
    close();
  };
  const job = {
    prepare: jest.fn((_b: Buffer, o: jobs.WholeVideoJobPreparation) => {
      options = o;
      return invocation;
    }),
    observeOriginal: jest.fn(() => {
      observed = true;
      return original;
    }),
    run: jest.fn(async () => {
      expect(observed).toBe(true);
      await options.admitWorkerBroker();
      await options.admitWorker();
      if (mode === "failure") throw Error("FOREGROUND_FAILURE");
      if (mode !== "pending") actualClose();
      return result;
    }),
    retire: jest.fn(),
    inspectClosure: jest.fn((h: any, r: any) => {
      if (h !== invocation || r !== receipt || !closed)
        throw Error("FOREIGN_RECEIPT");
      return "OWNED_JOB_CLOSED" as const;
    }),
    hasUnsettled: jest.fn(() => !closed),
    inspectResult: jest.fn((h: any, r: any, v: any) => {
      if (
        h !== invocation ||
        r !== receipt ||
        v !== result ||
        !closed ||
        sha(v.normalized) !== v.normalizedSha256 ||
        sha(v.thumbnail) !== v.thumbnailSha256
      )
        throw Error("FOREIGN_RESULT");
      return {
        sourceSha256: result.sourceSha256,
        normalizedSha256: result.normalizedSha256,
        thumbnailSha256: result.thumbnailSha256,
        observedPeakRssBytes: 123456,
        scratchReservationBytes: 8192,
      };
    }),
  };
  jest.spyOn(jobs, "createWholeVideoJob").mockReturnValue(job as any);
  const processor = new ControlledVideoProcessor({} as any),
    owner = {},
    signal = new AbortController().signal,
    deadline = performance.now() + 10000;
  const gates = {
    owner,
    signal,
    deadline,
    admitWorkerBroker: jest.fn(async () => deadline),
    admitWorker: jest.fn(async () => deadline),
    admitNativeBroker: jest.fn(
      async (_t: any, _r: any, limit: number) => limit,
    ),
    admitNativeCommand: jest.fn(
      async (_t: any, _r: any, limit: number) => limit,
    ),
  };
  const prepare = () =>
    processor.prepareObserved(
      source,
      { filename: "x.mp4", mime: "video/mp4" },
      gates,
    );
  return {
    source,
    processor,
    owner,
    deadline,
    gates,
    job,
    result,
    prepare,
    close: actualClose,
    get options() {
      return options;
    },
  };
}
it("registers one original observer before gates, verifies exact actual result and rejects copied capabilities", async () => {
  const f = fixture(),
    h = f.prepare(),
    original = f.processor.observeOriginal(h);
  expect(f.job.observeOriginal).toHaveBeenCalledTimes(1);
  expect(f.processor.observeOriginal(h)).toBe(original);
  expect(f.gates.admitWorker).not.toHaveBeenCalled();
  const result = await f.processor.runObserved(h),
    receipt = await original;
  expect(f.processor.inspectClosure(h, receipt)).toBe("OWNED_VIDEO_CLOSED");
  expect(() => f.processor.inspectClosure(h, { ...receipt })).toThrow();
  expect(f.processor.verifyObserved(h, f.owner, "SUCCESS", result)).toBe(true);
  expect(f.processor.verifyObserved({ ...h }, f.owner, "SUCCESS", result)).toBe(
    false,
  );
  expect(f.processor.verifyObserved(h, {}, "SUCCESS", result)).toBe(false);
  expect(f.processor.verifyObserved(h, f.owner, "SUCCESS", { ...result })).toBe(
    false,
  );
  const ticket = {} as any,
    request = Object.freeze({
      kind: "SOURCE_PROBE",
      sequence: 3,
      nonce: "a".repeat(64),
    });
  await f.options.admitNativeBroker(ticket, request, f.deadline);
  expect(f.gates.admitNativeBroker).toHaveBeenCalledWith(
    ticket,
    request,
    f.deadline,
  );
  result.thumbnail.fill(0);
  expect(f.processor.verifyObserved(h, f.owner, "SUCCESS", result)).toBe(false);
});
it("does not return a result or release busy while original closure remains pending", async () => {
  const f = fixture("pending"),
    h = f.prepare();
  let settled = false;
  const result = f.processor.runObserved(h).finally(() => {
    settled = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  expect(() => f.prepare()).toThrow();
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(false);
  f.close();
  const value = await result;
  expect(f.processor.verifyObserved(h, f.owner, "SUCCESS", value)).toBe(true);
});
it("foreground failure cannot release busy or become late success, but genuine late closure can prove retirement", async () => {
  const f = fixture("failure"),
    h = f.prepare();
  await expect(f.processor.runObserved(h)).rejects.toThrow(
    "FOREGROUND_FAILURE",
  );
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(false);
  expect(() => f.prepare()).toThrow();
  f.close();
  await f.processor.observeOriginal(h);
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(true);
  expect(
    f.processor.verifyObserved(h, f.owner, "SUCCESS", f.result as any),
  ).toBe(false);
});
it("unused retirement still waits for the actual original receipt", async () => {
  const f = fixture(),
    h = f.prepare();
  f.processor.retireObserved(h);
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(false);
  expect(f.job.run).not.toHaveBeenCalled();
  f.close();
  await f.processor.observeOriginal(h);
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(true);
  await expect(f.processor.runObserved(h)).rejects.toThrow();
});
it("rejects missing actual resource acceptance even with structurally valid bytes", async () => {
  const f = fixture("no-resource"),
    h = f.prepare();
  await expect(f.processor.runObserved(h)).rejects.toThrow();
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(true);
});
it("final validation cannot cross the actual shortened worker gate deadline", async () => {
  const f = fixture(),
    limit = performance.now() + 1000;
  f.gates.admitWorkerBroker.mockResolvedValue(limit);
  f.gates.admitWorker.mockResolvedValue(limit);
  const h = f.prepare(),
    original = images.validateImageStructure;
  jest.spyOn(images, "validateImageStructure").mockImplementation((...args) => {
    const value = original(...args);
    jest.spyOn(performance, "now").mockReturnValue(limit + 1);
    return value;
  });
  await expect(f.processor.runObserved(h)).rejects.toThrow();
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(true);
});
it("captures original deadline before declaration validation and never prepares a child after it expires", () => {
  const f = fixture(),
    original = mp4.validateMp4Structure;
  jest.spyOn(mp4, "validateMp4Structure").mockImplementation((...args) => {
    const value = original(...args);
    jest.spyOn(performance, "now").mockReturnValue(f.deadline + 1);
    return value;
  });
  expect(() => f.prepare()).toThrow();
  expect(f.job.prepare).not.toHaveBeenCalled();
});
it("rejects startup preparation accessors without executing them", () => {
  const f = fixture();
  let calls = 0;
  Object.defineProperty(f.gates, "admitWorker", {
    enumerable: true,
    get() {
      calls++;
      return () => Promise.resolve(f.deadline);
    },
  });
  expect(() => f.prepare()).toThrow();
  expect(calls).toBe(0);
  expect(f.job.prepare).not.toHaveBeenCalled();
});

it("never accepts a forged original job closure as adapter retirement", async () => {
  const f = fixture("foreign-receipt"),
    h = f.prepare();
  await expect(f.processor.runObserved(h)).rejects.toThrow("FOREIGN_RECEIPT");
  expect(f.processor.verifyObserved(h, f.owner, "RETIREMENT")).toBe(false);
  expect(() => f.prepare()).toThrow();
});
it('seals future VIDEO preparation permanently without clearing an original busy invocation',async()=>{
 const f=fixture(),invocation=f.prepare();
 expect((f.processor as any).sealResourcePhase()).toBe(false);
 expect(()=>f.prepare()).toThrow();
 f.processor.retireObserved(invocation);f.close();
 await f.processor.observeOriginal(invocation);
 expect((f.processor as any).sealResourcePhase()).toBe(true);
 expect(()=>f.prepare()).toThrow();
});
