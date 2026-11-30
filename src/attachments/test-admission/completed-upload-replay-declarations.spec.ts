import type { Pool } from "pg";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { validateOperationDeclarations } from "./operation-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { RunLedger } from "./run-ledger";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
function root(count = 3) {
  const r = createPinnedPlanRoot(),
    attachmentId = r.inventory.attachments[0].id,
    op = r.operations.find((o) => o.kind === "UPLOAD")!;
  const add = (
    key: string,
    role: string,
    n: number,
    operationKey = "upload",
  ) => {
    r.allocationSlots.push({
      key,
      role,
      id: id(n),
      operationKey,
      attachmentId,
    });
    if (role !== "CLEANUP_JOB") (op.slotKeys as string[]).push(key);
  };
  add("upload-owner", "UPLOAD_OWNER", 900);
  add("source-job", "CLEANUP_JOB", 901, "cleanup-source");
  const attempts = [
    "z-creator",
    ...Array.from({ length: count - 1 }, (_, i) => "a-replay-" + i),
  ];
  Object.assign(op, {
    attemptKeys: attempts,
    creatorAttemptKey: "z-creator",
    replayOwners: attempts
      .slice(1)
      .map((attemptKey, i) => ({ attemptKey, slotKey: "replay-owner-" + i })),
  });
  for (let i = 0; i < count - 1; i++)
    add("replay-owner-" + i, "REPLAY_OWNER", 910 + i);
  const source = r.objectIdentities.find((o) => o.variant === "source")!;
  return {
    ...r,
    internalCleanup: [
      {
        key: "cleanup-source",
        sourceOperationKey: "upload",
        attachmentId,
        objectId: source.objectId,
        jobSlotKey: "source-job",
      },
    ],
  };
}
const declared = (r = root()) =>
  validatePinnedDeclarations(createPinnedPlanOptions(r))!;
function prep() {
  const plan = lowerPinnedRequestPlan(declared()).prepared,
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
it("lowers creator first with its five identities and each completed replay with one distinct owner, preserving charges and sole creator cleanup", () => {
  const r = root(),
    d = declared(r),
    p = lowerPinnedRequestPlan(d),
    f = p.policies.find((o) => o.policyKey === "upload")!,
    ops = p.prepared.bindings!.operations.filter(
      (o) => o.policyKey === "upload",
    );
  expect(
    f.instances.map((i) => [i.policyAttemptKey, (i as any).sourceUploadMode]),
  ).toEqual([
    ["z-creator", "CREATE_SOURCE"],
    ["a-replay-0", "COMPLETED_REPLAY"],
    ["a-replay-1", "COMPLETED_REPLAY"],
  ]);
  expect(
    ops.map((o) => [
      o.slotKeys.length,
      o.ingressBytes,
      o.processingAttempts,
      (o as any).sourceUploadMode,
    ]),
  ).toEqual([
    [5, 100, 0, "CREATE_SOURCE"],
    [1, 100, 0, "COMPLETED_REPLAY"],
    [1, 100, 0, "COMPLETED_REPLAY"],
  ]);
  expect(p.prepared.internalCleanup).toHaveLength(1);
  expect((p.prepared.internalCleanup![0] as any).creatorOperationKey).toBe(
    f.instances[0].instanceKey,
  );
  expect(new Set(ops.flatMap((o) => o.slotKeys)).size).toBe(7);
  expect(
    d.catalogue.groups.find((g) => g.path.endsWith("/content"))!.attemptCount,
  ).toBe(3);
  expect(
    Object.isFrozen(
      (d.operations.find((o) => o.kind === "UPLOAD") as any).replayOwners[0],
    ),
  ).toBe(true);
  expect(lowerPinnedRequestPlan(d)).toEqual(p);
});
it.each([
  "creator-only",
  "owners-only",
  "foreign-creator",
  "missing-owner",
  "duplicate-attempt",
  "duplicate-slot",
  "creator-owner",
  "foreign-slot",
  "unknown-entry",
  "null",
  "undefined",
  "interrupted",
  "other-kind",
] as const)("rejects malformed closed replay declaration %s", (mode) => {
  const baseline = declared(),
    r = root(),
    o = r.operations.find((o) => o.kind === "UPLOAD")!,
    owners = o.replayOwners as any[];
  if (mode === "creator-only") delete o.replayOwners;
  if (mode === "owners-only") delete o.creatorAttemptKey;
  if (mode === "foreign-creator") o.creatorAttemptKey = "foreign";
  if (mode === "missing-owner") owners.pop();
  if (mode === "duplicate-attempt") owners[1].attemptKey = owners[0].attemptKey;
  if (mode === "duplicate-slot") owners[1].slotKey = owners[0].slotKey;
  if (mode === "creator-owner") owners[0].attemptKey = "z-creator";
  if (mode === "foreign-slot") owners[0].slotKey = "foreign";
  if (mode === "unknown-entry") owners[0].extra = true;
  if (mode === "null") o.replayOwners = null;
  if (mode === "undefined") o.creatorAttemptKey = undefined;
  if (mode === "interrupted") {
    o.case = "INTERRUPTED";
    o.transmittedBytes = 99;
    o.assertion = "EXPECTED_DENIAL";
  }
  if (mode === "other-kind") o.kind = "METADATA";
  expect(() =>
    validateOperationDeclarations(
      r.operations,
      baseline.inventory,
      baseline.envelope,
    ),
  ).toThrow();
});
it("rejects owner getters without executing them", () => {
  const d = declared(),
    r = root(),
    o = r.operations.find((o) => o.kind === "UPLOAD")!;
  let read = false;
  Object.defineProperty((o.replayOwners as any[])[0], "slotKey", {
    enumerable: true,
    get() {
      read = true;
      return "replay-owner-0";
    },
  });
  expect(() =>
    validateOperationDeclarations(r.operations, d.inventory, d.envelope),
  ).toThrow();
  expect(read).toBe(false);
});
it("preserves omitted single creator canonical NULL mode", async () => {
  const r = root(1),
    o = r.operations.find((o) => o.kind === "UPLOAD")!;
  delete o.creatorAttemptKey;
  delete o.replayOwners;
  const f = prep(),
    plan = lowerPinnedRequestPlan(declared(r)).prepared;
  await f.ledger.prepare(plan);
  const rows = f.query.mock.calls.filter(([s]) =>
    s.includes("INSERT INTO phase30_test_execution.bound_operations"),
  );
  expect(rows.every(([, v]) => v![10] === null)).toBe(true);
});
it("persists exact explicit source_upload_mode after validation before I/O", async () => {
  const f = prep();
  await f.ledger.prepare(f.plan);
  const rows = f.query.mock.calls.filter(
    ([s, v]) =>
      s.includes("INSERT INTO phase30_test_execution.bound_operations") &&
      v![7] === "upload",
  );
  expect(rows.every(([s]) => s.includes("source_upload_mode"))).toBe(true);
  expect(rows.map(([, v]) => v![10])).toEqual([
    "CREATE_SOURCE",
    "COMPLETED_REPLAY",
    "COMPLETED_REPLAY",
  ]);
});
it.each([
  "null-mix",
  "undefined-mode",
  "wrong-mode",
  "final-mode",
  "wrong-role",
  "wrong-route",
  "wrong-auth",
  "wrong-bytes",
  "wrong-processing",
  "no-creator",
  "two-creators",
  "uncontrolled",
] as const)(
  "rejects malformed prepared replay family %s before I/O",
  async (mode) => {
    const f = prep(),
      family = f.plan.bindings!.operations.filter(
        (o) => o.policyKey === "upload",
      ) as any[],
      creator = family[0],
      replay = family[1];
    if (mode === "null-mix") delete replay.sourceUploadMode;
    if (mode === "undefined-mode") replay.sourceUploadMode = undefined;
    if (mode === "wrong-mode") replay.sourceUploadMode = "REPLAY";
    if (mode === "final-mode") replay.finalizationMode = "STATUS_ONLY";
    if (mode === "wrong-role")
      f.plan.slots.find((s) => s.key === replay.slotKeys[0])!.role =
        "UPLOAD_OWNER";
    if (mode === "wrong-route")
      f.plan.requests!.candidates.find((c) =>
        c.path.endsWith("/content"),
      )!.path = "/api/v1/attachments/" + creator.attachmentId;
    if (mode === "wrong-auth")
      f.plan.requests!.candidates.find((c) =>
        c.path.endsWith("/content"),
      )!.authClass = "ANON";
    if (mode === "wrong-bytes") replay.ingressBytes = 99;
    if (mode === "wrong-processing") replay.processingAttempts = 1;
    if (mode === "no-creator") creator.sourceUploadMode = "COMPLETED_REPLAY";
    if (mode === "two-creators") replay.sourceUploadMode = "CREATE_SOURCE";
    if (mode === "uncontrolled") f.plan.activationControlRequired = false;
    await expect(f.ledger.prepare(f.plan)).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
  },
);

it.each(["creator-role", "owner-role", "extra-role"] as const)(
  "rejects invalid actual allocation graph %s",
  (mode) => {
    const r = root();
    if (mode === "creator-role")
      r.allocationSlots.find((s) => s.role === "UPLOAD_OWNER")!.role =
        "REPLAY_OWNER";
    if (mode === "owner-role")
      r.allocationSlots.find((s) => s.key === "replay-owner-0")!.role =
        "UPLOAD_OWNER";
    if (mode === "extra-role") {
      r.allocationSlots.push({
        key: "extra-role",
        role: "PUT_CLAIM",
        operationKey: "upload",
        id: id(999),
        attachmentId: r.inventory.attachments[0].id,
      });
      (
        r.operations.find((o) => o.kind === "UPLOAD")!.slotKeys as string[]
      ).push("extra-role");
    }
    expect(() => lowerPinnedRequestPlan(declared(r))).toThrow();
  },
);
it("charges every finite attempt fully and rejects reduced envelope instead of discounting replay", () => {
  const r = root(),
    p = lowerPinnedRequestPlan(declared(r)),
    candidate = p.coarse.requests.candidates.find((c) =>
      c.path.endsWith("/content"),
    )!;
  expect(candidate.ingressBytes).toBe(100);
  expect(
    p.coarse.requests.attempts.filter((a) => a.candidateKey === candidate.key),
  ).toHaveLength(3);
  r.envelope.budgets.ingressBytes = 102400 + 299;
  expect(() => declared(r)).toThrow();
});
it("preserves detached owner mappings after raw mutation", () => {
  const r = root(),
    d = declared(r),
    before = lowerPinnedRequestPlan(d);
  (
    r.operations.find((o) => o.kind === "UPLOAD")!.replayOwners as any[]
  )[0].slotKey = "foreign";
  expect(lowerPinnedRequestPlan(d)).toEqual(before);
});
it("rejects creator ordering and getter modes before I/O", async () => {
  for (const mode of ["order", "getter"]) {
    const f = prep(),
      creator = f.plan.bindings!.operations.find(
        (o) => o.policyKey === "upload",
      )!;
    if (mode === "order") {
      const old = creator.key;
      creator.key = "zz-creator";
      for (const s of f.plan.slots)
        if (s.operationKey === old) s.operationKey = creator.key;
      for (const e of f.plan.bindings!.edges)
        if (e.operationKey === old) e.operationKey = creator.key;
      for (const e of f.plan.internalCleanup! as any[])
        if (e.creatorOperationKey === old) e.creatorOperationKey = creator.key;
    } else {
      let read = false;
      Object.defineProperty(creator, "sourceUploadMode", {
        enumerable: true,
        get() {
          read = true;
          return "CREATE_SOURCE";
        },
      });
      await expect(f.ledger.prepare(f.plan)).rejects.toThrow();
      expect(read).toBe(false);
      expect(f.connect).not.toHaveBeenCalled();
      continue;
    }
    await expect(f.ledger.prepare(f.plan)).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
  }
});

it("permits a larger conservative coarse ingress ceiling without changing policy charges", async () => {
  const f = prep(),
    candidate = f.plan.requests!.candidates.find((c) =>
      c.path.endsWith("/content"),
    )!;
  candidate.ingressBytes = 101;
  await expect(f.ledger.prepare(f.plan)).resolves.toBeUndefined();
  expect(
    f.query.mock.calls
      .filter(
        ([s, v]) =>
          s.includes("INSERT INTO phase30_test_execution.bound_operations") &&
          v![7] === "upload",
      )
      .map(([, v]) => v![3]),
  ).toEqual([100, 100, 100]);
});

it("rejects prepared replay ingress above the controlled source cap before I/O", async () => {
  const f = prep();
  for (const op of f.plan.bindings!.operations)
    if (op.policyKey === "upload") op.ingressBytes = 4194305;
  f.plan.requests!.candidates.find((c) =>
    c.path.endsWith("/content"),
  )!.ingressBytes = 4194305;
  await expect(f.ledger.prepare(f.plan)).rejects.toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});
