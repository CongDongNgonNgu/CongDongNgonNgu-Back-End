import {RunLedger} from './run-ledger';
import type {Pool} from 'pg';
import { validateFixtureInventory } from "./fixture-inventory";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { validateOperationDeclarations } from "./operation-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
function root(count = 3) {
  const r = createPinnedPlanRoot(),
    fixture = r.inventory.attachments[0];
  fixture.initiation.filename = "source.txt";
  fixture.initiation.mime = "text/plain";
  r.operations.find((o) => o.kind === "UPLOAD")!.contentType = "text/plain";
  const thumb = r.objectIdentities.find((o) => o.variant === "thumbnail")!,
    remove = new Set([thumb.objectId, thumb.putClaimId, thumb.supervisionId]),
    keys = new Set(
      r.allocationSlots.filter((s) => remove.has(s.id)).map((s) => s.key),
    );
  r.objectIdentities = r.objectIdentities.filter((o) => o !== thumb);
  r.allocationSlots = r.allocationSlots.filter((s) => !remove.has(s.id));
  for (const o of r.operations)
    o.slotKeys = (o.slotKeys as string[]).filter((k) => !keys.has(k));
  for (const [key, operationKey, role, n] of [
    ["owner-upload", "upload", "UPLOAD_OWNER", 900],
    ["owner-processing", "finalize", "PROCESSING_OWNER", 901],
    ["job-source", "cleanup-source", "CLEANUP_JOB", 902],
    ["job-normalized", "cleanup-normalized", "CLEANUP_JOB", 903],
  ] as const) {
    r.allocationSlots.push({
      key,
      operationKey,
      role,
      id: id(n),
      attachmentId: fixture.id,
    });
    if (role !== "CLEANUP_JOB")
      (
        r.operations.find((o) => o.key === operationKey)!.slotKeys as string[]
      ).push(key);
  }
  const source = r.objectIdentities.find((o) => o.variant === "source")!,
    norm = r.objectIdentities.find((o) => o.variant === "normalized")!,
    producer = r.operations.find((o) => o.kind === "FINALIZE")!;
  Object.assign(producer, {
    attemptKeys: [
      "z-producer",
      ...Array.from({ length: count - 1 }, (_, i) => "a-status-" + i),
    ],
    producerAttemptKey: "z-producer",
    statusCharges: {
      authenticatedRequests: 1,
      anonymousRequests: 0,
      ingressBytes: 0,
      authenticatedEgressBytes: 0,
      anonymousEgressBytes: 0,
      processingAttempts: 0,
    },
  });
  return {
    ...r,
    internalCleanup: [
      {
        key: "cleanup-source",
        sourceOperationKey: "upload",
        retirementOperationKey: "finalize",
        attachmentId: fixture.id,
        objectId: source.objectId,
        jobSlotKey: "job-source",
      },
    ],
    normalizedCleanup: [
      {
        key: "cleanup-normalized",
        creatorOperationKey: "finalize",
        attachmentId: fixture.id,
        objectId: norm.objectId,
        jobSlotKey: "job-normalized",
      },
    ],
  };
}
const declared = (r = root()) =>
  validatePinnedDeclarations(createPinnedPlanOptions(r))!;
it("lowers lexically-last original producer first, STATUS without roles/processing, and cleanup only to producer", () => {
  const r = root(),
    before = JSON.stringify(r),
    d = declared(r),
    p = lowerPinnedRequestPlan(d),
    family = p.policies.find((p) => p.policyKey === "finalize")!,
    instances = family.instances as any[];
  expect(
    instances.map((i) => [i.policyAttemptKey, i.finalizationMode]),
  ).toEqual([
    ["z-producer", "PRODUCER"],
    ["a-status-0", "STATUS_ONLY"],
    ["a-status-1", "STATUS_ONLY"],
  ]);
  const ops = instances.map((i) =>
    p.prepared.bindings!.operations.find((o) => o.key === i.instanceKey)!,
  );
  expect(ops.map((o) => [o.processingAttempts, o.slotKeys.length])).toEqual([
    [1, 5],
    [0, 0],
    [0, 0],
  ]);
  for (const entry of p.prepared.internalCleanup! as any[])
    expect(
      entry.kind === "SOURCE"
        ? entry.retirementOperationKey
        : entry.creatorOperationKey,
    ).toBe(instances[0].instanceKey);
  expect(p.prepared.slots.filter((s) => s.role === "CLEANUP_JOB")).toHaveLength(
    2,
  );
  expect(
    p.prepared.bindings!.edges.filter((e) =>
      instances.some((i) => i.instanceKey === e.operationKey),
    ),
  ).toHaveLength(9);
  expect(d.catalogue.totals.authenticatedRequests).toBe(5);
  expect(
    d.catalogue.groups.find((g) => g.path.endsWith("/finalize"))!.attemptCount,
  ).toBe(3);
  expect(JSON.stringify(r)).toBe(before);
  expect(Object.isFrozen(family.instances)).toBe(true);
  expect(instances.every(Object.isFrozen)).toBe(true);
});
it("preserves legacy omission and INITIATE mapping", () => {
  const r = root(),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  delete op.producerAttemptKey;
  delete op.statusCharges;
  op.attemptKeys = ["legacy"];
  const p = lowerPinnedRequestPlan(declared(r));
  expect(
    (p.policies.find((p) => p.policyKey === "finalize")!.instances[0] as any)
      .finalizationMode,
  ).toBe("PRODUCER");
  expect(
    p.policies.find((p) => p.policyKey === "init")!.instances[0].initiationMode,
  ).toBe("CREATE_ALLOWED");
});
it("declared processing counts one producer, but preserves conservative per-coarse-request processing ceiling", () => {
  const r = root(3);
  r.envelope.budgets.processingAttempts = 1;
  expect(() => declared(r)).not.toThrow();
  expect(() => lowerPinnedRequestPlan(declared(r))).toThrow(
    "TEST_ADMISSION_REQUEST_LOWERING",
  );
  expect(() => lowerPinnedRequestPlan(declared(root(4)))).not.toThrow();
  expect(() => lowerPinnedRequestPlan(declared(root(5)))).toThrow();
  expect(() => lowerPinnedRequestPlan(declared(root(12)))).toThrow();
});
it.each([
  "partial-key",
  "partial-charges",
  "undefined",
  "null",
  "foreign-key",
  "one-attempt",
  "anon",
  "status-processing",
  "status-request",
  "status-bytes",
  "producer-processing",
  "extra-charge",
  "wrong-kind",
  "duplicate-signature",
])("rejects malformed or ambiguous family %s", (mode) => {
  const r = root(),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  if (mode === "partial-key") delete op.statusCharges;
  if (mode === "partial-charges") delete op.producerAttemptKey;
  if (mode === "undefined") op.producerAttemptKey = undefined;
  if (mode === "null") op.statusCharges = null;
  if (mode === "foreign-key") op.producerAttemptKey = "foreign";
  if (mode === "one-attempt") op.attemptKeys = ["z-producer"];
  if (mode === "anon") op.principal = { kind: "INVALID_CREDENTIAL_NEGATIVE" };
  if (mode === "status-processing")
    (op.statusCharges as any).processingAttempts = 1;
  if (mode === "status-request")
    (op.statusCharges as any).authenticatedRequests = 0;
  if (mode === "status-bytes") (op.statusCharges as any).ingressBytes = 1;
  if (mode === "producer-processing")
    (op.charges as any).processingAttempts = 0;
  if (mode === "extra-charge") (op.statusCharges as any).extra = 0;
  if (mode === "wrong-kind") {
    op.kind = "METADATA";
    delete op.slotKeys;
    op.slotKeys = [];
  }
  if (mode === "duplicate-signature") {
    r.operations.push({
      ...op,
      key: "other-finalize",
      attemptKeys: ["other-producer", "other-status"],
      producerAttemptKey: "other-producer",
      slotKeys: [],
    });
  }
  expect(() => declared(r)).toThrow();
});
it("rejects accessor fields without executing them at the raw declaration boundary", () => {
  const d = declared(),
    r = root(),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  let observed = false;
  Object.defineProperty(op, "statusCharges", {
    enumerable: true,
    get() {
      observed = true;
      throw Error("getter");
    },
  });
  expect(() =>
    validateOperationDeclarations(r.operations, d.inventory, d.envelope),
  ).toThrow("TEST_ADMISSION_OPERATIONS");
  expect(observed).toBe(false);
});

it("retains exact legacy per-attempt declaration totals when both new fields are absent", () => {
  const r = root(3),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  delete op.producerAttemptKey;
  delete op.statusCharges;
  r.envelope.budgets.processingAttempts = 2;
  const baseline = declared();
  expect(() =>
    validateOperationDeclarations(
      r.operations,
      baseline.inventory,
      r.envelope as any,
    ),
  ).toThrow("TEST_ADMISSION_OPERATIONS");
  r.envelope.budgets.processingAttempts = 3;
  expect(
    validateOperationDeclarations(
      r.operations,
      baseline.inventory,
      r.envelope as any,
    ).find((o) => o.kind === "FINALIZE"),
  ).not.toHaveProperty("producerAttemptKey");
});
it("counts every coarse authenticated attempt while charging one declared processing schedule", () => {
  const r = root(4);
  r.envelope.budgets.processingAttempts = 1;
  r.envelope.budgets.authenticatedRequests = 6;
  const d = declared(r);
  expect(d.catalogue.totals.authenticatedRequests).toBe(6);
  expect(
    d.operations.find((o) => o.kind === "FINALIZE")!.charges.processingAttempts,
  ).toBe(1);
  r.envelope.budgets.authenticatedRequests = 5;
  expect(() => declared(r)).toThrow();
});
it.each(["producerAttemptKey", "statusCharges"])(
  "rejects explicit undefined or accessor %s at the direct raw boundary",
  (field) => {
    const d = declared(),
      r = root(),
      op = r.operations.find((o) => o.kind === "FINALIZE")!;
    op[field] = undefined;
    expect(() =>
      validateOperationDeclarations(r.operations, d.inventory, d.envelope),
    ).toThrow();
    let read = false;
    Object.defineProperty(op, field, {
      enumerable: true,
      get() {
        read = true;
        throw Error("getter");
      },
    });
    expect(() =>
      validateOperationDeclarations(r.operations, d.inventory, d.envelope),
    ).toThrow();
    expect(read).toBe(false);
  },
);
it("detaches frozen status schedules and deterministic instance maps from raw mutations", () => {
  const r = root(),
    d = declared(r),
    before = JSON.stringify(d),
    first = lowerPinnedRequestPlan(d),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  (op.statusCharges as any).authenticatedRequests = 0;
  op.producerAttemptKey = "a-status-0";
  (op.attemptKeys as string[]).reverse();
  expect(JSON.stringify(d)).toBe(before);
  expect(lowerPinnedRequestPlan(d)).toEqual(first);
  const parsed = d.operations.find((o) => o.kind === "FINALIZE")!;
  expect(Object.isFrozen(parsed)).toBe(true);
  expect(Object.isFrozen((parsed as any).statusCharges)).toBe(true);
});
it("keeps legacy zero-slot FINALIZE attempts as producers rather than inventing STATUS authority", () => {
  const r = root(2),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  delete op.producerAttemptKey;
  delete op.statusCharges;
  const other = {
    ...op,
    key: "other-finalize",
    principal: { kind: "ACTOR", actorId: id(990), sessionId: id(991) },
    assertion: "EXPECTED_DENIAL",
    attemptKeys: ["other-producer"],
  };
  (r.inventory.actors as any[]).push({ id: id(990), sessionIds: [id(991)] });
  r.operations.push(other);
  op.slotKeys = [];
  r.allocationSlots = r.allocationSlots
    .filter((s) => s.role !== "CLEANUP_JOB")
    .map((s) =>
      s.operationKey === "finalize"
        ? { ...s, operationKey: "other-finalize" }
        : s,
    );
  for (const identity of r.objectIdentities)
    if (identity.operationKey === "finalize")
      identity.operationKey = "other-finalize";
  const { internalCleanup, normalizedCleanup, ...raw } = r,
    d = validatePinnedDeclarations(createPinnedPlanOptions(raw))!,
    p = lowerPinnedRequestPlan(d),
    family = p.policies.find((p) => p.policyKey === "finalize")!;
  expect(family.instances.map((i) => i.policyAttemptKey)).toEqual([
    "a-status-0",
    "z-producer",
  ]);
  expect((family.instances as any[]).map((i) => i.finalizationMode)).toEqual([
    "PRODUCER",
    "PRODUCER",
  ]);
  expect(
    p.prepared
      .bindings!.operations.filter((o) => o.policyKey === "finalize")
      .map((o) => o.processingAttempts),
  ).toEqual([1, 1]);
});

it("rejects explicit producer/status families for IMAGE without changing omitted legacy image declarations", () => {
  const d = declared(),
    r = createPinnedPlanRoot(),
    inventory = validateFixtureInventory(r.inventory, d.envelope),
    op = r.operations.find((o) => o.kind === "FINALIZE")!;
  expect(() =>
    validateOperationDeclarations(r.operations, inventory, d.envelope),
  ).not.toThrow();
  Object.assign(op, {
    producerAttemptKey: "z",
    attemptKeys: ["a", "z"],
    statusCharges: {
      authenticatedRequests: 1,
      anonymousRequests: 0,
      ingressBytes: 0,
      authenticatedEgressBytes: 0,
      anonymousEgressBytes: 0,
      processingAttempts: 0,
    },
  });
  expect(() =>
    validateOperationDeclarations(r.operations, inventory, d.envelope),
  ).toThrow("TEST_ADMISSION_OPERATIONS");
});

function preparationFixture(){const plan=lowerPinnedRequestPlan(declared(root(3))).prepared,query=jest.fn(async(_sql:string,_values?:unknown[])=>({rows:[],rowCount:1})),connect=jest.fn(async()=>({query,release:jest.fn()})),ledger=new RunLedger({connect} as unknown as Pool);return {plan,query,connect,ledger};}
it('prepares durable explicit mode metadata while retaining processing1 producer and processing0 statuses',async()=>{const f=preparationFixture();await expect(f.ledger.prepare(f.plan)).resolves.toBeUndefined();const inserts=f.query.mock.calls.filter(([sql])=>sql.includes('INSERT INTO phase30_test_execution.bound_operations'));expect(inserts.every(([sql])=>sql.includes('finalization_mode'))).toBe(true);const family=inserts.filter(([,v])=>v![7]==='finalize');expect(family.map(([,v])=>[v![5],v![6],v![9]])).toEqual([[1,5,'PRODUCER'],[0,0,'STATUS_ONLY'],[0,0,'STATUS_ONLY']]);});
it('prepares legacy omitted modes as SQL NULL without relaxing same-policy processing equality',async()=>{const r=root(1),raw=r.operations.find(o=>o.kind==='FINALIZE')!;delete raw.producerAttemptKey;delete raw.statusCharges;const plan=lowerPinnedRequestPlan(declared(r)).prepared,f=preparationFixture();await expect(f.ledger.prepare(plan)).resolves.toBeUndefined();for(const [,v]of f.query.mock.calls.filter(([sql])=>sql.includes('INSERT INTO phase30_test_execution.bound_operations')))expect(v![9]).toBeNull();const other=preparationFixture();for(const op of other.plan.bindings!.operations as any[])delete op.finalizationMode;await expect(other.ledger.prepare(other.plan)).rejects.toThrow();expect(other.connect).not.toHaveBeenCalled();});
it.each(['missing-producer','missing-status','null-mix','undefined-mode','wrong-mode','two-producers','bad-producer-roles','status-slots','wrong-route','wrong-auth','wrong-caps','wrong-order','no-policy','uncontrolled'])('rejects malformed explicit prepared family %s before I/O',async mode=>{const f=preparationFixture(),ops=f.plan.bindings!.operations as any[],family=ops.filter(o=>o.policyKey==='finalize'),producer=family[0],status=family[1];for(const op of family)op.finalizationMode=op.processingAttempts===1?'PRODUCER':'STATUS_ONLY';if(mode==='missing-producer')producer.finalizationMode='STATUS_ONLY';if(mode==='missing-status')for(const op of family)op.finalizationMode='PRODUCER';if(mode==='null-mix')delete status.finalizationMode;if(mode==='undefined-mode')status.finalizationMode=undefined;if(mode==='wrong-mode')status.finalizationMode='STATUS';if(mode==='two-producers')Object.assign(status,{finalizationMode:'PRODUCER',processingAttempts:1});if(mode==='bad-producer-roles')f.plan.slots.find(s=>s.role==='PROCESSING_OWNER')!.role='REPLAY_OWNER';if(mode==='status-slots')status.slotKeys=[producer.slotKeys[0]];if(mode==='wrong-route')f.plan.requests!.candidates.find(c=>c.key===f.plan.requests!.attempts.find(a=>f.plan.bindings!.edges.some(e=>e.attemptKey===a.key&&e.operationKey===producer.key))!.candidateKey)!.path='/api/v1/attachments/'+producer.attachmentId;if(mode==='wrong-auth')f.plan.requests!.candidates.find(c=>c.path.endsWith('/finalize'))!.authClass='ANON';if(mode==='wrong-caps')f.plan.requests!.candidates.find(c=>c.path.endsWith('/finalize'))!.egressBytes=1;if(mode==='wrong-order'){const old=producer.key;producer.key='zz-last';for(const slot of f.plan.slots)if(slot.operationKey===old)slot.operationKey=producer.key;for(const edge of f.plan.bindings!.edges)if(edge.operationKey===old)edge.operationKey=producer.key;for(const e of f.plan.internalCleanup! as any[])if(e.retirementOperationKey===old)e.retirementOperationKey=producer.key;else if(e.creatorOperationKey===old)e.creatorOperationKey=producer.key;}if(mode==='no-policy'){delete status.policyKey;delete status.policyAttemptKey;}if(mode==='uncontrolled')f.plan.activationControlRequired=false;await expect(f.ledger.prepare(f.plan)).rejects.toThrow();expect(f.connect).not.toHaveBeenCalled();});
