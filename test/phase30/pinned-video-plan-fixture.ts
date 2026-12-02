import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
/** Synthetic declarations only; no native/runtime/provider acceptance. */
export function createControlledVideoPlanRoot(status = false) {
  const root = createControlledImagePlanRoot(status),
    fixture = root.inventory.attachments[0];
  Object.assign(fixture.initiation, {
    filename: "source.mp4",
    mime: "video/mp4",
    bytes: 1790,
  });
  for (const op of root.operations) {
    if (op.kind === "INITIATE") op.body = fixture.initiation;
    if (op.kind === "UPLOAD")
      Object.assign(op, {
        contentType: "video/mp4",
        contentLength: 1790,
        transmittedBytes: 1790,
        charges: { ...(op.charges as object), ingressBytes: 1790 },
      });
  }
  return root;
}
