import { createControlledVideoPlanRoot } from "../../../test/phase30/pinned-video-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { RunLedger } from "./run-ledger";
const declaration = (root = createControlledVideoPlanRoot()) => {
  const d = validatePinnedDeclarations(createPinnedPlanOptions(root));
  expect(d).toBeTruthy();
  return d!;
};
it.each([false, true])(
  "lowers exact VIDEO eight slots/three cleanup jobs, preserving policy provenance and status budget %s",
  async (status) => {
    const d = declaration(createControlledVideoPlanRoot(status)),
      p = lowerPinnedRequestPlan(d),
      family = p.prepared.bindings!.operations.filter(
        (o) => o.policyKey === "finalize",
      );
    expect(
      family.map((o) => [
        o.finalizationFormat,
        o.finalizationMode,
        o.slotKeys.length,
        o.processingAttempts,
      ]),
    ).toEqual(
      status
        ? [
            ["VIDEO", "PRODUCER", 8, 1],
            ["VIDEO", "STATUS_ONLY", 0, 0],
          ]
        : [["VIDEO", "PRODUCER", 8, 1]],
    );
    expect(
      p.prepared.bindings!.operations.find((o) => o.policyKey === "upload")!
        .slotKeys,
    ).toHaveLength(5);
    expect(
      p.prepared.internalCleanup!.map((e: any) => [e.kind, e.format]),
    ).toEqual([
      ["SOURCE", undefined],
      ["NORMALIZED", "VIDEO"],
      ["THUMBNAIL", "VIDEO"],
    ]);
    expect(family[0].policyAttemptKey).toBe(
      status ? "z-producer" : "finalize-attempt",
    );
    expect(
      p.prepared.requests!.attempts.every(
        (a) => !d.operations.some((o) => o.attemptKeys.includes(a.key)),
      ),
    ).toBe(true);
    const query = jest.fn(async () => ({ rows: [], rowCount: 1 })),
      connect = jest.fn(async () => ({ query, release: jest.fn() }));
    await new RunLedger({ connect } as any).prepare(p.prepared);
    expect(connect).toHaveBeenCalledTimes(1);
  },
);
it.each([
  "missing-source",
  "missing-normal",
  "missing-thumb",
  "wrong-role",
  "duplicate-claim",
  "shared-job",
  "wrong-format",
  "wrong-source-hash",
  "over-source-cap",
  "wrong-policy-attempt",
  "status-processing",
])("rejects incompatible VIDEO data graph %s", (mode) => {
  const r = createControlledVideoPlanRoot(true),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  if (mode === "missing-source") r.internalCleanup = [];
  if (mode === "missing-normal") r.normalizedCleanup = [];
  if (mode === "missing-thumb") r.thumbnailCleanup = [];
  if (mode === "wrong-role")
    r.allocationSlots.find((s) => s.role === "THUMBNAIL_OBJECT")!.role =
      "NORMALIZED_OBJECT";
  if (mode === "duplicate-claim")
    r.objectIdentities.find((o) => o.variant === "thumbnail")!.putClaimId =
      r.objectIdentities.find((o) => o.variant === "normalized")!.putClaimId;
  if (mode === "shared-job")
    r.thumbnailCleanup[0].jobSlotKey = r.normalizedCleanup[0].jobSlotKey;
  if (mode === "wrong-format")
    r.inventory.attachments[0].initiation.mime = "image/jpeg";
  if (mode === "wrong-source-hash")
    r.operations.find((o) => o.kind === "UPLOAD")!.inputSha256 = "f".repeat(64);
  if (mode === "over-source-cap")
    r.inventory.attachments[0].initiation.bytes = 3145729;
  if (mode === "wrong-policy-attempt") op.producerAttemptKey = "other";
  if (mode === "status-processing")
    (op.statusCharges as any).processingAttempts = 1;
  expect(() => {
    const d = validatePinnedDeclarations(createPinnedPlanOptions(r));
    if (!d) throw Error("REJECTED");
    lowerPinnedRequestPlan(d);
  }).toThrow();
});

it.each([
  "mixed-status-format",
  "mixed-cleanup-format",
  "wrong-role-after-lowering",
  "missing-cleanup-after-lowering",
  "copied-policy-attempt",
])(
  "rejects mutated lowered VIDEO plan before connecting SQL: %s",
  async (mode) => {
    const p = lowerPinnedRequestPlan(
        declaration(createControlledVideoPlanRoot(true)),
      ).prepared,
      family = p.bindings!.operations.filter((o) => o.policyKey === "finalize");
    if (mode === "mixed-status-format") family[1].finalizationFormat = "IMAGE";
    if (mode === "mixed-cleanup-format")
      (
        p.internalCleanup!.find((e: any) => e.kind === "THUMBNAIL") as any
      ).format = "IMAGE";
    if (mode === "wrong-role-after-lowering")
      p.slots.find((s) => s.role === "THUMBNAIL_OBJECT")!.role =
        "SOURCE_OBJECT";
    if (mode === "missing-cleanup-after-lowering")
      p.internalCleanup = p.internalCleanup!.filter(
        (e: any) => e.kind !== "THUMBNAIL",
      );
    if (mode === "copied-policy-attempt")
      family[1].policyAttemptKey = family[0].policyAttemptKey;
    const connect = jest.fn();
    await expect(new RunLedger({ connect } as any).prepare(p)).rejects.toThrow(
      "TEST_ADMISSION_LEDGER",
    );
    expect(connect).not.toHaveBeenCalled();
  },
);

it("rejects over3MiB source tuple linked to VIDEO even when raw upload ceilings were raised", async () => {
  const p = lowerPinnedRequestPlan(declaration()).prepared,
    entry = (p.internalCleanup as any[]).find((e) => e.kind === "SOURCE"),
    upload = p.bindings!.operations.find(
      (o) => o.key === entry.creatorOperationKey,
    )!;
  entry.byteCount = 3145729;
  upload.ingressBytes = 3145729;
  const request = p.requests!.candidates.find(
    (c) => c.path.endsWith("/content") && c.method === "PUT",
  )!;
  request.ingressBytes = 3145729;
  const query = jest.fn(async () => ({ rows: [], rowCount: 1 })),
    connect = jest.fn(async () => ({ query, release: jest.fn() }));
  await expect(new RunLedger({ connect } as any).prepare(p)).rejects.toThrow(
    "TEST_ADMISSION_LEDGER",
  );
  expect(connect).not.toHaveBeenCalled();
});
