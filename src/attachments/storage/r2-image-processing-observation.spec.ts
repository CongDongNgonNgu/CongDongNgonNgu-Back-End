import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { resolve } from "node:path";
import { HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { ImageProcessor } from "../processing/image-processor";
import {
  createImageProcessingObservationScope,
  createProcessingObservationScope,
  verifyProcessingQuiescence,
} from "./processing-quiescence-proof";
import { R2AttachmentStorage } from "./r2-attachment-storage";
const config = {
  classification: "approved-test" as const,
  endpoint: "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
  bucket: "congdongngonngu",
  accessKeyId: "synthetic",
  secretAccessKey: "synthetic",
};
function fixture(
  size = 65537,
  admit: (slot: string) => Promise<void> = async () => {},
) {
  const bytes = Buffer.alloc(size, 97),
    locator = {
      attachmentId: randomUUID(),
      attemptId: randomUUID(),
      objectId: randomUUID(),
      kind: "source" as const,
    },
    source = {
      locator,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      version: '"original"',
    },
    owner = {},
    signal = new AbortController().signal,
    deadline = performance.now() + 20000;
  const scope = createImageProcessingObservationScope({
    owner,
    source,
    signal,
    deadline,
    admit,
    processor: new ImageProcessor({ workerFile: resolve("not-dispatched.js") }),
    admitNative: async () => deadline,
  });
  scope.activate();
  const head = () => ({
    ContentLength: source.sizeBytes,
    ETag: source.version,
    Metadata: {
      "attachment-id": locator.attachmentId,
      "attempt-id": locator.attemptId,
      "object-id": locator.objectId,
      kind: "source",
      sha256: source.sha256,
    },
  });
  return { bytes, locator, source, owner, signal, deadline, scope, head };
}
const tick = () => new Promise<void>((r) => setImmediate(r));
describe("IMAGE profile through original R2 SDK observation", () => {
  it("reads a source above TEXT cap through fresh original HEAD and GET and exact body closure", async () => {
    const calls: string[] = [],
      f = fixture(65537, async (slot) => {
        calls.push(slot);
      }),
      send = jest.fn(async (c: unknown) =>
        c instanceof HeadObjectCommand
          ? f.head()
          : { ...f.head(), Body: Readable.from([f.bytes]) },
      ),
      storage = new R2AttachmentStorage(config, { send, destroy: () => {} });
    expect(() =>
      createProcessingObservationScope({
        owner: {},
        source: f.source,
        signal: f.signal,
        deadline: f.deadline,
        admit: async () => {},
      }),
    ).toThrow();
    try {
      const response = await storage.openReadObserved(f.source, {
        headTicket: f.scope.readTicket("SOURCE_PREFLIGHT_HEAD"),
        getTicket: f.scope.readTicket("SOURCE_GET"),
      });
      const chunks: Buffer[] = [];
      for await (const c of response.body) chunks.push(Buffer.from(c));
      expect(Buffer.concat(chunks)).toEqual(f.bytes);
      await finished(response.body, { cleanup: true });
      expect(response.body.closed).toBe(true);
      expect(calls).toEqual(["SOURCE_PREFLIGHT_HEAD", "SOURCE_GET"]);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
      const q = await f.scope.seal(async () => {});
      expect(
        verifyProcessingQuiescence(q, f.scope, f.owner, "RETIREMENT"),
      ).toBe(true);
      expect(verifyProcessingQuiescence(q, f.scope, f.owner, "SUCCESS")).toBe(
        false,
      );
    } finally {
      storage.close();
      await f.scope.seal(async () => {});
      f.scope.release();
    }
  });
  it("admits hidden IMAGE GET independently and preserves fresh denial before SDK dispatch", async () => {
    const denied = Error("original native denial"),
      f = fixture(65537, async (slot) => {
        if (slot === "SOURCE_GET") throw denied;
      }),
      send = jest.fn(async () => f.head()),
      storage = new R2AttachmentStorage(config, { send, destroy: () => {} });
    try {
      await expect(
        storage.openReadObserved(f.source, {
          headTicket: f.scope.readTicket("SOURCE_PREFLIGHT_HEAD"),
          getTicket: f.scope.readTicket("SOURCE_GET"),
        }),
      ).rejects.toBe(denied);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      storage.close();
      await f.scope.seal(async () => {});
      f.scope.release();
    }
  });
  it("retains an unexpected IMAGE HEAD response body until actual original close after seal", async () => {
    let done = false,
      release!: (e: Error | null) => void,
      begin!: () => void;
    const closing = new Promise<void>((r) => (begin = r)),
      body = new Readable({
        read() {},
        destroy(_e, cb) {
          release = cb;
          begin();
        },
      }),
      f = fixture(),
      send = jest.fn(async () => ({ ...f.head(), Body: body })),
      storage = new R2AttachmentStorage(config, { send, destroy: () => {} });
    try {
      const pending = storage
        .headObserved(f.locator, f.scope.readTicket("SOURCE_PREFLIGHT_HEAD"))
        .catch((error) => error);
      await closing;
      const quiet = f.scope
        .seal(async () => {})
        .then((p) => {
          done = true;
          return p;
        });
      f.scope.release();
      await tick();
      expect(done).toBe(false);
      expect(body.closed).toBe(false);
      expect(typeof release).toBe("function");
      release(null);
      await pending;
      const p = await quiet;
      expect(body.closed).toBe(true);
      expect(
        verifyProcessingQuiescence(p, f.scope, f.owner, "RETIREMENT"),
      ).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      storage.close();
      if (release && !body.closed) release(null);
      await f.scope.seal(async () => {});
      f.scope.release();
    }
  });
});
