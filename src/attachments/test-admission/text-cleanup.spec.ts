import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
export function textCleanupRoot() {
  const r = createPinnedPlanRoot(),
    init = r.inventory.attachments[0].initiation;
  init.filename = "source.txt";
  init.mime = "text/plain";
  r.operations.find((o) => o.kind === "UPLOAD")!.contentType = "text/plain";
  const thumb = r.objectIdentities.find((o) => o.variant === "thumbnail")!,
    remove = new Set([thumb.objectId, thumb.putClaimId, thumb.supervisionId]);
  r.objectIdentities = r.objectIdentities.filter((o) => o !== thumb);
  const removedKeys = new Set(
    r.allocationSlots.filter((s) => remove.has(s.id)).map((s) => s.key),
  );
  r.allocationSlots = r.allocationSlots.filter((s) => !remove.has(s.id));
  for (const op of r.operations)
    op.slotKeys = (op.slotKeys as string[]).filter((k) => !removedKeys.has(k));
  const source = r.objectIdentities.find((o) => o.variant === "source")!,
    norm = r.objectIdentities.find((o) => o.variant === "normalized")!;
  for (const [key, operationKey, role, n] of [
    ["upload-owner", "upload", "UPLOAD_OWNER", 900],
    ["processing-owner", "finalize", "PROCESSING_OWNER", 901],
    ["source-job", "cleanup-source", "CLEANUP_JOB", 902],
    ["normalized-job", "cleanup-normalized", "CLEANUP_JOB", 903],
  ] as const) {
    r.allocationSlots.push({
      key,
      operationKey,
      role,
      id: n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111",
      attachmentId: source.attachmentId,
    });
    if (role !== "CLEANUP_JOB")
      (
        r.operations.find((o) => o.key === operationKey)!.slotKeys as string[]
      ).push(key);
  }
  return {
    ...r,
    internalCleanup: [
      {
        key: "cleanup-source",
        sourceOperationKey: "upload",
        retirementOperationKey: "finalize",
        attachmentId: source.attachmentId,
        objectId: source.objectId,
        jobSlotKey: "source-job",
      },
    ],
    normalizedCleanup: [
      {
        key: "cleanup-normalized",
        creatorOperationKey: "finalize",
        attachmentId: norm.attachmentId,
        objectId: norm.objectId,
        jobSlotKey: "normalized-job",
      },
    ],
  };
}
it("validates genuine TEXT paired cleanup and lowers discriminated canonical exact identities without invented output bytes", () => {
  const r = textCleanupRoot(),
    d = validatePinnedDeclarations(createPinnedPlanOptions(r))!,
    p = lowerPinnedRequestPlan(d),
    entries = p.prepared.internalCleanup! as any[];
  expect(entries).toHaveLength(2);
  const source = entries.find((e) => e.kind === "SOURCE"),
    norm = entries.find((e) => e.kind === "NORMALIZED");
  expect(source).toMatchObject({
    creatorOperationKey: p.policies.find((p) => p.policyKey === "upload")!
      .instances[0].instanceKey,
    retirementOperationKey: p.policies.find((p) => p.policyKey === "finalize")!
      .instances[0].instanceKey,
    sha256: "b".repeat(64),
    byteCount: 100,
  });
  expect(norm).toMatchObject({
    format: "TEXT",
    creatorOperationKey: source.retirementOperationKey,
  });
  expect(norm).not.toHaveProperty("sha256");
  expect(norm).not.toHaveProperty("byteCount");
  expect(source).not.toHaveProperty("sourceOperationKey");
  expect(
    p.prepared.bindings!.operations.find(
      (o) => o.key === source.retirementOperationKey,
    )!.slotKeys,
  ).toHaveLength(5);
  expect(p.prepared.slots.filter((s) => s.role === "CLEANUP_JOB")).toHaveLength(
    2,
  );
  expect(JSON.stringify(r)).toContain("retirementOperationKey");
});
it.each([
  "source-link",
  "normalized-creator",
  "normalized-object",
  "foreign-role",
  "missing-pair",
  "extra-output",
  "thumbnail",
])("rejects incompatible TEXT cleanup %s", (mode) => {
  const r = textCleanupRoot();
  if (mode === "source-link")
    r.internalCleanup[0].retirementOperationKey = "upload";
  if (mode === "normalized-creator")
    r.normalizedCleanup[0].creatorOperationKey = "upload";
  if (mode === "normalized-object")
    r.normalizedCleanup[0].objectId = r.internalCleanup[0].objectId;
  if (mode === "foreign-role")
    r.allocationSlots.find((s) => s.key === "normalized-job")!.role =
      "CLEANUP_OWNER";
  if (mode === "missing-pair") r.normalizedCleanup = [];
  if (mode === "extra-output")
    Object.assign(r.normalizedCleanup[0], { sha256: "c".repeat(64) });
  if (mode === "thumbnail") {
    r.inventory.attachments[0].initiation.mime = "image/jpeg";
    r.inventory.attachments[0].initiation.filename = "source.jpg";
    r.operations.find((o) => o.kind === "UPLOAD")!.contentType = "image/jpeg";
  }
  expect(() =>
    validatePinnedDeclarations(createPinnedPlanOptions(r)),
  ).toThrow();
});

import {
  parseCleanupPreparation,
  validateCleanupPreparation,
} from "./internal-cleanup-preparation";
it("normalizes only exact legacy SOURCE and rejects canonical alias/missing/null discriminators", () => {
  const p = lowerPinnedRequestPlan(
      validatePinnedDeclarations(createPinnedPlanOptions(textCleanupRoot()))!,
    ),
    canonical = p.prepared.internalCleanup! as any[],
    source = canonical.find((e) => e.kind === "SOURCE"),
    legacy = {
      key: source.key,
      sourceOperationKey: source.creatorOperationKey,
      attachmentId: source.attachmentId,
      objectId: source.objectId,
      attemptId: source.attemptId,
      claimId: source.claimId,
      supervisionId: source.supervisionId,
      sha256: source.sha256,
      byteCount: source.byteCount,
      jobSlotKey: source.jobSlotKey,
    };
  const normalized = parseCleanupPreparation([legacy], p.prepared.slots);
  expect(normalized[0]).toMatchObject({
    kind: "SOURCE",
    creatorOperationKey: legacy.sourceOperationKey,
  });
  expect(normalized[0]).not.toHaveProperty("retirementOperationKey");
  for (const bad of [
    { ...legacy, kind: undefined },
    { ...source, sourceOperationKey: source.creatorOperationKey },
    { ...source, retirementOperationKey: undefined },
    {
      ...canonical.find((e) => e.kind === "NORMALIZED"),
      sha256: "c".repeat(64),
    },
    { ...canonical.find((e) => e.kind === "NORMALIZED"), kind: null },
  ])
    expect(() => parseCleanupPreparation([bad], p.prepared.slots)).toThrow();
});
it("requires exact role cardinality and complete paired identities at preparation independently of raw validators", () => {
  const p = lowerPinnedRequestPlan(
      validatePinnedDeclarations(createPinnedPlanOptions(textCleanupRoot()))!,
    ),
    entries = parseCleanupPreparation(
      p.prepared.internalCleanup,
      p.prepared.slots,
    ),
    http = p.prepared.slots.filter((s) => s.role !== "CLEANUP_JOB");
  expect(() =>
    validateCleanupPreparation(entries, p.prepared.bindings, http, true),
  ).not.toThrow();
  expect(() =>
    validateCleanupPreparation(
      entries.slice(1),
      p.prepared.bindings,
      http,
      true,
    ),
  ).toThrow();
  expect(() =>
    validateCleanupPreparation(
      entries,
      p.prepared.bindings,
      http.map((s) =>
        s.role === "PROCESSING_OWNER" ? { ...s, role: "REPLAY_OWNER" } : s,
      ),
      true,
    ),
  ).toThrow();
  expect(() =>
    validateCleanupPreparation(entries, p.prepared.bindings, http, false),
  ).toThrow();
});
