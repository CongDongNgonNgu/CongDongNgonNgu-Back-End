import { randomUUID, createHash } from "node:crypto";
import sharp from "sharp";
import { AttachmentFinalizationLedger } from "./attachment-finalization-ledger";
import * as proofs from "./processor-proof";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { validateMp4Structure } from "../video/mp4";
import { stripImageMetadata } from "../processing/strip-image-metadata";
let thumbnail: Buffer;
beforeAll(async () => {
  thumbnail = stripImageMetadata(
    await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer(),
    "jpeg",
  ).bytes;
});
afterEach(() => jest.restoreAllMocks());
function fixture() {
  const input = Buffer.from(syntheticMp4.videoOnly.base64, "base64"),
    metadata = validateMp4Structure(input, {
      filename: "x.mp4",
      mime: "video/mp4",
    }),
    hash = createHash("sha256").update(input).digest("hex"),
    actor = randomUUID(),
    id = randomUUID(),
    owner = randomUUID();
  const source = {
      locator: {
        attachmentId: id,
        objectId: randomUUID(),
        attemptId: randomUUID(),
        kind: "source" as const,
      },
      sha256: hash,
      sizeBytes: input.length,
      version: '"source"',
    },
    fence = {
      attachmentId: id,
      attachmentVersion: 2,
      leaseOwner: owner,
      source,
    };
  const row = {
    id,
    state: "PENDING",
    pending_slot_held: true,
    lease_valid: true,
    lease_owner: owner,
    version: "2",
    source_object_id: source.locator.objectId,
    format: "VIDEO",
    expected_bytes: String(input.length),
    display_filename: "x.mp4",
    declared_mime: "video/mp4",
    normalized_object_id: null,
    thumbnail_object_id: null,
  };
  const inserts: any[] = [],
    query = jest.fn(async (sql: string, values?: any[]) => {
      if (sql.startsWith("INSERT INTO attachment_objects"))
        inserts.push(values);
      return { rows: [], rowCount: 0 };
    });
  const objects = {
    claimPut: jest.fn(
      async (
        _c: any,
        attachmentId: string,
        objectId: string,
        _f: any,
        claimId: string,
      ) => {
        const v = inserts.find((v) => v[0] === objectId);
        return {
          attachmentId,
          objectId,
          claimId,
          leaseOwner: owner,
          attachmentVersion: 2,
          objectVersion: 1,
          manifest: {
            locator: { attachmentId, objectId, attemptId: v[2], kind: v[3] },
            sha256: v[4],
            sizeBytes: v[5],
          },
        };
      },
    ),
  };
  const ledger = new AttachmentFinalizationLedger({} as any, objects as any),
    locked = jest.spyOn(ledger as any, "locked").mockResolvedValue(row);
  jest.spyOn(ledger as any, "source").mockResolvedValue(source);
  jest.spyOn(ledger as any, "singleton").mockResolvedValue(undefined);
  const proof = proofs.createProcessorProof(
    input,
    { filename: "x.mp4", mime: "video/mp4" },
    {
      format: "VIDEO",
      result: {
        normalized: input,
        thumbnail,
        width: metadata.width,
        height: metadata.height,
        durationSeconds: metadata.durationSeconds,
        thumbnailWidth: 2,
        thumbnailHeight: 2,
        peakRssBytes: 1000000,
        nativeRssObserved: true,
      },
    },
    "ALLOW",
  );
  const planned = {
      format: "VIDEO" as const,
      attemptId: randomUUID(),
      artifacts: {
        normalized: { objectId: randomUUID(), claimId: randomUUID() },
        thumbnail: { objectId: randomUUID(), claimId: randomUUID() },
      },
    },
    bind = jest.fn(async (c: any) => c);
  const prepare = (...args: unknown[]) =>
    (ledger.prepareArtifacts as any)(
      { query },
      actor,
      fence,
      proof,
      args.length > 1 ? args[1] : bind,
      args.length ? args[0] : planned,
    );
  return { proof, planned, bind, objects, inserts, query, locked, prepare };
}
it("uses all exact configured VIDEO allocation IDs, without random fallback, for MP4 and JPEG", async () => {
  const f = fixture(),
    result = await f.prepare();
  expect(result.claims).toHaveLength(2);
  expect(f.bind).toHaveBeenCalledTimes(2);
  for (const kind of ["normalized", "thumbnail"] as const) {
    const v = f.inserts.find((v) => v[3] === kind),
      p = f.planned.artifacts[kind];
    expect(v[0]).toBe(p.objectId);
    expect(v[2]).toBe(f.planned.attemptId);
    expect(v[6]).toBe(kind === "normalized" ? "video/mp4" : "image/jpeg");
    expect(
      f.objects.claimPut.mock.calls.find((c) => c[2] === p.objectId)?.[4],
    ).toBe(p.claimId);
  }
});
it.each([
  "missing-thumbnail",
  "wrong-format",
  "duplicate-claim",
  "undefined",
  "no-binder",
  "over-normal-cap",
  "over-thumbnail-cap",
])(
  "rejects configured VIDEO invalid graph/proof before SQL %s",
  async (mode) => {
    const f = fixture();
    let p: any = structuredClone(f.planned),
      bind: any = f.bind;
    if (mode === "missing-thumbnail") delete p.artifacts.thumbnail;
    if (mode === "wrong-format") p.format = "IMAGE";
    if (mode === "duplicate-claim")
      p.artifacts.thumbnail.claimId = p.artifacts.normalized.claimId;
    if (mode === "undefined") p = undefined;
    if (mode === "no-binder") bind = null;
    if (mode.startsWith("over-")) {
      const facts = proofs.processorProofFacts(f.proof),
        kind = mode === "over-normal-cap" ? "normalized" : "thumbnail";
      jest
        .spyOn(proofs, "processorProofFacts")
        .mockReturnValue({
          ...facts,
          artifacts: facts.artifacts.map((a) =>
            a.variant === kind
              ? { ...a, sizeBytes: kind === "normalized" ? 3145729 : 262145 }
              : a,
          ),
        });
    }
    const invoke = () => f.prepare(p, bind);
    await expect(invoke()).rejects.toThrow();
    expect(f.locked).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  },
);
