import { validateThumbnailCleanupDeclarations } from "./source-cleanup-declarations";
import { parseCleanupPreparation } from "./internal-cleanup-preparation";
import type { Pool } from "pg";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { RunLedger } from "./run-ledger";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
function root(status = false) {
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
  return {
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
}
const declared = (r = root()) =>
  validatePinnedDeclarations(createPinnedPlanOptions(r))!;
function preparation(status = false) {
  const plan = lowerPinnedRequestPlan(declared(root(status))).prepared,
    query = jest.fn(async (_s: string, _v?: unknown[]) => ({
      rows: [],
      rowCount: 1,
    })),
    connect = jest.fn(async () => ({ query, release: jest.fn() }));
  return {
    plan,
    query,
    connect,
    ledger: new RunLedger({ connect } as unknown as Pool),
  };
}
it.each([false, true])(
  "lowers exact IMAGE8roles/3jobs and optional finite STATUS with immutableformat %s",
  async (status) => {
    const d = declared(root(status)),
      p = lowerPinnedRequestPlan(d),
      family = p.prepared.bindings!.operations.filter(
        (o) => o.policyKey === "finalize",
      ) as any[];
    expect(
      family.map((o) => [
        o.finalizationMode,
        o.finalizationFormat,
        o.slotKeys.length,
        o.processingAttempts,
      ]),
    ).toEqual(
      status
        ? [
            ["PRODUCER", "IMAGE", 8, 1],
            ["STATUS_ONLY", "IMAGE", 0, 0],
          ]
        : [["PRODUCER", "IMAGE", 8, 1]],
    );
    expect(
      p.prepared.internalCleanup!.map((e) => [
        (e as any).kind,
        (e as any).format,
      ]),
    ).toEqual([
      ["SOURCE", undefined],
      ["NORMALIZED", "IMAGE"],
      ["THUMBNAIL", "IMAGE"],
    ]);
    const f = preparation(status);
    await f.ledger.prepare(f.plan);
    const rows = f.query.mock.calls.filter(
      ([sql, v]) =>
        sql.includes("INSERT INTO phase30_test_execution.bound_operations") &&
        v![7] === "finalize",
    );
    expect(rows.every(([sql]) => sql.includes("finalization_format"))).toBe(
      true,
    );
    expect(rows.map(([, v]) => v![11])).toEqual(
      status ? ["IMAGE", "IMAGE"] : ["IMAGE"],
    );
    expect((d as any).thumbnailCleanup).toHaveLength(1);
    expect(Object.isFrozen((d as any).thumbnailCleanup[0])).toBe(true);
  },
);
it.each([
  "missing-thumb",
  "missing-normal",
  "missing-source",
  "foreign-thumb",
  "shared-object",
  "shared-job",
  "wrong-role",
  "different-attempt",
] as const)(
  "rejects incomplete or incompatible IMAGE planned graph %s",
  (mode) => {
    const r = root();
    if (mode === "missing-thumb") r.thumbnailCleanup = [];
    if (mode === "missing-normal") r.normalizedCleanup = [];
    if (mode === "missing-source") r.internalCleanup = [];
    if (mode === "foreign-thumb")
      r.thumbnailCleanup[0].creatorOperationKey = "upload";
    if (mode === "shared-object")
      r.thumbnailCleanup[0].objectId = r.normalizedCleanup[0].objectId;
    if (mode === "shared-job")
      r.thumbnailCleanup[0].jobSlotKey = r.normalizedCleanup[0].jobSlotKey;
    if (mode === "wrong-role")
      r.allocationSlots.find((s) => s.role === "THUMBNAIL_OBJECT")!.role =
        "NORMALIZED_OBJECT";
    if (mode === "different-attempt") {
      const thumb = r.objectIdentities.find((o) => o.variant === "thumbnail")!;
      thumb.attemptId = id(990);
    }
    expect(() => lowerPinnedRequestPlan(declared(r))).toThrow();
  },
);
it.each(["null", "undefined", "unknown"] as const)(
  "rejects malformed raw thumbnailCleanup %s",
  (mode) => {
    const r: any = root();
    let read = false;
    if (mode === "null") r.thumbnailCleanup = null;
    if (mode === "undefined") r.thumbnailCleanup = undefined;
    if (mode === "unknown") r.thumbnailCleanup[0].extra = true;
    expect(() => declared(r)).toThrow();
    expect(read).toBe(false);
  },
);
it.each([
  "null",
  "undefined",
  "text",
  "getter",
  "status-mix",
  "source-mode",
  "bad-role",
  "missing-thumb-job",
] as const)(
  "rejects malformed canonical IMAGE metadata %s before I/O",
  async (mode) => {
    const f = preparation(true),
      family = f.plan.bindings!.operations.filter(
        (o) => o.policyKey === "finalize",
      ) as any[],
      producer = family[0];
    if (mode === "null") producer.finalizationFormat = null;
    if (mode === "undefined") producer.finalizationFormat = undefined;
    if (mode === "text") producer.finalizationFormat = "TEXT";
    if (mode === "getter")
      Object.defineProperty(producer, "finalizationFormat", {
        enumerable: true,
        get() {
          throw Error("getter");
        },
      });
    if (mode === "status-mix") delete family[1].finalizationFormat;
    if (mode === "source-mode") producer.sourceUploadMode = "CREATE_SOURCE";
    if (mode === "bad-role")
      f.plan.slots.find((s) => s.role === "THUMBNAIL_OBJECT")!.role =
        "NORMALIZED_OBJECT";
    if (mode === "missing-thumb-job")
      f.plan.internalCleanup = f.plan.internalCleanup!.filter(
        (e) => (e as any).kind !== "THUMBNAIL",
      );
    await expect(f.ledger.prepare(f.plan)).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
  },
);

it("accepts four complete IMAGE graphs with twelve distinct internal entries and rejects a thirteenth before I/O", async () => {
  const base: any = root(),
    chunks: any[] = [];
  for (let n = 0; n < 4; n++) {
    const chunk: any = root(),
      names = new Map<string, string>();
    for (const o of chunk.operations) {
      names.set(o.key, "f" + n + "-" + o.key);
      for (const a of o.attemptKeys) names.set(a, "f" + n + "-" + a);
    }
    for (const slot of chunk.allocationSlots) {
      names.set(slot.key, "f" + n + "-" + slot.key);
      if (slot.role === "CLEANUP_JOB")
        names.set(slot.operationKey, "f" + n + "-" + slot.operationKey);
    }
    const rewrite = (v: any): any =>
      typeof v === "string"
        ? (names.get(v) ??
          (/^[a-f0-9]{8}-1111-4111-8111-111111111111$/.test(v)
            ? id(parseInt(v.slice(0, 8), 16) + n * 10000)
            : v))
        : Array.isArray(v)
          ? v.map(rewrite)
          : v && typeof v === "object"
            ? Object.fromEntries(
                Object.entries(v).map(([k, x]) => [k, rewrite(x)]),
              )
            : v;
    chunks.push(rewrite(chunk));
  }
  for (const key of [
    "operations",
    "allocationSlots",
    "objectIdentities",
    "internalCleanup",
    "normalizedCleanup",
    "thumbnailCleanup",
  ])
    base[key] = chunks.flatMap((c) => c[key]);
  base.inventory = {
    actors: chunks.flatMap((c) => c.inventory.actors),
    attachments: chunks.flatMap((c) => c.inventory.attachments),
  };
  const d = declared(base),
    plan = lowerPinnedRequestPlan(d).prepared,
    f = preparation();
  expect(plan.internalCleanup).toHaveLength(12);
  await expect(f.ledger.prepare(plan)).resolves.toBeUndefined();
  expect(() =>
    parseCleanupPreparation(
      [...plan.internalCleanup!, plan.internalCleanup![0]],
      plan.slots,
    ),
  ).toThrow();
});
it("rejects a raw thumbnail entry getter without evaluating it", () => {
  const r = root(),
    d = declared(),
    entry: any = { ...r.thumbnailCleanup[0] };
  let read = false;
  Object.defineProperty(entry, "objectId", {
    enumerable: true,
    get() {
      read = true;
      return r.thumbnailCleanup[0].objectId;
    },
  });
  expect(() =>
    validateThumbnailCleanupDeclarations(
      [entry],
      d.inventory,
      d.operations,
      d.internalCleanup!,
      d.normalizedCleanup!,
    ),
  ).toThrow();
  expect(read).toBe(false);
});
it.each(["claim", "supervision", "attempt"] as const)(
  "rejects a forged canonical two-variant shared %s identity before I/O",
  async (kind) => {
    const f = preparation(),
      entries = f.plan.internalCleanup! as any[],
      normal = entries.find((e) => e.kind === "NORMALIZED"),
      thumb = entries.find((e) => e.kind === "THUMBNAIL");
    if (kind === "claim") thumb.claimId = normal.claimId;
    if (kind === "supervision") thumb.supervisionId = normal.supervisionId;
    if (kind === "attempt") thumb.attemptId = id(9999);
    await expect(f.ledger.prepare(f.plan)).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
  },
);
it("rejects TEXT thumbnail jobs without introducing new TEXT canonical tags", () => {
  const r: any = root(),
    a = r.inventory.attachments[0];
  Object.assign(a.initiation, { filename: "a.txt", mime: "text/plain" });
  r.operations.find((o: any) => o.kind === "UPLOAD").contentType = "text/plain";
  expect(() => declared(r)).toThrow();
});

it("preserves inert legacy single IMAGE declarations with no configured markers as their old untagged seven-role shape", () => {
  const d = validatePinnedDeclarations(
      createPinnedPlanOptions(createPinnedPlanRoot()),
    )!,
    p = lowerPinnedRequestPlan(d),
    op = p.prepared.bindings!.operations.find(
      (o) => o.policyKey === "finalize",
    )!;
  expect(op.slotKeys).toHaveLength(7);
  expect(Object.hasOwn(op, "finalizationFormat")).toBe(false);
  expect(Object.hasOwn(op, "finalizationMode")).toBe(false);
});
it.each([
  "explicit-family",
  "source-retirement",
  "normalized-link",
  "thumbnail-link",
] as const)(
  "refuses partial configured IMAGE lowering selected by %s without all eight roles and three jobs",
  (marker) => {
    const full = declared(root(marker === "explicit-family")),
      partial: any = structuredClone(full);
    partial.internalCleanup = [];
    partial.normalizedCleanup = [];
    partial.thumbnailCleanup = [];
    if (marker === "explicit-family") {
    } else if (marker === "source-retirement")
      partial.internalCleanup = [full.internalCleanup![0]];
    else if (marker === "normalized-link")
      partial.normalizedCleanup = [full.normalizedCleanup![0]];
    else partial.thumbnailCleanup = [full.thumbnailCleanup![0]];
    const retained = new Set(
      [
        ...partial.internalCleanup,
        ...partial.normalizedCleanup,
        ...partial.thumbnailCleanup,
      ].map((e: any) => e.jobSlotKey),
    );
    partial.allocations.slots = partial.allocations.slots.filter(
      (s: any) => s.role !== "CLEANUP_JOB" || retained.has(s.key),
    );
    expect(() => lowerPinnedRequestPlan(partial)).toThrow();
  },
);
