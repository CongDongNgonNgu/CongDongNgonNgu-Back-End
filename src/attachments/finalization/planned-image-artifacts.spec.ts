import { randomUUID, createHash } from "node:crypto";
import sharp from "sharp";
import { AttachmentFinalizationLedger } from "./attachment-finalization-ledger";
import { createProcessorProof } from "./processor-proof";
let input: Buffer, output: Buffer;
beforeAll(async () => {
  input = await sharp({
    create: { width: 2, height: 2, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  output = await sharp(input).webp().toBuffer();
});
afterEach(() => jest.restoreAllMocks());
function fixture() {
  const actor = randomUUID(),
    id = randomUUID(),
    sourceId = randomUUID(),
    owner = randomUUID(),
    source = {
      locator: {
        attachmentId: id,
        objectId: sourceId,
        attemptId: randomUUID(),
        kind: "source" as const,
      },
      sha256: createHash("sha256").update(input).digest("hex"),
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
    source_object_id: sourceId,
    format: "IMAGE",
    expected_bytes: String(input.length),
    display_filename: "x.png",
    declared_mime: "image/png",
    normalized_object_id: null,
    thumbnail_object_id: null,
  };
  const inserts: any[] = [],
    query = jest.fn(async (sql: string, values?: any[]) => {
      if (sql.startsWith("INSERT INTO attachment_objects"))
        inserts.push(values);
      return { rows: [], rowCount: 0 };
    }),
    client = { query },
    objects = {
      claimPut: jest.fn(
        async (
          _c: any,
          attachmentId: string,
          objectId: string,
          _f: any,
          claimId: string,
        ) => {
          const values = inserts.find((v) => v[0] === objectId);
          return {
            attachmentId,
            objectId,
            claimId,
            attachmentVersion: 2,
            leaseOwner: owner,
            objectVersion: 1,
            manifest: {
              locator: {
                attachmentId,
                objectId,
                attemptId: values[2],
                kind: values[3],
              },
              sha256: values[4],
              sizeBytes: values[5],
            },
          };
        },
      ),
    },
    ledger = new AttachmentFinalizationLedger({} as any, objects as any),
    locked = jest.spyOn(ledger as any, "locked").mockResolvedValue(row);
  jest.spyOn(ledger as any, "source").mockResolvedValue(source);
  jest.spyOn(ledger as any, "singleton").mockResolvedValue(undefined);
  const proof = createProcessorProof(
    input,
    { filename: "x.png", mime: "image/png" },
    {
      format: "IMAGE",
      result: {
        normalized: output,
        thumbnail: output,
        width: 2,
        height: 2,
        thumbnailWidth: 2,
        thumbnailHeight: 2,
        peakRssBytes: 1000000,
      },
    },
    "ALLOW",
  );
  const planned = {
    format: "IMAGE",
    attemptId: randomUUID(),
    artifacts: {
      normalized: { objectId: randomUUID(), claimId: randomUUID() },
      thumbnail: { objectId: randomUUID(), claimId: randomUUID() },
    },
  };
  const bind = jest.fn(async (claim: any) => ({
    ...claim,
    supervisionId: randomUUID(),
  }));
  const prepare = (...args: any[]) =>
    (ledger.prepareArtifacts as any)(
      client,
      actor,
      fence,
      args.length > 1 && args[1] !== undefined ? args[1] : proof,
      args.length > 2 ? args[2] : bind,
      args.length ? args[0] : planned,
    );
  return { prepare, planned, query, locked, objects, inserts, bind };
}
it("prepares exactly both prelisted IMAGE variants under one attempt and binds both original supervisions before returning a plan", async () => {
  const f = fixture(),
    plan = await f.prepare();
  expect(f.inserts).toHaveLength(2);
  expect(f.bind).toHaveBeenCalledTimes(2);
  expect(f.objects.claimPut).toHaveBeenCalledTimes(2);
  for (const kind of ["normalized", "thumbnail"] as const) {
    const expected = f.planned.artifacts[kind],
      entry = f.inserts.find((v) => v[3] === kind);
    expect(entry[0]).toBe(expected.objectId);
    expect(entry[2]).toBe(f.planned.attemptId);
    expect(
      f.objects.claimPut.mock.calls.find((c) => c[2] === entry[0])?.[4],
    ).toBe(expected.claimId);
  }
  expect(plan.claims).toHaveLength(2);
});
it.each([
  "missing-thumbnail",
  "extra-variant",
  "duplicate-object",
  "duplicate-claim",
  "bad-attempt",
  "undefined",
  "null",
  "wrong-format",
  "getter",
] as const)(
  "rejects malformed closed IMAGE planned allocation before SQL: %s",
  async (mode) => {
    const f = fixture();
    let p: any = structuredClone(f.planned),
      getter = jest.fn(() => f.planned.attemptId);
    if (mode === "missing-thumbnail") delete p.artifacts.thumbnail;
    if (mode === "extra-variant")
      p.artifacts.other = { ...p.artifacts.normalized };
    if (mode === "duplicate-object")
      p.artifacts.thumbnail.objectId = p.artifacts.normalized.objectId;
    if (mode === "duplicate-claim")
      p.artifacts.thumbnail.claimId = p.artifacts.normalized.claimId;
    if (mode === "bad-attempt") p.attemptId = "invalid";
    if (mode === "undefined") p = undefined;
    if (mode === "null") p = null;
    if (mode === "wrong-format") p.format = "VIDEO";
    if (mode === "getter")
      Object.defineProperty(p, "attemptId", { enumerable: true, get: getter });
    await expect(f.prepare(p)).rejects.toThrow();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.locked).not.toHaveBeenCalled();
    expect(getter).not.toHaveBeenCalled();
  },
);
it("requires a native IMAGE proof and supervision binder without a random fallback", async () => {
  const f = fixture(),
    text = createProcessorProof(
      Buffer.from("abc"),
      { filename: "x.txt", mime: "text/plain" },
      { format: "TEXT" },
      "ALLOW",
    );
  await expect(f.prepare(f.planned, text)).rejects.toThrow();
  expect(f.locked).not.toHaveBeenCalled();
  await expect(f.prepare(f.planned, undefined, null)).rejects.toThrow();
  expect(f.locked).not.toHaveBeenCalled();
  expect(f.query).not.toHaveBeenCalled();
});
