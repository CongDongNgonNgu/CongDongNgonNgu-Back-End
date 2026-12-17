import { resolveVideoFinalizationProfiles } from "./video-finalization-profile";
import { createControlledVideoPlanRoot } from "../../../test/phase30/pinned-video-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { ControlledVideoProcessor } from "../video-processing/controlled-video-processor";
it("rejects structural or prototype-only video processors as profile authority", () => {
  const d = validatePinnedDeclarations(
      createPinnedPlanOptions(createControlledVideoPlanRoot()),
    )!,
    p = lowerPinnedRequestPlan(d);
  for (const processor of [
    {},
    Object.create(ControlledVideoProcessor.prototype),
  ])
    expect(() =>
      resolveVideoFinalizationProfiles(d, p, processor as any),
    ).toThrow("TEST_ADMISSION_VIDEO_PROFILE");
});

import { resolve } from "node:path";
import { WHOLE_VIDEO_WORKER_GRAPH } from "../video-processing/controlled-video-worker-custody";
import type { WholeVideoJobStartup } from "../video-processing/whole-video-job";

function fixture(status = false) {
  const raw = createControlledVideoPlanRoot(status),
    d = validatePinnedDeclarations(createPinnedPlanOptions(raw))!,
    p = lowerPinnedRequestPlan(d),
    pin = "a".repeat(64);
  const processor = new ControlledVideoProcessor({
    worker: {
      workerRoot: resolve("/owned/compiled"),
      brokerDirectory: resolve("/owned/brokers"),
      temporaryRoot: resolve("/owned/tmp"),
      nodeSha256: pin,
      workerSha256: pin,
      brokerSha256: pin,
      graphSha256: Object.fromEntries(
        WHOLE_VIDEO_WORKER_GRAPH.map((name) => [name, pin]),
      ),
    },
    native: {
      processorsDirectory: resolve("/owned/processors"),
      brokerDirectory: resolve("/owned/brokers"),
      ...Object.fromEntries(
        [
          "timeBrokerSha256",
          "ffmpegVersionBrokerSha256",
          "ffprobeVersionBrokerSha256",
          "sourceProbeBrokerSha256",
          "sourceDecodeBrokerSha256",
          "normalizeBrokerSha256",
          "normalizeAudioBrokerSha256",
          "outputProbeBrokerSha256",
          "outputDecodeBrokerSha256",
          "thumbnailBrokerSha256",
          "thumbnailDecodeBrokerSha256",
        ].map((name) => [name, pin]),
      ),
    },
  } as WholeVideoJobStartup);
  return { raw, d, p, processor };
}
it.each([false, true])(
  "resolves one immutable VIDEO profile with exact planned data and genuine cold processor %s",
  (status) => {
    const f = fixture(status),
      resolved = resolveVideoFinalizationProfiles(f.d, f.p, f.processor),
      entry = resolved.entries[0];
    expect(resolved.processor).toBe(f.processor);
    expect(resolved.entries).toHaveLength(1);
    expect(entry.format).toBe("VIDEO");
    expect(entry.source.sizeBytes).toBe(1790);
    expect(entry.processingOwner).toBe(
      f.d.allocations.slots.find((s) => s.role === "PROCESSING_OWNER")!.id,
    );
    expect(entry.normalized.cleanup.kind).toBe("NORMALIZED");
    expect(entry.thumbnail.cleanup.kind).toBe("THUMBNAIL");
    expect((entry.thumbnail.cleanup as any).format).toBe("VIDEO");
    expect(Object.isFrozen(entry.thumbnail.cleanup)).toBe(true);
    expect(Object.isFrozen(resolved.anchor)).toBe(true);
    const original = entry.source.objectId;
    (f.p.prepared.internalCleanup as any[]).find(
      (e) => e.kind === "SOURCE",
    ).objectId = "mutated";
    expect(entry.source.objectId).toBe(original);
  },
);
it.each(["lowered-tuple", "format", "role", "getter"])(
  "rejects VIDEO profile alteration %s",
  (mode) => {
    const f = fixture();
    let reads = 0;
    let declarations: any = f.d;
    if (mode === "lowered-tuple")
      (f.p.prepared.internalCleanup as any[]).find(
        (e) => e.kind === "THUMBNAIL",
      ).claimId = "00000000-1111-4111-8111-111111111111";
    if (mode === "format")
      f.p.prepared.bindings!.operations.find(
        (o) => o.finalizationFormat === "VIDEO",
      )!.finalizationFormat = "IMAGE";
    if (mode === "role")
      f.p.prepared.slots.find((s) => s.role === "THUMBNAIL_OBJECT")!.role =
        "NORMALIZED_OBJECT";
    if (mode === "getter") {
      declarations = { ...f.d };
      Object.defineProperty(declarations, "objectIdentities", {
        enumerable: true,
        get() {
          reads++;
          return [];
        },
      });
    }
    expect(() =>
      resolveVideoFinalizationProfiles(declarations, f.p, f.processor),
    ).toThrow("TEST_ADMISSION_VIDEO_PROFILE");
    expect(reads).toBe(0);
  },
);
