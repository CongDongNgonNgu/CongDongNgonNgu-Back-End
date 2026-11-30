import { RunLedger } from "../../src/attachments/test-admission/run-ledger";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
import { ActivationControlRepository } from "../../src/attachments/test-admission/activation-control";
import { createHash, randomUUID } from "node:crypto";
import { SqlHarness } from "../phase22/sql-harness";
import {
  RUN_LEDGER_DDL,
  RUN_LIMITS,
} from "../../src/attachments/test-admission/run-ledger-schema";
/** Raw admission metadata only in an owned random schema. No product/provider authority. */
describe("explicit source upload replay admission metadata", () => {
  const db = new SqlHarness();
  const table = (n: string) => '"' + db.schema + '".' + n;
  let ledger: RunLedger, controls: ActivationControlRepository;
  beforeAll(async () => {
    await db.open();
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
    } as any;
    ledger = new RunLedger(pool);
    controls = new ActivationControlRepository(pool);
  }, 30000);
  afterAll(async () => db.close());
  async function graph() {
    const now = (
        await db.pool.query("SELECT clock_timestamp() AS t")
      ).rows[0].t.getTime(),
      id = randomUUID();
    return {
      run: randomUUID(),
      activation: randomUUID(),
      attachment: id,
      notBefore: new Date(now - 1000),
      expires: new Date(now + 120000),
      method: "PUT",
      path: "/api/v1/attachments/" + id + "/content",
      ops: [
        {
          key: "upload.0-creator",
          mode: "CREATE_SOURCE" as string | null,
          roles: [
            "UPLOAD_OWNER",
            "SOURCE_OBJECT",
            "SOURCE_ATTEMPT",
            "PUT_CLAIM",
            "PUT_SUPERVISION",
          ],
        },
        {
          key: "upload.1-replay",
          mode: "COMPLETED_REPLAY" as string | null,
          roles: ["REPLAY_OWNER"],
        },
      ],
    };
  }
  async function insert(c: any, g: Awaited<ReturnType<typeof graph>>) {
    const count = g.ops.reduce((n, o) => n + o.roles.length, 0);
    await c.query(
      "INSERT INTO " +
        table("runs") +
        "(run_id,activation_id,manifest_sha256,source_sha,service_id,not_before,expires_at,limits,slot_count,candidate_count,request_count,operation_count,edge_count,operation_slot_count,activation_control_required) VALUES($1,$2,$3,$4,$5,$6,$7,$8, $9,1,$10,$10,$11,$9,true)",
      [
        g.run,
        g.activation,
        createHash("sha256").update(randomUUID()).digest("hex"),
        "a".repeat(40),
        "srv-dahnerh594qs73fp3420",
        g.notBefore,
        g.expires,
        JSON.stringify(RUN_LIMITS),
        count,
        g.ops.length,
        g.ops.length * g.ops.length,
      ],
    );
    for (const o of g.ops)
      for (let i = 0; i < o.roles.length; i++)
        await c.query(
          "INSERT INTO " +
            table("slots") +
            "(run_id,slot_key,operation_key,role,id,attachment_id) VALUES($1,$2,$3,$4,$5,$6)",
          [
            g.run,
            o.key + "." + i,
            o.key,
            o.roles[i],
            randomUUID(),
            g.attachment,
          ],
        );
    await c.query(
      "INSERT INTO " +
        table("request_candidates") +
        "(run_id,candidate_key,method,path,auth_class,ingress_bytes,egress_bytes) VALUES($1,$2,$3,$4,$5,3,0)",
      [g.run, "upload", g.method, g.path, "AUTH"],
    );
    for (let i = 0; i < g.ops.length; i++)
      await c.query(
        "INSERT INTO " +
          table("request_attempts") +
          "(run_id,attempt_key,candidate_key) VALUES($1,$2,$3)",
        [g.run, "request." + i, "upload"],
      );
    for (const o of g.ops) {
      await c.query(
        "INSERT INTO " +
          table("bound_operations") +
          "(run_id,operation_key,attachment_id,ingress_bytes,egress_bytes,processing_attempts,slot_count,policy_key,policy_attempt_key,source_upload_mode) VALUES($1,$2,$3,3,0,0,$4,$5,$6,$7)",
        [g.run, o.key, g.attachment, o.roles.length, "upload", o.key, o.mode],
      );
      for (let i = 0; i < o.roles.length; i++)
        await c.query(
          "INSERT INTO " +
            table("operation_slots") +
            "(run_id,operation_key,slot_key) VALUES($1,$2,$3)",
          [g.run, o.key, o.key + "." + i],
        );
    }
    for (let i = 0; i < g.ops.length; i++)
      for (const o of g.ops)
        await c.query(
          "INSERT INTO " +
            table("operation_edges") +
            "(run_id,attempt_key,operation_key) VALUES($1,$2,$3)",
          [g.run, "request." + i, o.key],
        );
  }
  const seal = (c: any, g: Awaited<ReturnType<typeof graph>>) =>
    c.query(
      "UPDATE " +
        table("runs") +
        " SET preparation_sealed=true WHERE run_id=$1",
      [g.run],
    );
  async function prepare(g: Awaited<ReturnType<typeof graph>>) {
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await insert(c, g);
      await seal(c, g);
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }
  async function activate(g: Awaited<ReturnType<typeof graph>>) {
    const t = {
      runId: g.run,
      activationId: g.activation,
      sourceSha: "a".repeat(40),
      manifestSha256: (
        await db.pool.query(
          "SELECT manifest_sha256 FROM " + table("runs") + " WHERE run_id=$1",
          [g.run],
        )
      ).rows[0].manifest_sha256,
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev" as const,
      deploymentId: "dep-synthetic-upload-replay",
      bootId: randomUUID(),
      notBefore: g.notBefore.toISOString(),
      expiresAt: g.expires.toISOString(),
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
  it("rejects replay-only selection before creator binding and retains full failed-attempt ingress charge", async () => {
    const g = await graph();
    g.ops.push({
      key: "upload.2-replay",
      mode: "COMPLETED_REPLAY",
      roles: ["REPLAY_OWNER"],
    });
    await prepare(g);
    const active = await activate(g);
    await expect(
      ledger.bindMatchedPolicy(await ledger.reserveRequest(active, "upload"), {
        policyKey: "upload",
        instanceKeys: ["upload.1-replay"],
      }),
    ).rejects.toThrow();
    const creator = await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "upload"),
      { policyKey: "upload", instanceKeys: g.ops.map((o) => o.key) },
    );
    const replay = await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "upload"),
      { policyKey: "upload", instanceKeys: ["upload.1-replay"] },
    );
    expect(creator.slots).toHaveLength(5);
    expect(replay.slots).toHaveLength(1);
    expect(replay.slots[0].role).toBe("REPLAY_OWNER");
    expect(creator.slots.some((s) => s.id === replay.slots[0].id)).toBe(false);
    expect(
      (
        await db.pool.query(
          "SELECT counters FROM " + table("runs") + " WHERE run_id=$1",
          [g.run],
        )
      ).rows[0].counters,
    ).toMatchObject({
      authenticatedRequests: 3,
      ingressBytes: 9,
      processingAttempts: 0,
    });
    expect(
      (
        await db.pool.query(
          "SELECT state FROM " +
            table("request_attempts") +
            " WHERE run_id=$1 ORDER BY attempt_key",
          [g.run],
        )
      ).rows.map((r) => r.state),
    ).toEqual(["RESERVED", "BOUND", "BOUND"]);
  });
  it("keeps source mode immutable during a valid original replay binding and preserves the unconsumed reservation", async () => {
    const g = await graph();
    await prepare(g);
    const active = await activate(g);
    await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "upload"),
      { policyKey: "upload", instanceKeys: g.ops.map((o) => o.key) },
    );
    const receipt = await ledger.reserveRequest(active, "upload");
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "UPDATE " +
          table("request_attempts") +
          " SET state='BOUND',bound_operation_key=$3 WHERE run_id=$1 AND attempt_key=$2",
        [g.run, receipt.attemptKey, "upload.1-replay"],
      );
      await expect(
        c.query(
          "UPDATE " +
            table("bound_operations") +
            " SET state='BOUND',bound_attempt_key=$3,source_upload_mode=NULL WHERE run_id=$1 AND operation_key=$2",
          [g.run, "upload.1-replay", receipt.attemptKey],
        ),
      ).rejects.toMatchObject({ code: "P0001" });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    const original = await ledger.bindMatchedPolicy(receipt, {
      policyKey: "upload",
      instanceKeys: ["upload.1-replay"],
    });
    expect(original.slots).toHaveLength(1);
    expect(
      (
        await db.pool.query(
          "SELECT source_upload_mode,state FROM " +
            table("bound_operations") +
            " WHERE run_id=$1 AND operation_key=$2",
          [g.run, "upload.1-replay"],
        )
      ).rows,
    ).toEqual([{ source_upload_mode: "COMPLETED_REPLAY", state: "BOUND" }]);
  });
  it("seals one source creator and one replay owner with full conservative ingress and no processing charge", async () => {
    const g = await graph(),
      c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await insert(c, g);
      await expect(seal(c, g)).resolves.toBeDefined();
      await c.query("SET CONSTRAINTS ALL IMMEDIATE");
      await c.query("COMMIT");
      expect(
        (
          await db.pool.query(
            "SELECT source_upload_mode,processing_attempts,slot_count FROM " +
              table("bound_operations") +
              " WHERE run_id=$1 ORDER BY operation_key",
            [g.run],
          )
        ).rows,
      ).toEqual([
        {
          source_upload_mode: "CREATE_SOURCE",
          processing_attempts: 0,
          slot_count: 5,
        },
        {
          source_upload_mode: "COMPLETED_REPLAY",
          processing_attempts: 0,
          slot_count: 1,
        },
      ]);
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });
  it.each([
    "MISSING_CREATOR",
    "DUPLICATE_CREATOR",
    "REPLAY_FIRST",
    "WRONG_CREATOR_ROLE",
    "WRONG_REPLAY_ROLE",
  ] as const)(
    "rejects %s at sealing after complete generic-compatible inserts",
    async (mode) => {
      const g = await graph();
      if (mode === "MISSING_CREATOR") g.ops = g.ops.slice(1);
      if (mode === "DUPLICATE_CREATOR")
        g.ops.push({
          ...g.ops[0],
          key: "upload.2-creator",
          roles: [...g.ops[0].roles],
        });
      if (mode === "REPLAY_FIRST") g.ops[0].key = "zz-creator";
      if (mode === "WRONG_CREATOR_ROLE") g.ops[0].roles[0] = "REPLAY_OWNER";
      if (mode === "WRONG_REPLAY_ROLE") g.ops[1].roles[0] = "UPLOAD_OWNER";
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        await insert(c, g);
        await expect(seal(c, g)).rejects.toMatchObject({ code: "P0001" });
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
      expect(
        (
          await db.pool.query(
            "SELECT 1 FROM " + table("runs") + " WHERE run_id=$1",
            [g.run],
          )
        ).rowCount,
      ).toBe(0);
    },
  );
  it("rejects NULL and explicit upload-mode mixing without weakening old schedule equality", async () => {
    const g = await graph();
    g.ops[1].mode = null;
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await expect(insert(c, g)).rejects.toMatchObject({ code: "P0001" });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
  it("rejects wrong explicit upload route at the existing edge admission boundary", async () => {
    const g = await graph();
    g.path = "/api/v1/attachments/" + g.attachment + "/finalize";
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await expect(insert(c, g)).rejects.toMatchObject({ code: "P0001" });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
