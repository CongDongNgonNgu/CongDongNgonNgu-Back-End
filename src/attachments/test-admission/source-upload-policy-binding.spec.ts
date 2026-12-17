import { EventEmitter } from "node:events";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../../auth/guards/access-token.guard";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { SourceUploadPolicyBinding } from "./source-upload-policy-binding";
import type {
  ControlledSourceUploads,
  ControlledSourceUploadContext,
} from "./controlled-source-upload";
import type { MatchedBoundOperation } from "./run-ledger";
function fixture(interrupted = false) {
  const root = createPinnedPlanRoot(),
    source = root.objectIdentities.find((o) => o.variant === "source")!,
    upload = root.operations.find((o) => o.kind === "UPLOAD")!;
  if (interrupted) {
    Object.assign(root.inventory.attachments[0].initiation, {filename:"a.txt",mime:"text/plain"});
    const thumb = root.objectIdentities.find(o => o.variant === "thumbnail")!;
    const removed = new Set([thumb.objectId,thumb.putClaimId,thumb.supervisionId]);
    root.objectIdentities = root.objectIdentities.filter(o => o.variant !== "thumbnail");
    root.allocationSlots = root.allocationSlots.filter(s => !removed.has(s.id));
    for (const op of root.operations) op.slotKeys = (op.slotKeys as string[]).filter(k => root.allocationSlots.some(s => s.key === k));
    Object.assign(upload, {case:"INTERRUPTED",assertion:"EXPECTED_DENIAL",transmittedBytes:50,contentType:"text/plain"});
  }
  (upload.slotKeys as string[]).push("upload-owner");
  root.allocationSlots.push(
    {
      key: "upload-owner",
      operationKey: "upload",
      role: "UPLOAD_OWNER",
      id: "dddddddd-1111-4111-8111-111111111111",
      attachmentId: source.attachmentId,
    },
    {
      key: "cleanup-job",
      operationKey: "source-cleanup",
      role: "CLEANUP_JOB",
      id: "eeeeeeee-1111-4111-8111-111111111111",
      attachmentId: source.attachmentId,
    },
  );
  const declarations = validatePinnedDeclarations(
      createPinnedPlanOptions({
        ...root,
        internalCleanup: [
          {
            key: "source-cleanup",
            sourceOperationKey: "upload",
            attachmentId: source.attachmentId,
            objectId: source.objectId,
            jobSlotKey: "cleanup-job",
          },
        ],
      }),
    )!,
    lowered = lowerPinnedRequestPlan(declarations),
    policy = lowered.policies.find((p) => p.policyKey === "upload")!,
    candidate = lowered.prepared.requests!.candidates.find(
      (c) => c.key === policy.candidateKey,
    )!;
  const req = Object.assign(new EventEmitter(), {
    method: "PUT",
    originalUrl: candidate.path,
    url: candidate.path,
    user: {
      user: { id: root.inventory.actors[0].id },
      claims: { sid: root.inventory.actors[0].sessionIds[0] },
    },
    headers: { "content-type": String(upload.contentType), "content-length": "100" },
    rawHeaders: ["Content-Type", String(upload.contentType), "Content-Length", "100"],
    aborted: false,
  }) as AuthenticatedRequest;
  Object.defineProperty(req, "body", {
    get() {
      throw Error("must not inspect body");
    },
  });
  const res = new EventEmitter() as Response,
    receipt = {
      runId: declarations.envelope.runId,
      candidateKey: candidate.key,
      attemptKey: "coarse",
    },
    handle = {
      ...receipt,
      attachmentId: source.attachmentId,
      operationKey: policy.instances[0].instanceKey,
      policyKey: "upload",
      policyAttemptKey: policy.instances[0].policyAttemptKey,
      candidate,
      slots: lowered.prepared.slots.filter(
        (s) => s.operationKey === policy.instances[0].instanceKey,
      ),
    } as MatchedBoundOperation,
    context = {} as ControlledSourceUploadContext,
    accounting = { take: jest.fn(() => receipt) },
    ledger = {
      bindMatchedPolicy: jest.fn(async () => handle),
      requireMatchedBoundOperation: jest.fn(() => handle),
    },
    issue = jest.fn(() => context),
    binder = new SourceUploadPolicyBinding(
      declarations,
      lowered,
      accounting,
      ledger,
      { issue } as unknown as ControlledSourceUploads,
    );
  return {
    declarations,
    req,
    res,
    handle,
    context,
    accounting,
    ledger,
    issue,
    binder,
    attachmentId: source.attachmentId,
  };
}
it("binds only exact native headers/principal into the original five-role context without reading body", async () => {
  const f = fixture();
  await expect(f.binder.bind(f.req, f.attachmentId, f.res)).resolves.toBe(
    f.context,
  );
  expect(f.issue).toHaveBeenCalledWith(
    f.handle,
    {
      actorId: f.req.user!.user.id,
      sessionId: f.req.user!.claims.sid,
      contentType: "image/jpeg",
      contentLength: 100,
      inputSha256: "b".repeat(64),
      initiationFingerprint:
        f.declarations.inventory.attachments[0].initiation.fingerprint,
    },
    expect.any(AbortSignal),
  );
  await expect(f.binder.bind(f.req, f.attachmentId, f.res)).rejects.toThrow();
});
it.each(["method", "alias", "length", "duplicate", "actor"])(
  "denies changed %s before original operation binding",
  async (mode) => {
    const f = fixture();
    if (mode === "method") f.req.method = "POST";
    if (mode === "alias") f.req.originalUrl = f.req.originalUrl.toUpperCase();
    if (mode === "length") f.req.headers["content-length"] = "99";
    if (mode === "duplicate") f.req.rawHeaders.push("Content-Length", "100");
    if (mode === "actor") f.req.user!.user.id = "foreign";
    await expect(f.binder.bind(f.req, f.attachmentId, f.res)).rejects.toThrow();
    expect(f.ledger.bindMatchedPolicy).not.toHaveBeenCalled();
    expect(f.issue).not.toHaveBeenCalled();
  },
);

it("binds declared interrupted TEXT to its exact owner without consuming or fabricating body bytes", async () => {
  const f = fixture(true);
  await expect(f.binder.bind(f.req, f.attachmentId, f.res)).resolves.toBe(f.context);
  expect(f.issue).toHaveBeenCalledWith(f.handle, expect.objectContaining({contentType:"text/plain",contentLength:100,inputSha256:"b".repeat(64)}), expect.any(AbortSignal));
});
