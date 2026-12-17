import { randomUUID, createHash } from "node:crypto";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import {
  createProcessingObservationScope,
  verifyProcessingQuiescence,
  admitProcessingRead,
  startProcessingRead,
  processingReadResponse,
  processingReadRejected,
  validateProcessingRead,
  type ProcessingReadSlot,
} from "./processing-quiescence-proof";
import {
  createPutSupervisionAuthority,
  createPutLocalClosure,
} from "./put-supervision-proof";
import type { AttachmentPutClaim } from "../attachment-object-ledger";
const bytes = Buffer.from("abc"),
  source = {
    locator: {
      attachmentId: randomUUID(),
      objectId: randomUUID(),
      attemptId: randomUUID(),
      kind: "source" as const,
    },
    sizeBytes: 3,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    version: '"source"',
  };
function fixture(admit: () => Promise<void> = async () => {}) {
  const owner = Object.freeze({}),
    controller = new AbortController();
  const scope = createProcessingObservationScope({
    owner,
    source,
    deadline: performance.now() + 30000,
    signal: controller.signal,
    admit,
  });
  return { owner, scope, controller };
}
const tick = () => new Promise<void>((r) => setImmediate(r));
describe("original processing observations, never foreground timeout proof", () => {
  it("seals an unactivated attempt for retirement but never READY and rejects copied/foreign proof", async () => {
    const f = fixture();
    const proof = await f.scope.seal(async () => {});
    expect(
      verifyProcessingQuiescence(proof, f.scope, f.owner, "RETIREMENT"),
    ).toBe(true);
    expect(verifyProcessingQuiescence(proof, f.scope, f.owner, "SUCCESS")).toBe(
      false,
    );
    expect(
      verifyProcessingQuiescence({ ...proof }, f.scope, f.owner, "RETIREMENT"),
    ).toBe(false);
    expect(verifyProcessingQuiescence(proof, f.scope, {}, "RETIREMENT")).toBe(
      false,
    );
    expect(() => f.scope.activate()).toThrow();
    f.scope.release();
  });
  it("requires activation and one-use original tickets, exact method/locator and bounded slot names", async () => {
    const f = fixture();
    const t = f.scope.readTicket("SOURCE_GET");
    await expect(
      admitProcessingRead(t, "GET", source.locator),
    ).rejects.toThrow();
    f.scope.activate();
    expect(() => f.scope.readTicket("SOURCE_GET")).toThrow();
    expect(() => f.scope.readTicket("fifth" as never)).toThrow();
    const h = f.scope.readTicket("SOURCE_PREFLIGHT_HEAD");
    await expect(
      admitProcessingRead({ ...h }, "HEAD", source.locator),
    ).rejects.toThrow();
    await expect(
      admitProcessingRead(h, "GET", source.locator),
    ).rejects.toThrow();
    await f.scope.seal(async () => {});
    f.scope.release();
  });
  it("preserves the original admission failure and denies SDK start after sealing during admission", async () => {
    const denied = Error("native-session"),
      a = fixture(async () => {
        throw denied;
      });
    a.scope.activate();
    await expect(
      admitProcessingRead(
        a.scope.readTicket("SOURCE_GET"),
        "GET",
        source.locator,
      ),
    ).rejects.toBe(denied);
    await a.scope.seal(async () => {});
    a.scope.release();
    let resume!: () => void;
    const f = fixture(() => new Promise<void>((r) => (resume = r)));
    f.scope.activate();
    const pending = admitProcessingRead(
      f.scope.readTicket("SOURCE_GET"),
      "GET",
      source.locator,
    );
    await Promise.resolve();
    const quiet = f.scope.seal(async () => {});
    resume();
    await expect(pending).rejects.toThrow();
    expect(
      verifyProcessingQuiescence(await quiet, f.scope, f.owner, "RETIREMENT"),
    ).toBe(true);
    f.scope.release();
  });
  it("retains original SDK work and late actual body closure after seal/release", async () => {
    const f = fixture();
    f.scope.activate();
    const read = await admitProcessingRead(
      f.scope.readTicket("SOURCE_GET"),
      "GET",
      source.locator,
    );
    startProcessingRead(read);
    let done = false;
    const quiet = f.scope
      .seal(async () => {})
      .then((p) => {
        done = true;
        return p;
      });
    f.scope.release();
    await tick();
    expect(done).toBe(false);
    let close!: () => void;
    const body = new Readable({
      read() {},
      destroy(error, cb) {
        close = () => cb(error);
      },
    });
    processingReadResponse(read, body);
    body.destroy();
    await tick();
    expect(done).toBe(false);
    expect(f.scope.hasUnsettled).toBe(true);
    close();
    const proof = await quiet;
    expect(
      verifyProcessingQuiescence(proof, f.scope, f.owner, "RETIREMENT"),
    ).toBe(true);
    expect(verifyProcessingQuiescence(proof, f.scope, f.owner, "SUCCESS")).toBe(
      false,
    );
  });
  it("does not settle an original moderation task by sealing or requesting abort", async () => {
    const f = fixture();
    f.scope.activate();
    let finish!: (v: "ALLOW") => void;
    const work = f.scope.observeModeration(
      () => new Promise((r) => (finish = r)),
    );
    await tick();
    let quiet = false;
    const proof = f.scope
      .seal(async () => {})
      .then((p) => {
        quiet = true;
        return p;
      });
    f.controller.abort();
    await tick();
    expect(quiet).toBe(false);
    finish("ALLOW");
    await work;
    expect(
      verifyProcessingQuiescence(await proof, f.scope, f.owner, "RETIREMENT"),
    ).toBe(true);
    f.scope.release();
  });
  it("requires actual successful four reads, normalized original PUT receipt and ALLOW for READY", async () => {
    const f = fixture();
    f.scope.activate();
    const locator = {
        ...source.locator,
        objectId: randomUUID(),
        attemptId: randomUUID(),
        kind: "normalized" as const,
      },
      a = createPutSupervisionAuthority(locator),
      receipt = { ...source, locator, version: '"normalized"' },
      claim: AttachmentPutClaim = {
        attachmentId: locator.attachmentId,
        objectId: locator.objectId,
        claimId: randomUUID(),
        attachmentVersion: 1,
        leaseOwner: randomUUID(),
        objectVersion: 1,
        supervisionId: a.handle.id,
        manifest: { locator, sizeBytes: 3, sha256: source.sha256 },
      };
    const closed = await createPutLocalClosure(claim, a.handle, async () => {});
    expect(() => f.scope.bindNormalized(claim, a.handle, closed)).toThrow();
    a.start();
    a.recordReceipt(receipt);
    a.settle();
    f.scope.bindNormalized(claim, a.handle, closed);
    for (const slot of [
      "SOURCE_PREFLIGHT_HEAD",
      "SOURCE_GET",
      "SOURCE_PUBLICATION_HEAD",
      "NORMALIZED_PUBLICATION_HEAD",
    ] as ProcessingReadSlot[]) {
      const expected =
          slot === "NORMALIZED_PUBLICATION_HEAD" ? receipt : source,
        read = await admitProcessingRead(
          f.scope.readTicket(slot),
          slot === "SOURCE_GET" ? "GET" : "HEAD",
          expected.locator,
        );
      startProcessingRead(read);
      if (slot === "SOURCE_GET") {
        const body = Readable.from([bytes]);
        processingReadResponse(read, body);
        body.resume();
        await finished(body, { cleanup: true });
      } else processingReadResponse(read, undefined);
      validateProcessingRead(read, expected);
    }
    await f.scope.observeModeration(async () => "ALLOW");
    const proof = await f.scope.seal(async () => {});
    expect(verifyProcessingQuiescence(proof, f.scope, f.owner, "SUCCESS")).toBe(
      true,
    );
    f.scope.release();
    a.handle.release();
  });
  it("retains admission/body/moderation deadline without resetting it across stages", async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      f.scope.activate();
      jest.advanceTimersByTime(30000);
      await expect(
        admitProcessingRead(
          f.scope.readTicket("SOURCE_GET"),
          "GET",
          source.locator,
        ),
      ).rejects.toThrow();
      expect(f.scope.signal.aborted).toBe(true);
      await f.scope.seal(async () => {});
      f.scope.release();
    } finally {
      jest.useRealTimers();
    }
  });
  it("actual rejected SDK settles only its read, and failed local closure cannot mint a proof", async () => {
    const f = fixture();
    f.scope.activate();
    const r = await admitProcessingRead(
      f.scope.readTicket("SOURCE_GET"),
      "GET",
      source.locator,
    );
    startProcessingRead(r);
    const quiet = f.scope.seal(async () => {});
    processingReadRejected(r);
    expect(
      verifyProcessingQuiescence(await quiet, f.scope, f.owner, "RETIREMENT"),
    ).toBe(true);
    f.scope.release();
    const other = fixture();
    await expect(
      other.scope.seal(async () => {
        throw Error("not-closed");
      }),
    ).rejects.toThrow("not-closed");
    other.scope.release();
  });
});

it("does not replace the original observation scope for the same private owner after release", async () => {
  const owner = Object.freeze({}),
    controller = new AbortController(),
    options = {
      owner,
      source,
      deadline: performance.now() + 30000,
      signal: controller.signal,
      admit: async () => {},
    };
  const scope = createProcessingObservationScope(options);
  scope.release();
  expect(() => createProcessingObservationScope(options)).toThrow();
  await scope.seal(async () => {});
});

it("distinguishes a genuinely blocked never-dispatched attempt from activated but unused quiet scope", async () => {
  const blocked = fixture(),
    proof = await blocked.scope.seal(async () => {});
  expect(
    verifyProcessingQuiescence(
      proof,
      blocked.scope,
      blocked.owner,
      "NEVER_DISPATCHED",
    ),
  ).toBe(true);
  blocked.scope.release();
  const active = fixture();
  active.scope.activate();
  const quiet = await active.scope.seal(async () => {});
  expect(
    verifyProcessingQuiescence(quiet, active.scope, active.owner, "RETIREMENT"),
  ).toBe(true);
  expect(
    verifyProcessingQuiescence(
      quiet,
      active.scope,
      active.owner,
      "NEVER_DISPATCHED",
    ),
  ).toBe(false);
  active.scope.release();
});
