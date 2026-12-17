import { EventEmitter } from "node:events";
import { SourceUploadPolicyBinding } from "./source-upload-policy-binding";
function fixture(replay = true, legacy = false, configured = true) {
  const actor = "11111111-1111-4111-8111-111111111111",
    sid = "22222222-2222-4222-8222-222222222222",
    id = "33333333-3333-4333-8333-333333333333";
  const instances = legacy
    ? [
        {
          instanceKey: "policy-i000",
          policyAttemptKey: "legacy",
          sourceUploadMode: undefined,
        },
      ]
    : [
        {
          instanceKey: "policy-i000",
          policyAttemptKey: "z-creator",
          sourceUploadMode: "CREATE_SOURCE",
        },
        {
          instanceKey: "policy-i001",
          policyAttemptKey: "a-replay",
          sourceUploadMode: "COMPLETED_REPLAY",
        },
      ];
  const candidate = {
    key: "candidate",
    method: "PUT",
    path: "/api/v1/attachments/" + id + "/content",
    authClass: "AUTH",
    ingressBytes: 3,
    egressBytes: 0,
  };
  const operation = {
    key: "upload",
    kind: "UPLOAD",
    case: "COMPLETE",
    attachmentId: id,
    principal: { kind: "ACTOR", actorId: actor, sessionId: sid },
    attemptKeys: instances.map((i) => i.policyAttemptKey),
    contentType: "text/plain",
    contentLength: 3,
    inputSha256: "a".repeat(64),
    ...(legacy
      ? {}
      : {
          creatorAttemptKey: "z-creator",
          replayOwners: [{ attemptKey: "a-replay", slotKey: "replay-owner" }],
        }),
  };
  const declarations = {
    envelope: { runId: "run" },
    operations: [operation],
    internalCleanup: [{ sourceOperationKey: "upload" }],
    inventory: {
      attachments: [{ id, initiation: { fingerprint: "b".repeat(64) } }],
    },
  };
  const lowered = {
    policies: [{ policyKey: "upload", candidateKey: "candidate", instances }],
    prepared: { requests: { candidates: [candidate] } },
  };
  const chosen = instances[legacy || !replay ? 0 : 1],
    handle = {
      runId: "run",
      attemptKey: "request",
      operationKey: chosen.instanceKey,
      policyKey: "upload",
      policyAttemptKey: chosen.policyAttemptKey,
      attachmentId: id,
      candidateKey: "candidate",
      candidate,
      slots: [],
    };
  const accounting = {
      take: jest.fn(() => ({
        runId: "run",
        attemptKey: "request",
        candidateKey: "candidate",
      })),
    },
    ledger = {
      bindMatchedPolicy: jest.fn(async () => handle),
      requireMatchedBoundOperation: jest.fn((h: unknown) => {
        if (h !== handle) throw Error("foreign");
        return handle;
      }),
    };
  const sourceContext = Object.freeze({}),
    replayContext = Object.freeze({}),
    source = { issue: jest.fn((..._args: unknown[]) => sourceContext) },
    replays = { issue: jest.fn((..._args: unknown[]) => replayContext) };
  const req = Object.assign(new EventEmitter(), {
      method: "PUT",
      originalUrl: candidate.path,
      user: { user: { id: actor }, claims: { sid } },
      aborted: false,
      headers: { "content-type": "text/plain", "content-length": "3" },
      rawHeaders: ["Content-Type", "text/plain", "Content-Length", "3"],
    }),
    res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
    });
  const create = () =>
    new (SourceUploadPolicyBinding as any)(
      declarations,
      lowered,
      accounting,
      ledger,
      source,
      configured ? replays : undefined,
    );
  return {
    binding: create(),
    create,
    req,
    res,
    id,
    actor,
    sid,
    handle,
    source,
    replays,
    sourceContext,
    replayContext,
    ledger,
    instances,
    accounting,
  };
}
it.each([false, true])(
  "uses the actual original creator/replay mode without SQL state selection (replay=%s)",
  async (replay) => {
    const f = fixture(replay);
    await expect(f.binding.bind(f.req, f.id, f.res)).resolves.toBe(
      replay ? f.replayContext : f.sourceContext,
    );
    expect(f.ledger.bindMatchedPolicy).toHaveBeenCalledWith(expect.anything(), {
      policyKey: "upload",
      instanceKeys: ["policy-i000", "policy-i001"],
    });
    expect(f.source.issue).toHaveBeenCalledTimes(replay ? 0 : 1);
    expect(f.replays.issue).toHaveBeenCalledTimes(replay ? 1 : 0);
    const issue = replay ? f.replays.issue : f.source.issue;
    expect(issue.mock.calls[0][0]).toBe(f.handle);
    expect(issue.mock.calls[0][1]).toMatchObject({
      actorId: f.actor,
      sessionId: f.sid,
      contentType: "text/plain",
      contentLength: 3,
    });
    if (replay)
      expect(Object.keys(issue.mock.calls[0][1] as object).sort()).toEqual([
        "actorId",
        "contentLength",
        "contentType",
        "sessionId",
      ]);
    const signal = issue.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    f.res.emit("finish");
    expect(signal.aborted).toBe(true);
    await expect(f.binding.bind(f.req, f.id, f.res)).rejects.toThrow();
    expect(f.ledger.bindMatchedPolicy).toHaveBeenCalledTimes(1);
  },
);
it("preserves omitted legacy single-creator declarations", async () => {
  const f = fixture(false, true);
  await expect(f.binding.bind(f.req, f.id, f.res)).resolves.toBe(
    f.sourceContext,
  );
  expect(f.replays.issue).not.toHaveBeenCalled();
  f.res.emit("finish");
});
it.each(["MODE", "MISSING", "DUPLICATE", "ORDER"] as const)(
  "rejects a corrupted full mode map before any binding: %s",
  async (mode) => {
    const f = fixture();
    if (mode === "MODE") f.instances[1].sourceUploadMode = "CREATE_SOURCE";
    if (mode === "MISSING") f.instances.pop();
    if (mode === "DUPLICATE")
      f.instances[1].policyAttemptKey = f.instances[0].policyAttemptKey;
    if (mode === "ORDER") f.instances.reverse();
    f.binding = f.create();
    await expect(f.binding.bind(f.req, f.id, f.res)).rejects.toThrow();
    expect(f.ledger.bindMatchedPolicy).not.toHaveBeenCalled();
  },
);
it("rejects an explicit family without its replay executor before binding", async () => {
  const f = fixture(true, false, false);
  await expect(f.binding.bind(f.req, f.id, f.res)).rejects.toThrow();
  expect(f.ledger.bindMatchedPolicy).not.toHaveBeenCalled();
});
it("preserves duplicate length rejection before issue or binding", async () => {
  const f = fixture();
  f.req.rawHeaders.push("Content-Length", "3");
  await expect(f.binding.bind(f.req, f.id, f.res)).rejects.toThrow();
  expect(f.ledger.bindMatchedPolicy).not.toHaveBeenCalled();
  expect(f.replays.issue).not.toHaveBeenCalled();
});
