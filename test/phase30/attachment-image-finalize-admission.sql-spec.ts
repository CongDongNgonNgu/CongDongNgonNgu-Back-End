import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { SqlHarness } from "../phase22/sql-harness";
import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
import { createControlledVideoPlanRoot } from "./pinned-video-plan-fixture";
import { createPinnedPlanOptions } from "./pinned-plan-fixture";
import { validatePinnedDeclarations } from "../../src/attachments/test-admission/pinned-declarations";
import { lowerPinnedRequestPlan } from "../../src/attachments/test-admission/request-plan-lowering";
import {
  RunLedger,
  type PreparedRun,
} from "../../src/attachments/test-admission/run-ledger";
import { RUN_LEDGER_DDL } from "../../src/attachments/test-admission/run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
import { ActivationControlRepository } from "../../src/attachments/test-admission/activation-control";
/** Raw complete IMAGE/VIDEO admission in an exact owned schema; synthetic control is not runtime/provider authority. */
describe.each(["IMAGE", "VIDEO"] as const)("complete %s producer/status/cleanup admission below JS", (format) => {
  const db = new SqlHarness();
  let ledger: RunLedger, controls: ActivationControlRepository;
  const table = (name: string) => '"' + db.schema + '".' + name;
  beforeAll(async () => {
    await db.open();
    if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
      throw Error("unsafe schema");
    await db.pool.query(
      RUN_LEDGER_DDL.replace(/phase30_test_execution/g, db.schema),
    );
    await db.pool.query(
      ACTIVATION_CONTROL_DDL.replace(/phase30_test_execution/g, db.schema),
    );
    const pool = {
      connect: async () => {
        const c = await db.pool.connect();
        return {
          query: (sql: string, values?: unknown[]) =>
            c.query(sql.replace(/phase30_test_execution/g, db.schema), values),
          release: () => c.release(),
        };
      },
    } as unknown as Pool;
    ledger = new RunLedger(pool);
    controls = new ActivationControlRepository(pool);
  }, 180000);
  afterAll(async () => db.close());
  async function completePlan(status = false) {
    const r = (format === "VIDEO" ? createControlledVideoPlanRoot : createControlledImagePlanRoot)(status),
      now = (
        await db.pool.query("SELECT clock_timestamp() AS t")
      ).rows[0].t.getTime();
    r.envelope.notBefore = new Date(now - 1000).toISOString();
    r.envelope.expiresAt = new Date(now + 120000).toISOString();
    const options = createPinnedPlanOptions(r);
    options.nowMs = now;
    options.receipt.observedAt = new Date(now).toISOString();
    return lowerPinnedRequestPlan(validatePinnedDeclarations(options)!)
      .prepared;
  }
  async function rawComplete(c: PoolClient, p: PreparedRun) {
    const requests = p.requests!,
      bindings = p.bindings!,
      entries = p.internalCleanup! as any[];
    await c.query(
      "INSERT INTO " +
        table("runs") +
        "(run_id,activation_id,manifest_sha256,source_sha,service_id,not_before,expires_at,limits,slot_count,candidate_count,request_count,operation_count,edge_count,operation_slot_count,activation_control_required,internal_cleanup_count,internal_slot_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,true,$15,$15)",
      [
        p.runId,
        p.activationId,
        p.manifestSha256,
        p.sourceSha,
        "srv-dahnerh594qs73fp3420",
        p.notBefore,
        p.expiresAt,
        JSON.stringify(p.limits),
        p.slots.length,
        requests.candidates.length,
        requests.attempts.length,
        bindings.operations.length,
        bindings.edges.length,
        bindings.operations.reduce((n, o) => n + o.slotKeys.length, 0),
        entries.length,
      ],
    );
    for (const slot of p.slots)
      await c.query(
        "INSERT INTO " +
          table("slots") +
          "(run_id,slot_key,operation_key,role,id,attachment_id) VALUES($1,$2,$3,$4,$5,$6)",
        [
          p.runId,
          slot.key,
          slot.operationKey,
          slot.role,
          slot.id,
          slot.attachmentId,
        ],
      );
    for (const cand of requests.candidates)
      await c.query(
        "INSERT INTO " +
          table("request_candidates") +
          "(run_id,candidate_key,method,path,auth_class,ingress_bytes,egress_bytes) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          p.runId,
          cand.key,
          cand.method,
          cand.path,
          cand.authClass,
          cand.ingressBytes,
          cand.egressBytes,
        ],
      );
    for (const a of requests.attempts)
      await c.query(
        "INSERT INTO " +
          table("request_attempts") +
          "(run_id,attempt_key,candidate_key) VALUES($1,$2,$3)",
        [p.runId, a.key, a.candidateKey],
      );
    for (const o of bindings.operations) {
      await c.query(
        "INSERT INTO " +
          table("bound_operations") +
          "(run_id,operation_key,attachment_id,ingress_bytes,egress_bytes,processing_attempts,slot_count,policy_key,policy_attempt_key,finalization_mode,source_upload_mode,finalization_format) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
        [
          p.runId,
          o.key,
          o.attachmentId,
          o.ingressBytes,
          o.egressBytes,
          o.processingAttempts,
          o.slotKeys.length,
          o.policyKey ?? null,
          o.policyAttemptKey ?? null,
          o.finalizationMode ?? null,
          o.sourceUploadMode ?? null,
          o.finalizationFormat ?? null,
        ],
      );
      for (const key of o.slotKeys)
        await c.query(
          "INSERT INTO " +
            table("operation_slots") +
            "(run_id,operation_key,slot_key) VALUES($1,$2,$3)",
          [p.runId, o.key, key],
        );
    }
    for (const edge of bindings.edges)
      await c.query(
        "INSERT INTO " +
          table("operation_edges") +
          "(run_id,attempt_key,operation_key) VALUES($1,$2,$3)",
        [p.runId, edge.attemptKey, edge.operationKey],
      );
    for (const e of entries)
      await c.query(
        "INSERT INTO " +
          table("internal_cleanup_entries") +
          "(run_id,entry_key,kind,format,creator_operation_key,retirement_operation_key,attachment_id,object_id,attempt_id,claim_id,supervision_id,sha256,byte_count,job_slot_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
        [
          p.runId,
          e.key,
          e.kind,
          e.kind === "SOURCE" ? null : e.format,
          e.creatorOperationKey,
          e.kind === "SOURCE" ? (e.retirementOperationKey ?? null) : null,
          e.attachmentId,
          e.objectId,
          e.attemptId,
          e.claimId,
          e.supervisionId,
          e.kind === "SOURCE" ? e.sha256 : null,
          e.kind === "SOURCE" ? e.byteCount : null,
          e.jobSlotKey,
        ],
      );
  }

  const producer = (p: PreparedRun) =>
    p.bindings!.operations.find((o) => o.finalizationMode === "PRODUCER")!;
  const candidate = (p: PreparedRun) => {
    const key = producer(p).key,
      edge = p.bindings!.edges.find((e) => e.operationKey === key)!;
    return p.requests!.attempts.find((a) => a.key === edge.attemptKey)!
      .candidateKey;
  };
  async function prepareRaw(p: PreparedRun) {
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await rawComplete(c, p);
      await c.query(
        "UPDATE " +
          table("runs") +
          " SET preparation_sealed=true WHERE run_id=$1",
        [p.runId],
      );
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async function reject(p: PreparedRun, code = "P0001") {
    await expect(prepareRaw(p)).rejects.toMatchObject({ code });
    expect(
      (
        await db.pool.query(
          "SELECT 1 FROM " + table("runs") + " WHERE run_id=$1",
          [p.runId],
        )
      ).rowCount,
    ).toBe(0);
  }
  async function activate(p: PreparedRun) {
    const t = {
      runId: p.runId,
      activationId: p.activationId,
      manifestSha256: p.manifestSha256,
      sourceSha: p.sourceSha,
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev" as const,
      deploymentId: "dep-synthetic-full-image",
      bootId: randomUUID(),
      notBefore: p.notBefore,
      expiresAt: p.expiresAt,
    };
    await controls.arm(t);
    await controls.storeReceipt(t, {
      service: t.service,
      branch: t.branch,
      sha: t.sourceSha,
      manifestSha256: t.manifestSha256,
      deploymentId: t.deploymentId,
      bootId: t.bootId,
      observedAt: (
        await db.pool.query("SELECT clock_timestamp() AS t")
      ).rows[0].t.toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    });
    return ledger.activateControlled(t);
  }
  it.each([false, true])(
    "seals complete raw media eight-role producer plus all three jobs (STATUS=%s) and binds one processing charge",
    async (status) => {
      const p = await completePlan(status);
      await prepareRaw(p);
      const active = await activate(p),
        c = candidate(p),
        keys = p
          .bindings!.operations.filter((o) => o.policyKey === "finalize")
          .map((o) => o.key),
        first = await ledger.bindMatchedPolicy(
          await ledger.reserveRequest(active, c),
          { policyKey: "finalize", instanceKeys: keys },
        );
      expect(first.slots).toHaveLength(8);
      expect(first.slots.filter((s) => s.role === "PUT_CLAIM")).toHaveLength(2);
      expect(
        first.slots.filter((s) => s.role === "PUT_SUPERVISION"),
      ).toHaveLength(2);
      if (status) {
        const next = await ledger.bindMatchedPolicy(
          await ledger.reserveRequest(active, c),
          { policyKey: "finalize", instanceKeys: keys },
        );
        expect(next.slots).toEqual([]);
      }
      expect(
        (
          await db.pool.query(
            "SELECT count(*)::int n FROM " +
              table("internal_cleanup_entries") +
              " WHERE run_id=$1",
            [p.runId],
          )
        ).rows[0].n,
      ).toBe(3);
    },
  );
  it.each(["MISSING_THUMBNAIL", "THIRD_CLAIM", "TWO_PROCESSORS"] as const)(
    "rejects malformed media producer role graph %s during full admission/sealing",
    async (mode) => {
      const p = await completePlan(),
        op = producer(p),
        slots = p.slots.filter((s) => s.operationKey === op.key);
      const target =
        mode === "MISSING_THUMBNAIL"
          ? slots.find((s) => s.role === "THUMBNAIL_OBJECT")!
          : mode === "THIRD_CLAIM"
            ? slots.find((s) => s.role === "PUT_SUPERVISION")!
            : slots.find((s) => s.role === "PUT_CLAIM")!;
      target.role =
        mode === "MISSING_THUMBNAIL"
          ? "SOURCE_OBJECT"
          : mode === "THIRD_CLAIM"
            ? "PUT_CLAIM"
            : "PROCESSING_OWNER";
      await reject(p);
    },
  );
  it("rejects media and legacy NULL profile mixing within one policy", async () => {
    const p = await completePlan(true),
      status = p.bindings!.operations.find(
        (o) => o.finalizationMode === "STATUS_ONLY",
      )!;
    delete status.finalizationFormat;
    await reject(p);
  });
  it("rejects an untagged eight-role producer without weakening legacy TEXT five-role cardinality", async () => {
    const p = await completePlan();
    delete producer(p).finalizationFormat;
    await reject(p, "23514");
  });
  it("requires explicit media mode even for a single producer", async () => {
    const p = await completePlan();
    delete producer(p).finalizationMode;
    await reject(p, "23514");
  });
  it("keeps media format immutable in an otherwise valid reciprocal STATUS binding", async () => {
    const p = await completePlan(true);
    await prepareRaw(p);
    const active = await activate(p),
      key = candidate(p),
      family = p.bindings!.operations.filter((o) => o.policyKey === "finalize");
    await ledger.bindMatchedPolicy(await ledger.reserveRequest(active, key), {
      policyKey: "finalize",
      instanceKeys: family.map((o) => o.key),
    });
    const receipt = await ledger.reserveRequest(active, key),
      status = family.find((o) => o.finalizationMode === "STATUS_ONLY")!,
      c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "UPDATE " +
          table("request_attempts") +
          " SET state='BOUND',bound_operation_key=$3 WHERE run_id=$1 AND attempt_key=$2",
        [p.runId, receipt.attemptKey, status.key],
      );
      await expect(
        c.query(
          "UPDATE " +
            table("bound_operations") +
            " SET state='BOUND',bound_attempt_key=$3,finalization_format=NULL WHERE run_id=$1 AND operation_key=$2",
          [p.runId, status.key, receipt.attemptKey],
        ),
      ).rejects.toMatchObject({ code: "P0001" });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    const bound = await ledger.bindMatchedPolicy(receipt, {
      policyKey: "finalize",
      instanceKeys: [status.key],
    });
    expect(bound.slots).toEqual([]);
  });
  it("prepares genuine canonical media through JS and SQL with separate variant cleanup tuples", async () => {
    const p = await completePlan();
    await ledger.prepare(p);
    const e = (
      await db.pool.query(
        "SELECT kind,format,attempt_id,claim_id,supervision_id FROM " +
          table("internal_cleanup_entries") +
          " WHERE run_id=$1 ORDER BY kind",
        [p.runId],
      )
    ).rows;
    expect(e.map((r) => [r.kind, r.format])).toEqual([
      ["NORMALIZED", format],
      ["SOURCE", null],
      ["THUMBNAIL", format],
    ]);
    expect(e[0].attempt_id).toBe(e[2].attempt_id);
    expect(e[0].claim_id).not.toBe(e[2].claim_id);
    expect(e[0].supervision_id).not.toBe(e[2].supervision_id);
  });
  it.each([
    "missing-thumbnail",
    "shared-claim",
    "shared-supervision",
    "wrong-attempt",
    "no-jobs",
  ] as const)(
    "rejects incomplete or aliased raw media cleanup graph %s",
    async (mode) => {
      const p = await completePlan(),
        entries = p.internalCleanup! as any[],
        normal = entries.find((e) => e.kind === "NORMALIZED"),
        thumb = entries.find((e) => e.kind === "THUMBNAIL");
      if (mode === "missing-thumbnail") {
        p.internalCleanup = entries.filter((e) => e !== thumb);
        p.slots = p.slots.filter((s) => s.key !== thumb.jobSlotKey);
      }
      if (mode === "no-jobs") {
        p.internalCleanup = [];
        p.slots = p.slots.filter((s) => s.role !== "CLEANUP_JOB");
      }
      if (mode === "shared-claim") thumb.claimId = normal.claimId;
      if (mode === "shared-supervision")
        thumb.supervisionId = normal.supervisionId;
      if (mode === "wrong-attempt") thumb.attemptId = randomUUID();
      await reject(p);
    },
  );

  it.each(["NORMALIZED","THUMBNAIL"] as const)("enforces exact media manifest cap on cleanup binding %s",async kind=>{
    const p=await completePlan();await prepareRaw(p);const active=await activate(p),op=producer(p);
    await ledger.bindMatchedPolicy(await ledger.reserveRequest(active,candidate(p)),{policyKey:"finalize",instanceKeys:[op.key]});
    const entry=(p.internalCleanup as any[]).find(e=>e.kind===kind),owner=p.slots.find(s=>s.operationKey===op.key&&s.role==="PROCESSING_OWNER")!.id;
    const cap=kind==="THUMBNAIL"?262144:format==="VIDEO"?3145728:4194304;
    for(const size of [cap,cap+1]){const c=await db.pool.connect();try{await c.query("BEGIN");const update=c.query("UPDATE "+table("internal_cleanup_entries")+" SET state='BOUND',proof_kind='SETTLED',retirement_purpose='FINALIZE_FAILURE',executing_operation_key=$3,lease_owner=$4,attachment_version=2,object_version=1,manifest_sha256=$5,manifest_byte_count=$6 WHERE run_id=$1 AND entry_key=$2",[p.runId,entry.key,op.key,owner,"b".repeat(64),size]);if(size===cap)await expect(update).resolves.toMatchObject({rowCount:1});else await expect(update).rejects.toMatchObject({code:"23514"});}finally{await c.query("ROLLBACK");c.release();}}
  });
  it("enforces linked media source cap below JS even with compatible raw ingress ceilings",async()=>{
    const cap=format==="VIDEO"?3145728:4194304;
    for(const size of [cap,cap+1]){const p=await completePlan(),source=(p.internalCleanup as any[]).find(e=>e.kind==="SOURCE"),upload=p.bindings!.operations.find(o=>o.key===source.creatorOperationKey)!;source.byteCount=size;upload.ingressBytes=size;p.requests!.candidates.find(c=>c.method==="PUT"&&c.path.endsWith("/content"))!.ingressBytes=size;if(size===cap)await prepareRaw(p);else await reject(p,format==="VIDEO"?"P0001":"23514");}
  });
  it("rejects cross-format producer/cleanup correlation below JS", async()=>{
    const p=await completePlan(),thumbnail=(p.internalCleanup as any[]).find(e=>e.kind==="THUMBNAIL");
    thumbnail.format=format==="VIDEO"?"IMAGE":"VIDEO";
    await reject(p);
  });
  it("retains four IMAGE graphs while refusing four VIDEO producers under the same processing budget", async () => {
    const plans: PreparedRun[] = [];
    for (let i = 0; i < 4; i++) {
      const p = await completePlan(),
        prefix = "g" + i + ".",
        key = (v: string) => prefix + v;
      for (const slot of p.slots) {
        slot.key = key(slot.key);
        slot.operationKey = key(slot.operationKey);
      }
      for (const c of p.requests!.candidates) c.key = key(c.key);
      for (const a of p.requests!.attempts) {
        a.key = key(a.key);
        a.candidateKey = key(a.candidateKey);
      }
      for (const o of p.bindings!.operations) {
        o.key = key(o.key);
        if (o.policyKey) o.policyKey = key(o.policyKey);
        if (o.policyAttemptKey) o.policyAttemptKey = key(o.policyAttemptKey);
        o.slotKeys = o.slotKeys.map(key);
      }
      for (const edge of p.bindings!.edges) {
        edge.operationKey = key(edge.operationKey);
        edge.attemptKey = key(edge.attemptKey);
      }
      for (const e of p.internalCleanup! as any[]) {
        e.key = key(e.key);
        e.creatorOperationKey = key(e.creatorOperationKey);
        if (e.retirementOperationKey)
          e.retirementOperationKey = key(e.retirementOperationKey);
        e.jobSlotKey = key(e.jobSlotKey);
      }
      plans.push(p);
    }
    const p = plans[0];
    p.slots = plans.flatMap((p) => p.slots);
    p.requests = {
      candidates: plans.flatMap((p) => p.requests!.candidates),
      attempts: plans.flatMap((p) => p.requests!.attempts),
    };
    // One observable request candidate per method/path/auth signature, including
    // the shared initiation POST. Attempts stay distinct and keep their edges.
    const candidates = new Map<
      string,
      NonNullable<PreparedRun["requests"]>["candidates"][number]
    >();
    const candidateKeys = new Map<string, string>();
    for (const c of p.requests.candidates) {
      const signature = JSON.stringify([c.method, c.path, c.authClass]);
      const prior = candidates.get(signature);
      if (prior) {
        if (
          prior.ingressBytes !== c.ingressBytes ||
          prior.egressBytes !== c.egressBytes
        )
          throw Error("incompatible shared candidate");
        candidateKeys.set(c.key, prior.key);
      } else candidates.set(signature, c);
    }
    for (const a of p.requests.attempts)
      a.candidateKey = candidateKeys.get(a.candidateKey) ?? a.candidateKey;
    p.requests.candidates = [...candidates.values()];
    p.bindings = {
      operations: plans.flatMap((p) => p.bindings!.operations),
      edges: plans.flatMap((p) => p.bindings!.edges),
    };
    p.internalCleanup = plans.flatMap((p) => p.internalCleanup!);
    if(format === "VIDEO") { await reject(p); return; }
    await prepareRaw(p);
    expect(p.limits.processingAttempts).toBe(4);
    expect(
      (
        await db.pool.query(
          "SELECT kind,count(*)::int n FROM " +
            table("internal_cleanup_entries") +
            " WHERE run_id=$1 GROUP BY kind ORDER BY kind",
          [p.runId],
        )
      ).rows,
    ).toEqual([
      { kind: "NORMALIZED", n: 4 },
      { kind: "SOURCE", n: 4 },
      { kind: "THUMBNAIL", n: 4 },
    ]);
  }, 60000);
});
