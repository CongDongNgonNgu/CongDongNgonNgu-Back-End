import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { ImageProcessor } from "../processing/image-processor";
import { resolveImageFinalizationProfiles } from "./image-finalization-profile";
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
function fixture(status = false) {
  const raw = createControlledImagePlanRoot(status),
    d = validatePinnedDeclarations(createPinnedPlanOptions(raw))!,
    p = lowerPinnedRequestPlan(d),
    processor = new ImageProcessor({
      workerFile: resolve("not-dispatched-image-worker.js"),
    });
  return { raw, d, p, processor };
}
it.each([false, true])(
  "resolves same immutable IMAGE graph with producer-only entries and exact original format/tuple/job/request correlations %s",
  (status) => {
    const f = fixture(status),
      result = resolveImageFinalizationProfiles(f.d, f.p, f.processor),
      entry = result.entries[0],
      op = f.p.prepared.bindings!.operations.find(
        (o) => o.policyKey === "finalize" && o.finalizationMode === "PRODUCER",
      )!,
      normal = f.d.objectIdentities.find((o) => o.variant === "normalized")!,
      thumb = f.d.objectIdentities.find((o) => o.variant === "thumbnail")!;
    expect(result.entries).toHaveLength(1);
    expect(result.processor).toBe(f.processor);
    expect(result.anchor).toMatchObject({
      runId: f.d.envelope.runId,
      sourceSha: f.d.sourceSha,
      manifestSha256: f.d.manifestSha256,
      deploymentId: f.d.deploymentId,
    });
    expect(Object.hasOwn(result.anchor, "bootId")).toBe(false);
    expect(entry).toMatchObject({
      format: "IMAGE",
      operationKey: op.key,
      policyKey: "finalize",
      policyAttemptKey: op.policyAttemptKey,
      attachmentId: op.attachmentId,
      actorId: f.d.inventory.actors[0].id,
      sessionId: f.d.inventory.actors[0].sessionIds[0],
      normalized: {
        objectId: normal.objectId,
        claimId: normal.putClaimId,
        supervisionId: normal.supervisionId,
      },
      thumbnail: {
        objectId: thumb.objectId,
        claimId: thumb.putClaimId,
        supervisionId: thumb.supervisionId,
      },
    });
    expect(entry.normalized.attemptId).toBe(entry.thumbnail.attemptId);
    expect(entry.sourceCleanup.kind).toBe("SOURCE");
    expect(entry.sourceCleanup.retirementOperationKey).toBe(op.key);
    expect(entry.normalized.cleanup.kind).toBe("NORMALIZED");
    expect(entry.thumbnail.cleanup.kind).toBe("THUMBNAIL");
    expect(entry.requestAttemptKeys).toEqual(
      f.p.prepared
        .bindings!.edges.filter((e) => e.operationKey === op.key)
        .map((e) => e.attemptKey),
    );
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(entry.normalized.cleanup)).toBe(true);
    expect(Object.isFrozen(f.processor)).toBe(false);
  },
);
it.each([
  "pin",
  "mode",
  "format",
  "tuple",
  "job",
  "operation",
  "actor",
  "candidate",
] as const)(
  "rejects independently mutated lowered or declaration snapshot %s",
  (mode) => {
    const f = fixture(true),
      d: any = clone(f.d),
      p: any = clone(f.p);
    if (mode === "pin") p.prepared.sourceSha = "c".repeat(40);
    if (mode === "mode")
      p.prepared.bindings.operations.find(
        (o: any) => o.finalizationMode === "PRODUCER",
      ).finalizationMode = "STATUS_ONLY";
    if (mode === "format")
      p.prepared.bindings.operations.find(
        (o: any) => o.finalizationFormat === "IMAGE",
      ).finalizationFormat = undefined;
    if (mode === "tuple")
      d.objectIdentities.find(
        (o: any) => o.variant === "thumbnail",
      ).putClaimId = d.objectIdentities.find(
        (o: any) => o.variant === "normalized",
      ).putClaimId;
    if (mode === "job") p.prepared.internalCleanup.pop();
    if (mode === "operation")
      p.policies.find(
        (o: any) => o.policyKey === "finalize",
      ).instances[0].instanceKey = "foreign";
    if (mode === "actor")
      d.inventory.attachments[0].ownerId =
        "00000999-1111-4111-8111-111111111111";
    if (mode === "candidate")
      p.prepared.requests.candidates.find((c: any) =>
        c.path.endsWith("/finalize"),
      ).method = "GET";
    expect(() => resolveImageFinalizationProfiles(d, p, f.processor)).toThrow();
  },
);
it("snapshots own DATA without executing nested getters", () => {
  const f = fixture(),
    p: any = clone(f.p);
  let read = false;
  Object.defineProperty(p.prepared.bindings.operations[0], "attachmentId", {
    enumerable: true,
    get() {
      read = true;
      return "foreign";
    },
  });
  expect(() => resolveImageFinalizationProfiles(f.d, p, f.processor)).toThrow();
  expect(read).toBe(false);
});
it("detaches all resolved facts while retaining a usable original processor", async () => {
  const f = fixture(),
    d: any = clone(f.d),
    p: any = clone(f.p),
    result = resolveImageFinalizationProfiles(d, p, f.processor),
    before = JSON.stringify(result.entries);
  p.prepared.slots[0].id = "foreign";
  d.objectIdentities[0].objectId = "foreign";
  expect(JSON.stringify(result.entries)).toBe(before);
  await f.processor.shutdown();
});
it("rejects fake processors and unconfigured legacy IMAGE without creating authority", () => {
  const f = fixture();
  expect(() =>
    resolveImageFinalizationProfiles(f.d, f.p, {} as ImageProcessor),
  ).toThrow();
  const d = validatePinnedDeclarations(
      createPinnedPlanOptions(createPinnedPlanRoot()),
    )!,
    p = lowerPinnedRequestPlan(d);
  expect(() => resolveImageFinalizationProfiles(d, p, f.processor)).toThrow();
});

it("resolves only the original CREATE_SOURCE instance of an explicit completed-upload family", () => {
  const raw = createControlledImagePlanRoot(),
    upload = raw.operations.find((o) => o.kind === "UPLOAD")!;
  Object.assign(upload, {
    attemptKeys: ["z-create", "a-replay"],
    creatorAttemptKey: "z-create",
    replayOwners: [{ attemptKey: "a-replay", slotKey: "replay-owner" }],
  });
  raw.allocationSlots.push({
    key: "replay-owner",
    operationKey: "upload",
    role: "REPLAY_OWNER",
    id: randomUUID(),
    attachmentId: raw.inventory.attachments[0].id,
  });
  (upload.slotKeys as string[]).push("replay-owner");
  const d = validatePinnedDeclarations(createPinnedPlanOptions(raw))!,
    p = lowerPinnedRequestPlan(d),
    processor = new ImageProcessor({
      workerFile: resolve("not-dispatched.js"),
    }),
    result = resolveImageFinalizationProfiles(d, p, processor),
    sourcePolicy = p.policies.find((f) => f.policyKey === "upload")!;
  expect(result.entries[0].source.creatorOperationKey).toBe(
    sourcePolicy.instances.find((i) => i.sourceUploadMode === "CREATE_SOURCE")!
      .instanceKey,
  );
  expect(result.entries[0].source.creatorOperationKey).not.toBe(
    sourcePolicy.instances.find(
      (i) => i.sourceUploadMode === "COMPLETED_REPLAY",
    )!.instanceKey,
  );
});
it.each(["cycle", "depth", "sparse", "accessor-pin"] as const)(
  "rejects bounded-snapshot structural tamper %s before executing getters",
  (mode) => {
    const f = fixture(),
      d: any = clone(f.d),
      p: any = clone(f.p);
    let reads = 0;
    if (mode === "cycle") p.loop = p;
    if (mode === "depth") {
      let node: any = p;
      for (let i = 0; i < 40; i++) node = node.child = {};
    }
    if (mode === "sparse") delete p.prepared.slots[0];
    if (mode === "accessor-pin")
      Object.defineProperty(d, "sourceSha", {
        enumerable: true,
        get() {
          reads++;
          return f.d.sourceSha;
        },
      });
    expect(() => resolveImageFinalizationProfiles(d, p, f.processor)).toThrow();
    expect(reads).toBe(0);
  },
);
