import { randomUUID } from "node:crypto";
import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
import { createControlledVideoPlanRoot } from "./pinned-video-plan-fixture";

/** One finite manifest, not three activated runs. Synthetic declarations only. */
export function createMixedMediaPlanRoot(
  statusFormat: "TEXT" | "IMAGE" | "VIDEO" = "VIDEO",
) {
  // Four original coarse finalize attempts: three producers and one VIDEO status.
  // Three extra status attempts would exceed the frozen processing charge ceiling.
  const roots = [
    createControlledImagePlanRoot(statusFormat === "TEXT"),
    createControlledImagePlanRoot(statusFormat === "IMAGE"),
    createControlledVideoPlanRoot(statusFormat === "VIDEO"),
  ] as any[];
  const text = roots[0],
    thumb = text.objectIdentities.find((o: any) => o.variant === "thumbnail");
  const removed = new Set([
    thumb.objectId,
    thumb.putClaimId,
    thumb.supervisionId,
    text.allocationSlots.find((s: any) => s.key === "thumb-job").id,
  ]);
  text.objectIdentities = text.objectIdentities.filter((o: any) => o !== thumb);
  text.allocationSlots = text.allocationSlots.filter(
    (s: any) => !removed.has(s.id),
  );
  text.thumbnailCleanup = [];
  Object.assign(text.inventory.attachments[0].initiation, {
    filename: "source.txt",
    mime: "text/plain",
    bytes: 3,
  });
  text.operations.find((o: any) => o.kind === "INITIATE").body = {
    ...text.inventory.attachments[0].initiation,
  };
  Object.assign(
    text.operations.find((o: any) => o.kind === "UPLOAD"),
    { contentType: "text/plain", contentLength: 3, transmittedBytes: 3 },
  );
  const formats = ["TEXT", "IMAGE", "VIDEO"];
  const actor = randomUUID(),
    session = randomUUID();
  const copies = roots.map((root, index) => {
    const keys = new Set<string>();
    for (const list of [
      root.operations,
      root.allocationSlots,
      root.internalCleanup,
      root.normalizedCleanup,
      root.thumbnailCleanup,
    ])
      for (const item of list ?? []) if (item.key) keys.add(item.key);
    for (const op of root.operations)
      for (const key of op.attemptKeys) keys.add(key);
    const ids = new Map<string, string>();
    const copy = JSON.parse(JSON.stringify(root), (_key, value) => {
      if (typeof value !== "string") return value;
      if (value === root.inventory.actors[0].id) return actor;
      if (value === root.inventory.actors[0].sessionIds[0]) return session;
      if (
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
          value,
        )
      ) {
        if (!ids.has(value)) ids.set(value, randomUUID());
        return ids.get(value);
      }
      return keys.has(value)
        ? formats[index].toLowerCase() + "-" + value
        : value;
    });
    for (const op of copy.operations)
      op.slotKeys = op.slotKeys.filter((key: string) =>
        copy.allocationSlots.some((s: any) => s.key === key),
      );
    return copy;
  });
  const result = copies[0];
  result.inventory.actors = [{ id: actor, sessionIds: [session] }];
  for (const key of [
    "operations",
    "allocationSlots",
    "objectIdentities",
    "internalCleanup",
    "normalizedCleanup",
    "thumbnailCleanup",
  ])
    result[key] = copies.flatMap((root) => root[key] ?? []);
  result.inventory.attachments = copies.flatMap(
    (root) => root.inventory.attachments,
  );
  return result;
}
