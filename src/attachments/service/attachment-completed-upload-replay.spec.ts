import { Readable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import * as drafts from "../initiation/attachment-draft-repository";
import { AttachmentUploadService } from "./attachment-upload-service";
function fixture(bytes = Buffer.from("abc")) {
  const actor = randomUUID(),
    id = randomUUID(),
    owner = randomUUID(),
    sourceId = randomUUID(),
    attemptId = randomUUID(),
    claim = randomUUID(),
    supervision = randomUUID(),
    sha = createHash("sha256").update("abc").digest("hex"),
    ctx = Object.freeze({}),
    signal = new AbortController().signal;
  let state = "PENDING";
  const row = {
      id,
      format: "TEXT",
      expected_bytes: "3",
      init_fingerprint: "b".repeat(64),
      state,
    },
    history = {
      runId: randomUUID(),
      policyKey: "upload",
      creatorOperationKey: "creator",
      creatorAttemptKey: "z",
      attachmentId: id,
      actorId: actor,
      sessionId: randomUUID(),
      initiationFingerprint: row.init_fingerprint,
      claimId: claim,
      supervisionId: supervision,
      source: {
        locator: {
          attachmentId: id,
          objectId: sourceId,
          attemptId,
          kind: "source",
        },
        sizeBytes: 3,
        sha256: sha,
        version: '"settled"',
      },
    };
  const stored = {
    id: sourceId,
    attachment_id: id,
    source_object_id: sourceId,
    attempt_id: attemptId,
    variant: "source",
    sha256: sha,
    byte_count: "3",
    etag: '"settled"',
    put_claim: claim,
    put_supervision_id: supervision,
    put_settled_at: new Date(),
    put_uncertain: false,
    put_abandoned_at: null,
    declared_mime: "text/plain",
  };
  const query = jest.fn(async () => ({ rows: [stored], rowCount: 1 })),
    client = { query };
  jest
    .spyOn(drafts, "lockAuthorizedDraft")
    .mockImplementation(async () => ({ ...row, state }) as any);
  const body = Readable.from([bytes]),
    localClosed = jest.fn(),
    access = {
      owner,
      history,
      signal,
      stage: jest.fn(async (work: any) => work(client)),
      admit: jest.fn(async (work: any) => work(client)),
      withBody: jest.fn(async (work: any) => work(body, signal, localClosed)),
      settle: jest.fn(async () => {
        expect(localClosed).toHaveBeenCalledTimes(1);
        expect(body.closed).toBe(true);
        state = "READY";
      }),
    };
  const creator = {
      run: jest.fn(async () => {
        throw Error("Attachments unavailable");
      }),
    },
    replays = {
      owns: jest.fn((v: unknown) => v === ctx),
      run: jest.fn(
        async (
          _ctx: any,
          _identity: any,
          _refresh: any,
          _body: any,
          work: any,
        ) => work(access),
      ),
      retryRetirements: jest.fn(async () => ({ remaining: 0 })),
    };
  const storage = {
      putTemporary: jest.fn(),
      head: jest.fn(),
      openRead: jest.fn(),
    },
    service = new AttachmentUploadService(
      {} as any,
      storage as any,
      { enabled: true, text: true, image: false, video: false },
      { controlled: creator, controlledReplays: replays } as any,
    ),
    internals = service as any;
  internals.uploads.beginReplay = jest.fn(async () => ({
    attachmentId: id,
    owner,
    expectedBytes: 3,
  }));
  internals.uploads.verifyCompletedSource = jest.fn(async () => ({ state }));
  internals.quotas.consumeUploadAttempt = jest.fn(async () => {});
  const input = {
    actorId: actor,
    attachmentId: id,
    contentType: "text/plain",
    contentLength: 3,
    body,
    signal,
    reauthorize: jest.fn(async () => {}),
  };
  return {
    service,
    creator,
    replays,
    access,
    ctx,
    input,
    actor,
    id,
    owner,
    sha,
    body,
    stored,
    storage,
    internals,
  };
}
afterEach(() => jest.restoreAllMocks());
it("replays actual full body without SDK and projects state only after known lease settlement/local closure", async () => {
  const f = fixture();
  await expect(f.service.upload(f.input, f.ctx as any)).resolves.toEqual({
    state: "READY",
  });
  expect(f.replays.run).toHaveBeenCalledWith(
    f.ctx,
    {
      actorId: f.actor,
      attachmentId: f.id,
      contentType: "text/plain",
      contentLength: 3,
    },
    f.input.reauthorize,
    f.body,
    expect.any(Function),
    f.input.signal,
  );
  expect(f.creator.run).not.toHaveBeenCalled();
  expect(f.internals.uploads.beginReplay).toHaveBeenCalledWith(
    expect.anything(),
    f.actor,
    f.id,
    { owner: f.owner },
  );
  expect(f.internals.quotas.consumeUploadAttempt).toHaveBeenCalledWith(
    expect.anything(),
    f.actor,
    3,
  );
  expect(f.internals.uploads.verifyCompletedSource).toHaveBeenCalledTimes(2);
  expect(f.internals.uploads.verifyCompletedSource).toHaveBeenCalledWith(
    expect.anything(),
    f.actor,
    f.id,
    { sizeBytes: 3, sha256: f.sha },
  );
  expect(f.access.settle).toHaveBeenCalledTimes(1);
  expect(f.storage.putTemporary).not.toHaveBeenCalled();
  expect(f.storage.head).not.toHaveBeenCalled();
  expect(f.storage.openRead).not.toHaveBeenCalled();
});
it("denies mismatched actual body hash without another PUT or publication", async () => {
  const f = fixture(Buffer.from("bad"));
  await expect(f.service.upload(f.input, f.ctx as any)).rejects.toMatchObject({
    code: "INTEGRITY",
  });
  expect(f.internals.uploads.verifyCompletedSource).not.toHaveBeenCalled();
  expect(f.storage.putTemporary).not.toHaveBeenCalled();
});
it.each(["SOURCE_ID", "CLAIM", "FINGERPRINT"] as const)(
  "rejects foreign historical receipt correlation before intake: %s",
  async (which) => {
    const f = fixture();
    if (which === "SOURCE_ID") f.stored.id = randomUUID();
    if (which === "CLAIM") f.stored.put_claim = randomUUID();
    if (which === "FINGERPRINT")
      (f.access.history as any).initiationFingerprint = "c".repeat(64);
    await expect(f.service.upload(f.input, f.ctx as any)).rejects.toMatchObject(
      { code: "INTEGRITY" },
    );
    expect(f.access.admit).not.toHaveBeenCalled();
    expect(f.access.withBody).not.toHaveBeenCalled();
    expect(f.storage.putTemporary).not.toHaveBeenCalled();
  },
);
it("routes copied replay context to original creator rejection, never a replay fallback", async () => {
  const f = fixture();
  await expect(f.service.upload(f.input, { ...f.ctx } as any)).rejects.toThrow(
    "Attachments unavailable",
  );
  expect(f.replays.run).not.toHaveBeenCalled();
});
it("does not configure a replay-only upload service without original creator executor", () => {
  expect(
    () =>
      new AttachmentUploadService(
        {} as any,
        {} as any,
        { enabled: true, text: true, image: false, video: false },
        { controlledReplays: {} } as any,
      ),
  ).toThrow("Attachments unavailable");
});
