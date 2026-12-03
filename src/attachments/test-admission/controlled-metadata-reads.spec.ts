import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import {
  ControlledAttachmentReads,
  handoffControlledMetadata,
} from "./controlled-attachment-reads";
function fixture() {
  const raw = createPinnedPlanRoot(),
    now = Date.now();
  raw.envelope.notBefore = new Date(now - 1000).toISOString();
  raw.envelope.expiresAt = new Date(now + 599000).toISOString();
  raw.operations.push({
    kind: "METADATA",
    key: "metadata",
    attachmentId: raw.inventory.attachments[0].id,
    principal: raw.operations[0].principal,
    assertion: "NORMAL_AUTHORIZATION",
    attemptKeys: ["metadata-a"],
    charges: {
      authenticatedRequests: 1,
      anonymousRequests: 0,
      ingressBytes: 0,
      authenticatedEgressBytes: 0,
      anonymousEgressBytes: 0,
      processingAttempts: 0,
    },
    slotKeys: [],
  });
  const options = createPinnedPlanOptions(raw);
  options.nowMs = now;
  options.receipt.observedAt = new Date(now).toISOString();
  const d = validatePinnedDeclarations(options)!,
    p = lowerPinnedRequestPlan(d),
    policy = p.policies.find((v) => v.policyKey === "metadata")!,
    candidate = p.prepared.requests!.candidates.find(
      (v) => v.key === policy.candidateKey,
    )!,
    principal = {
      actorId: d.inventory.actors[0].id,
      sessionId: d.inventory.actors[0].sessionIds[0],
    };
  const h = {
    runId: d.envelope.runId,
    attemptKey: "request",
    operationKey: policy.instances[0].instanceKey,
    attachmentId: raw.inventory.attachments[0].id,
    slots: [],
    policyKey: "metadata",
    policyAttemptKey: policy.instances[0].policyAttemptKey,
    candidateKey: candidate.key,
    candidate,
  };
  const active = {
    ...d.envelope,
    sourceSha: d.sourceSha,
    manifestSha256: d.manifestSha256,
    service: "srv-dahnerh594qs73fp3420",
    branch: "dev",
    deploymentId: d.deploymentId,
    bootId: "11111111-1111-4111-8111-111111111111",
    mode: "CONTROLLED",
  };
  let revoked = false,
    time = now;
  const query = jest.fn(async (sql: string) => ({
    rows: sql.includes("SELECT r.expires_at")
      ? revoked
        ? []
        : [{ expires_at: new Date(active.expiresAt) }]
      : sql.includes("clock_timestamp()")
        ? [{ observed_at: new Date(time) }]
        : [],
  }));
  const pool = {
    connect: jest.fn(async () => ({ query, release: jest.fn() })),
  };
  const manager = new ControlledAttachmentReads(pool as any, d, p, (input) => {
    if (input !== h) throw Error("FOREIGN");
    return { handle: h, active } as any;
  });
  const value = {
    id: h.attachmentId,
    state: "TEMPORARY",
    format: "IMAGE",
    expectedBytes: 100,
    filename: "a.jpg",
    caption: "",
    alt: "",
    metadataVersion: 0,
    expiresAt: new Date(now + 3600000).toISOString(),
  };
  const domain = {
    refresh: jest.fn(async () => principal.actorId),
    rate: jest.fn(async () => {}),
    select: jest.fn(async () => value),
  };
  const abort = new AbortController();
  return {
    manager,
    h,
    principal,
    domain,
    abort,
    value,
    pool,
    query,
    candidate,
    setRevoked() {
      revoked = true;
    },
    expire() {
      time = Date.parse(active.expiresAt);
    },
  };
}
it("uses a distinct original metadata context with no READ/provider/resource grant or new egress charges", async () => {
  const f = fixture(),
    context = (f.manager as any).issueMetadata(
      f.h,
      f.principal,
      f.abort.signal,
    );
  expect(f.candidate.egressBytes).toBe(0);
  expect(f.manager.owns(context)).toBe(false);
  const result = await (f.manager as any).runMetadata(
    context,
    f.h.attachmentId,
    f.domain,
  );
  expect(result).toEqual(f.value);
  expect(Object.isFrozen(result)).toBe(true);
  expect(f.domain.rate).toHaveBeenCalledTimes(1);
  f.abort.abort();
  await Promise.resolve();
  expect(f.manager.pendingTransfers).toBe(0);
});
it("rejects copied/foreign/reused metadata contexts and wrong attachment IDs before SQL projection", async () => {
  const f = fixture(),
    context = (f.manager as any).issueMetadata(
      f.h,
      f.principal,
      f.abort.signal,
    );
  await expect(
    (f.manager as any).runMetadata({ ...context }, f.h.attachmentId, f.domain),
  ).rejects.toThrow();
  await expect(
    (f.manager as any).runMetadata(
      context,
      "ffffffff-1111-4111-8111-111111111111",
      f.domain,
    ),
  ).rejects.toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
  await (f.manager as any).runMetadata(context, f.h.attachmentId, f.domain);
  await expect(
    (f.manager as any).runMetadata(context, f.h.attachmentId, f.domain),
  ).rejects.toThrow();
  f.abort.abort();
});
it("consumes exact context+DTO correlation once and sends only the original checked ApiSuccess bytes", async () => {
  const f = fixture(),
    context = f.manager.issueMetadata(f.h as any, f.principal, f.abort.signal),
    data = await f.manager.runMetadata(
      context,
      f.h.attachmentId,
      f.domain as any,
    ),
    send = jest.fn(async (_json: string) => {});
  await expect(
    handoffControlledMetadata({ ...data }, context, send),
  ).rejects.toThrow();
  await expect(
    handoffControlledMetadata(data, {} as any, send),
  ).rejects.toThrow();
  const first = handoffControlledMetadata(data, context, send);
  await expect(
    handoffControlledMetadata(data, context, send),
  ).rejects.toThrow();
  await first;
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({
    success: true,
    data: f.value,
    message: "OK",
  });
  expect(f.domain.rate).toHaveBeenCalledTimes(1);
  expect(f.manager.pendingTransfers).toBe(0);
});
it.each(["run-revoked", "expiry", "dto-change", "identity"])(
  "rejects %s at the original projection/header boundary",
  async (kind) => {
    const f = fixture(),
      context = f.manager.issueMetadata(
        f.h as any,
        f.principal,
        f.abort.signal,
      ),
      data = await f.manager.runMetadata(
        context,
        f.h.attachmentId,
        f.domain as any,
      ),
      send = jest.fn(async () => {});
    if (kind === "run-revoked") f.setRevoked();
    else if (kind === "expiry") f.expire();
    else if (kind === "dto-change")
      f.value.caption = "Changed after original projection";
    else
      f.domain.refresh.mockResolvedValue(
        "ffffffff-1111-4111-8111-111111111111",
      );
    await expect(
      handoffControlledMetadata(data, context, send),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(f.manager.pendingTransfers).toBe(0);
  },
);
it("retains an original pending projection after foreground cancellation and exposes no DTO", async () => {
  const f = fixture(),
    context = f.manager.issueMetadata(f.h as any, f.principal, f.abort.signal);
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => (enter = r)),
    pending = new Promise<void>((r) => (release = r));
  f.domain.select.mockImplementation(async () => {
    enter();
    await pending;
    return f.value;
  });
  const original = f.manager.runMetadata(
    context,
    f.h.attachmentId,
    f.domain as any,
  );
  await entered;
  f.abort.abort();
  await expect(original).rejects.toThrow();
  expect(f.manager.pendingTransfers).toBe(1);
  release();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
});
it("retains the original HTTP response continuation after foreground cancellation", async () => {
  const f = fixture(),
    context = f.manager.issueMetadata(f.h as any, f.principal, f.abort.signal),
    data = await f.manager.runMetadata(
      context,
      f.h.attachmentId,
      f.domain as any,
    );
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => (enter = r)),
    pending = new Promise<void>((r) => (release = r));
  const original = handoffControlledMetadata(data, context, async () => {
    enter();
    await pending;
  });
  await entered;
  f.abort.abort();
  await expect(original).rejects.toThrow();
  expect(f.manager.pendingTransfers).toBe(1);
  release();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
});
