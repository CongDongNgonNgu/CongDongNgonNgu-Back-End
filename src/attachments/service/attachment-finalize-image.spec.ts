import { syntheticMp4 } from "../video/synthetic-fixtures";
import { validateMp4Structure } from "../video/mp4";
import { stripImageMetadata } from "../processing/strip-image-metadata";
import { randomUUID, createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { PoolClient } from "pg";
import * as drafts from "../initiation/attachment-draft-repository";
import { AttachmentFinalizeService } from "./attachment-finalize-service";
import { AttachmentPutSession } from "./attachment-put-session";
import { processorProofArtifacts } from "../finalization/processor-proof";
import {
  createPutSupervisionAuthority,
  createPlannedPutSupervisionIdentity,
} from "../storage/put-supervision-proof";
const caps = { enabled: true, text: true, image: true, video: false };
const request = () => ({
  actorId: "actor",
  attachmentId: "attachment",
  reauthorize: jest.fn(async () => {}),
});
function routes() {
  const imageContext = Object.freeze({}),
    textContext = Object.freeze({});
  const dto = { state: "READY" };
  const images = {
    owns: jest.fn((v: unknown) => v === imageContext),
    run: jest.fn(async () => dto),
    retryRetirements: jest.fn(async () => ({ remaining: 2 })),
  };
  const text = {
    owns: jest.fn((v: unknown) => v === textContext),
    run: jest.fn(async () => dto),
    retryRetirements: jest.fn(async () => ({ remaining: 1 })),
  };
  const service = new AttachmentFinalizeService({} as any, {} as any, caps, {
    controlled: text,
    controlledImages: images,
  } as any);
  return { imageContext, textContext, dto, images, text, service };
}
afterEach(() => jest.restoreAllMocks());
it("routes only original IMAGE context to IMAGE executor and original TEXT to TEXT", async () => {
  const f = routes(),
    r = request();
  await expect(f.service.finalize(r, f.imageContext as any)).resolves.toBe(
    f.dto,
  );
  expect(f.images.run).toHaveBeenCalledWith(
    f.imageContext,
    { actorId: r.actorId, attachmentId: r.attachmentId },
    r.reauthorize,
    expect.any(Function),
  );
  expect(f.text.run).not.toHaveBeenCalled();
  await f.service.finalize(r, f.textContext as any);
  expect(f.text.run).toHaveBeenCalledTimes(1);
});
it.each(["copy", "absent", "foreign"])(
  "rejects %s context without any configured producer fallback",
  async (kind) => {
    const f = routes();
    const context =
      kind === "absent"
        ? undefined
        : kind === "copy"
          ? { ...f.imageContext }
          : {};
    await expect(f.service.finalize(request(), context as any)).rejects.toThrow(
      "Attachments unavailable",
    );
    expect(f.images.run).not.toHaveBeenCalled();
    expect(f.text.run).not.toHaveBeenCalled();
  },
);
it("accepts IMAGE-only installation and retries both original registries when configured together", async () => {
  const f = routes();
  await expect(f.service.retryControlledRetirements()).resolves.toEqual({
    remaining: 3,
  });
  expect(f.images.retryRetirements).toHaveBeenCalledTimes(1);
  const imageOnly = new AttachmentFinalizeService({} as any, {} as any, caps, {
    controlledImages: f.images,
  } as any);
  await expect(
    imageOnly.finalize(request(), f.imageContext as any),
  ).resolves.toBe(f.dto);
});
it("snapshots original moderation for an IMAGE-only installation", async () => {
  const original = jest.fn(async () => "ALLOW"),
    policy = { review: original },
    f = routes();
  const service = new AttachmentFinalizeService({} as any, {} as any, caps, {
    controlledImages: f.images,
    moderation: policy,
  } as any);
  policy.review = jest.fn(async () => "REJECT");
  const access = {
    scope: { observeModeration: async (work: () => Promise<string>) => work() },
  };
  await expect(
    (service as any).review(
      { attachmentId: "attachment", format: "IMAGE", artifacts: [] },
      undefined,
      () => {},
      access,
    ),
  ).resolves.toBe("ALLOW");
  expect(original).toHaveBeenCalledTimes(1);
  expect(policy.review).not.toHaveBeenCalled();
});
async function imageExecution(rowFormat = "IMAGE", selectedFormat: "IMAGE" | "VIDEO" = "IMAGE") {
  const sharp = (await import("sharp")).default,
    imageBytes = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer(),
    webp = await sharp(imageBytes).webp().toBuffer();
  const bytes = selectedFormat === "VIDEO" ? Buffer.from(syntheticMp4.videoOnly.base64,"base64") : imageBytes;
  const metadata = selectedFormat === "VIDEO" ? validateMp4Structure(bytes,{filename:"x.mp4",mime:"video/mp4"}) : undefined;
  const jpeg = selectedFormat === "VIDEO" ? stripImageMetadata(await sharp(imageBytes).jpeg().toBuffer(),"jpeg").bytes : webp;
  const result = {
    normalized: selectedFormat === "VIDEO" ? Buffer.from(bytes) : webp,
    thumbnail: jpeg,
    width: metadata?.width ?? 2,
    height: metadata?.height ?? 2,
    durationSeconds: metadata?.durationSeconds ?? 1,
    nativeRssObserved: selectedFormat === "VIDEO",
    thumbnailWidth: 2,
    thumbnailHeight: 2,
    peakRssBytes: 1000000,
  };
  const client = {
    query: jest.fn(async () => ({
      rows: [{ declared_mime: selectedFormat === "VIDEO" ? "video/mp4" : "image/png", lease_owner: null }],
      rowCount: 1,
    })),
  } as unknown as PoolClient;
  const source = {
    locator: {
      attachmentId: "attachment",
      attemptId: randomUUID(),
      objectId: randomUUID(),
      kind: "source",
    },
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    version: '"source"',
  };
  const tuples: Record<string, any> = Object.fromEntries(
    ["normalized", "thumbnail"].map((kind) => [
      kind,
      {
        objectId: randomUUID(),
        attemptId: "shared-attempt",
        claimId: randomUUID(),
        supervisionId: randomUUID(),
      },
    ]),
  );
  for (const t of Object.values(tuples))
    Object.assign(t, {
      supervisionIdentity: createPlannedPutSupervisionIdentity(t.supervisionId),
    });
  const scope = {
    runImage: jest.fn(async () => result),
    runVideo: jest.fn(async () => result),
    observeModeration: async (work: () => Promise<string>) => work(),
    readTicket: jest.fn((slot: string) => slot),
    bindNormalized: jest.fn(),
    bindThumbnail: jest.fn(),
    seal: jest.fn(async () => ({})),
    sealSuccess: jest.fn(async () => ({})),
  };
  const access = {
    format: selectedFormat,
    ids: { processingOwner: "owner", ...tuples.normalized },
    artifacts: tuples,
    scope,
    signal: new AbortController().signal,
    stage: async (work: (c: PoolClient) => Promise<any>) => work(client),
    claim: async (work: (c: PoolClient) => Promise<any>) => work(client),
    admitPut: jest.fn(async () => {}),
    registerClaim: jest.fn(),
    publish: jest.fn(
      async (
        _proof: unknown,
        work: (c: PoolClient, ensure: () => Promise<void>) => Promise<any>,
      ) => work(client, async () => {}),
    ),
    failure: jest.fn(async () => {}),
  };
  const storage = {
      openReadObserved: jest.fn(async () => ({
        ...source,
        responseBytes: bytes.length,
        body: Readable.from([bytes]),
      })),
      headObserved: jest.fn(async () => source),
    },
    ordinary = jest.fn(async () => {
      throw Error("ordinary processor must not run");
    });
  const service = new AttachmentFinalizeService(
      {} as any,
      storage as any,
      { ...caps, video: selectedFormat === "VIDEO" },
      { ...(selectedFormat === "VIDEO" ? {controlledVideos:{}} : {controlledImages:{}}), imageProcessor: { process: ordinary }, videoProcessor: { process: ordinary } } as any,
    ),
    internals = service as any;
  internals.quotas.consumeRead = jest.fn(async () => {});
  internals.ledger.claimProcessing = jest.fn(async () => ({
    attachmentId: "attachment",
    leaseOwner: "owner",
    source,
  }));
  internals.lifecycle.recordPutResult = jest.fn(async () => {});
  internals.ledger.publishReady = jest.fn(async () => ({}));
  jest
    .spyOn(drafts, "lockAuthorizedDraft")
    .mockResolvedValue({
      id: "attachment",
      format: rowFormat,
      state: "PENDING",
      display_filename: selectedFormat === "VIDEO" ? "x.mp4" : "x.png",
    } as never);
  jest
    .spyOn(drafts, "readDraftStatus")
    .mockResolvedValue({ state: "READY" } as never);
  jest
    .spyOn(AttachmentPutSession.prototype, "acknowledged")
    .mockImplementation(() => {});
  const handles = new Map<
      string,
      ReturnType<typeof createPutSupervisionAuthority>
    >(),
    boundPlans: unknown[] = [];
  const bind = jest
    .spyOn(AttachmentPutSession.prototype, "bind")
    .mockImplementation(async (_c, claim, planned) => {
      const authority = createPutSupervisionAuthority(
        claim.manifest.locator,
        () => {},
        planned,
      );
      handles.set(claim.objectId, authority);
      return { ...claim, supervisionId: authority.handle.id };
    });
  jest
    .spyOn(AttachmentPutSession.prototype, "originalHandle")
    .mockImplementation((claim) => handles.get(claim.objectId)!.handle);
  jest
    .spyOn(AttachmentPutSession.prototype, "put")
    .mockImplementation(async (claim) => {
      const a = handles.get(claim.objectId)!;
      a.start();
      a.settle();
      return { ...claim.manifest, version: '"derivative"' };
    });
  internals.ledger.prepareArtifacts = jest.fn(
    async (
      c: PoolClient,
      _actor: string,
      _fence: unknown,
      proof: Parameters<typeof processorProofArtifacts>[0],
      binder: (claim: any) => Promise<any>,
      planned: unknown,
    ) => {
      boundPlans.push(planned);
      const claims = [];
      for (const artifact of processorProofArtifacts(proof)) {
        const t = tuples[artifact.variant];
        claims.push(
          await binder({
            attachmentId: "attachment",
            objectId: t.objectId,
            claimId: t.claimId,
            leaseOwner: "owner",
            objectVersion: 1,
            attachmentVersion: 1,
            manifest: {
              locator: {
                attachmentId: "attachment",
                objectId: t.objectId,
                attemptId: t.attemptId,
                kind: artifact.variant,
              },
              sha256: artifact.sha256,
              sizeBytes: artifact.sizeBytes,
            },
          }),
        );
      }
      return { claims };
    },
  );
  return {
    service,
    internals,
    scope,
    access,
    ordinary,
    storage,
    bind,
    boundPlans,
    tuples,
    result,
  };
}
it("uses original IMAGE scope, exact paired plan and pervariant supervisors, five read tickets and SUCCESS seal", async () => {
  const f = await imageExecution();
  await expect(f.internals.execute(request(), f.access)).resolves.toEqual({
    state: "READY",
  });
  expect(f.ordinary).not.toHaveBeenCalled();
  expect(f.scope.runImage).toHaveBeenCalledTimes(1);
  expect(f.boundPlans).toEqual([
    {
      format: "IMAGE",
      attemptId: "shared-attempt",
      artifacts: {
        normalized: {
          objectId: f.tuples.normalized.objectId,
          claimId: f.tuples.normalized.claimId,
        },
        thumbnail: {
          objectId: f.tuples.thumbnail.objectId,
          claimId: f.tuples.thumbnail.claimId,
        },
      },
    },
  ]);
  expect(f.bind.mock.calls.map((call) => call[2])).toEqual([
    f.tuples.normalized.supervisionIdentity,
    f.tuples.thumbnail.supervisionIdentity,
  ]);
  expect(f.access.admitPut.mock.calls).toEqual([["normalized"], ["thumbnail"]]);
  expect(f.scope.bindNormalized).toHaveBeenCalledTimes(1);
  expect(f.scope.bindThumbnail).toHaveBeenCalledTimes(1);
  expect(f.scope.readTicket.mock.calls.map((call) => call[0])).toEqual([
    "SOURCE_PREFLIGHT_HEAD",
    "SOURCE_GET",
    "SOURCE_PUBLICATION_HEAD",
    "NORMALIZED_PUBLICATION_HEAD",
    "THUMBNAIL_PUBLICATION_HEAD",
  ]);
  expect(f.scope.sealSuccess).toHaveBeenCalledTimes(1);
  expect(f.scope.seal).not.toHaveBeenCalled();
});
it("rejects a TEXT row under IMAGE context before native or artifact allocation", async () => {
  const f = await imageExecution("TEXT");
  await expect(f.internals.execute(request(), f.access)).rejects.toThrow();
  expect(f.scope.runImage).not.toHaveBeenCalled();
  expect(f.internals.ledger.prepareArtifacts).not.toHaveBeenCalled();
});
it("never calls ordinary processor after original IMAGE native failure", async () => {
  const f = await imageExecution();
  const error = Error("original native failure");
  f.scope.runImage.mockRejectedValueOnce(error);
  await expect(f.internals.execute(request(), f.access)).rejects.toBe(error);
  expect(f.access.failure).toHaveBeenCalledTimes(1);
  expect(f.ordinary).not.toHaveBeenCalled();
  expect(f.bind).not.toHaveBeenCalled();
});

// Trusted unit adapter stubs only: actual native/SDK/SQL custody is proved separately.
it("gates thumbnail independently and retains controlled failure ownership when its dispatch admission denies", async () => {
  const f = await imageExecution(),
    denied = Error("fresh thumbnail admission denied");
  f.access.admitPut.mockImplementation(async (kind?: string) => {
    if (kind === "thumbnail") throw denied;
  });
  const put = jest.spyOn(AttachmentPutSession.prototype, "put");
  await expect(f.internals.execute(request(), f.access)).rejects.toBe(denied);
  expect(f.access.admitPut.mock.calls).toEqual([["normalized"], ["thumbnail"]]);
  expect(put).toHaveBeenCalledTimes(1);
  expect(f.scope.bindNormalized).toHaveBeenCalledTimes(1);
  expect(f.scope.bindThumbnail).not.toHaveBeenCalled();
  expect(f.access.failure).toHaveBeenCalledTimes(1);
  expect(f.access.publish).not.toHaveBeenCalled();
  expect(f.scope.sealSuccess).not.toHaveBeenCalled();
});
it("denies disabled IMAGE capability before claiming resources despite a genuine selected context", async () => {
  const f = await imageExecution();
  (f.service as any).capabilities = { ...caps, image: false };
  await expect(f.internals.execute(request(), f.access)).rejects.toThrow(
    "Attachments unavailable",
  );
  expect(f.internals.ledger.claimProcessing).not.toHaveBeenCalled();
  expect(f.scope.runImage).not.toHaveBeenCalled();
});

it("uses only the original VIDEO scope with exact planned MP4/JPEG pair and five observed reads", async () => {
 const f=await imageExecution("VIDEO","VIDEO"); await f.internals.execute(request(),f.access);
 expect(f.scope.runVideo).toHaveBeenCalledTimes(1);expect(f.scope.runImage).not.toHaveBeenCalled();expect(f.ordinary).not.toHaveBeenCalled();
 expect(f.bind.mock.calls.map(call=>call[2])).toEqual([f.access.artifacts.normalized.supervisionIdentity,f.access.artifacts.thumbnail.supervisionIdentity]);
 expect(f.access.admitPut.mock.calls).toEqual([["normalized"],["thumbnail"]]);
 expect(f.scope.bindNormalized).toHaveBeenCalledTimes(1);expect(f.scope.bindThumbnail).toHaveBeenCalledTimes(1);
 expect(f.scope.readTicket.mock.calls.map(call=>call[0])).toEqual(["SOURCE_PREFLIGHT_HEAD","SOURCE_GET","SOURCE_PUBLICATION_HEAD","NORMALIZED_PUBLICATION_HEAD","THUMBNAIL_PUBLICATION_HEAD"]);
 expect(f.scope.sealSuccess).toHaveBeenCalledTimes(1);expect(f.scope.seal).not.toHaveBeenCalled();
});
it("does not fall back to ordinary VIDEO processing or allocate artifacts after original VIDEO failure",async()=>{
 const f=await imageExecution("VIDEO","VIDEO"),error=Error("ORIGINAL_VIDEO_FAILED");f.scope.runVideo.mockRejectedValueOnce(error);
 await expect(f.internals.execute(request(),f.access)).rejects.toBe(error);expect(f.access.failure).toHaveBeenCalledTimes(1);expect(f.ordinary).not.toHaveBeenCalled();expect(f.bind).not.toHaveBeenCalled();
});
it.each(["TEXT","IMAGE"])("rejects %s row under VIDEO context before process or allocation",async format=>{
 const f=await imageExecution(format,"VIDEO");await expect(f.internals.execute(request(),f.access)).rejects.toThrow();expect(f.scope.runVideo).not.toHaveBeenCalled();expect(f.internals.ledger.prepareArtifacts).not.toHaveBeenCalled();
});
