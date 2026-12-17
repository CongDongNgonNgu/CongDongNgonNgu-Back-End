import { randomUUID } from "node:crypto";
import { createPinnedPlanRoot } from "./pinned-plan-fixture";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
export function createControlledImagePlanRoot(status = false) {
  const r = createPinnedPlanRoot(),
    attachmentId = r.inventory.attachments[0].id;
  for (const [key, operationKey, role, n] of [
    ["upload-owner", "upload", "UPLOAD_OWNER", 900],
    ["processing-owner", "finalize", "PROCESSING_OWNER", 901],
    ["source-job", "cleanup-source", "CLEANUP_JOB", 902],
    ["normal-job", "cleanup-normalized", "CLEANUP_JOB", 903],
    ["thumb-job", "cleanup-thumbnail", "CLEANUP_JOB", 904],
  ] as const) {
    r.allocationSlots.push({
      key,
      operationKey,
      role,
      id: id(n),
      attachmentId,
    });
    if (role !== "CLEANUP_JOB")
      (
        r.operations.find((o) => o.key === operationKey)!.slotKeys as string[]
      ).push(key);
  }
  if (status) {
    Object.assign(
      r.operations.find((o) => o.kind === "FINALIZE")!,
      {
        attemptKeys: ["z-producer", "a-status"],
        producerAttemptKey: "z-producer",
        statusCharges: {
          authenticatedRequests: 1,
          anonymousRequests: 0,
          ingressBytes: 0,
          authenticatedEgressBytes: 0,
          anonymousEgressBytes: 0,
          processingAttempts: 0,
        },
      },
    );
  }
  const source = r.objectIdentities.find((o) => o.variant === "source")!,
    normal = r.objectIdentities.find((o) => o.variant === "normalized")!,
    thumb = r.objectIdentities.find((o) => o.variant === "thumbnail")!;
  const complete = {
    ...r,
    internalCleanup: [
      {
        key: "cleanup-source",
        sourceOperationKey: "upload",
        retirementOperationKey: "finalize",
        attachmentId,
        objectId: source.objectId,
        jobSlotKey: "source-job",
      },
    ],
    normalizedCleanup: [
      {
        key: "cleanup-normalized",
        creatorOperationKey: "finalize",
        attachmentId,
        objectId: normal.objectId,
        jobSlotKey: "normal-job",
      },
    ],
    thumbnailCleanup: [
      {
        key: "cleanup-thumbnail",
        creatorOperationKey: "finalize",
        attachmentId,
        objectId: thumb.objectId,
        jobSlotKey: "thumb-job",
      },
    ],
  };
  const ids = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(complete).replace(
      /[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/g,
      (id) => {
        if (!ids.has(id)) ids.set(id, randomUUID());
        return ids.get(id)!;
      },
    ),
  ) as typeof complete;
}
