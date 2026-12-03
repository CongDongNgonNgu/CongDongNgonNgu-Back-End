import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "./pinned-plan-fixture";
import { validatePinnedDeclarations } from "../../src/attachments/test-admission/pinned-declarations";
import { lowerPinnedRequestPlan } from "../../src/attachments/test-admission/request-plan-lowering";
import {
  ControlledAttachmentReads,
  handoffControlledMetadata,
} from "../../src/attachments/test-admission/controlled-attachment-reads";
export function createControlledMetadataModelFixture() {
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
    d,
    p,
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
