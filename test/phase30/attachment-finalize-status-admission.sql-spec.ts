import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { SqlHarness } from "../phase22/sql-harness";
import {
  RunLedger,
  RUN_LIMITS,
  type ControlledActiveRun,
  type RequestReservation,
} from "../../src/attachments/test-admission/run-ledger";
import { RUN_LEDGER_DDL } from "../../src/attachments/test-admission/run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
import {
  ActivationControlRepository,
  type ControlTuple,
} from "../../src/attachments/test-admission/activation-control";
type Mode = "PRODUCER" | "STATUS_ONLY" | null;
interface Operation {
  key: string;
  attachmentId: string;
  policy: string | null;
  attempt: string | null;
  mode: Mode;
  processing: number;
  roles: string[];
}
interface Graph {
  runId: string;
  activationId: string;
  manifestSha256: string;
  sourceSha: string;
  notBefore: string;
  expiresAt: string;
  attachmentId: string;
  operations: Operation[];
  slots: {
    key: string;
    operation: string;
    role: string;
    id: string;
    attachmentId: string;
  }[];
  candidates: { key: string; method: string; path: string; auth: string }[];
  attempts: { key: string; candidate: string }[];
  edges: { attempt: string; operation: string }[];
  extraEdges: number;
}
/** Raw SQL bypasses the JavaScript preparer only in one owned random schema.
 * Synthetic receipts are procedural TEST fixtures, never actual boot/provider/ACL authority.
 * No product tables or product migrations are needed for these admission invariants. */
describe("FINALIZE mode admission boundaries below the JavaScript preparer", () => {
  const db = new SqlHarness();
  let ledger: RunLedger, controls: ActivationControlRepository;
  const table = (name: string) => '"' + db.schema + '".' + name;
  beforeAll(async () => {
    await db.open();
    if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
      throw Error("unsafe proof schema");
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
  async function graph(statusCount = 1): Promise<Graph> {
    const now = (await db.pool.query("SELECT clock_timestamp() AS now")).rows[0]
        .now as Date,
      attachmentId = randomUUID();
    const operations: Operation[] = [
      {
        key: "family.0-producer",
        attachmentId,
        policy: "finalize",
        attempt: "producer",
        mode: "PRODUCER",
        processing: 1,
        roles: [
          "PROCESSING_OWNER",
          "DERIVATIVE_ATTEMPT",
          "NORMALIZED_OBJECT",
          "PUT_CLAIM",
          "PUT_SUPERVISION",
        ],
      },
      ...Array.from({ length: statusCount }, (_, i) => ({
        key: "family." + (i + 1) + "-status",
        attachmentId,
        policy: "finalize",
        attempt: "status-" + i,
        mode: "STATUS_ONLY" as const,
        processing: 0,
        roles: [],
      })),
    ];
    const g: Graph = {
      runId: randomUUID(),
      activationId: randomUUID(),
      manifestSha256: createHash("sha256").update(randomUUID()).digest("hex"),
      sourceSha: "a".repeat(40),
      notBefore: new Date(now.getTime() - 1000).toISOString(),
      expiresAt: new Date(now.getTime() + 120000).toISOString(),
      attachmentId,
      operations,
      slots: [],
      candidates: [
        {
          key: "finalize",
          method: "POST",
          path: "/api/v1/attachments/" + attachmentId + "/finalize",
          auth: "AUTH",
        },
      ],
      attempts: operations.map((_, i) => ({
        key: "request." + i,
        candidate: "finalize",
      })),
      edges: [],
      extraEdges: 0,
    };
    rebuild(g);
    return g;
  }
  function rebuild(g: Graph) {
    g.slots = g.operations.flatMap((o) =>
      o.roles.map((role, i) => ({
        key: o.key + ".slot." + i,
        operation: o.key,
        role,
        id: randomUUID(),
        attachmentId: o.attachmentId,
      })),
    );
    g.edges = g.attempts.flatMap((a) =>
      g.operations.map((o) => ({ attempt: a.key, operation: o.key })),
    );
  }
  async function insert(c: PoolClient, g: Graph) {
    await c.query(
      "INSERT INTO " +
        table("runs") +
        "(run_id,activation_id,manifest_sha256,source_sha,service_id,not_before,expires_at,limits,slot_count,candidate_count,request_count,operation_count,edge_count,operation_slot_count,activation_control_required) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,true)",
      [
        g.runId,
        g.activationId,
        g.manifestSha256,
        g.sourceSha,
        "srv-dahnerh594qs73fp3420",
        g.notBefore,
        g.expiresAt,
        JSON.stringify(RUN_LIMITS),
        g.slots.length,
        g.candidates.length,
        g.attempts.length,
        g.operations.length,
        g.edges.length + g.extraEdges,
        g.slots.length,
      ],
    );
    for (const s of g.slots)
      await c.query(
        "INSERT INTO " +
          table("slots") +
          "(run_id,slot_key,operation_key,role,id,attachment_id) VALUES($1,$2,$3,$4,$5,$6)",
        [g.runId, s.key, s.operation, s.role, s.id, s.attachmentId],
      );
    for (const candidate of g.candidates)
      await c.query(
        "INSERT INTO " +
          table("request_candidates") +
          "(run_id,candidate_key,method,path,auth_class,ingress_bytes,egress_bytes) VALUES($1,$2,$3,$4,$5,0,0)",
        [
          g.runId,
          candidate.key,
          candidate.method,
          candidate.path,
          candidate.auth,
        ],
      );
    for (const attempt of g.attempts)
      await c.query(
        "INSERT INTO " +
          table("request_attempts") +
          "(run_id,attempt_key,candidate_key) VALUES($1,$2,$3)",
        [g.runId, attempt.key, attempt.candidate],
      );
    for (const o of g.operations) {
      await c.query(
        "INSERT INTO " +
          table("bound_operations") +
          "(run_id,operation_key,attachment_id,ingress_bytes,egress_bytes,processing_attempts,slot_count,policy_key,policy_attempt_key,finalization_mode) VALUES($1,$2,$3,0,0,$4,$5,$6,$7,$8)",
        [
          g.runId,
          o.key,
          o.attachmentId,
          o.processing,
          o.roles.length,
          o.policy,
          o.attempt,
          o.mode,
        ],
      );
      for (const s of g.slots.filter((s) => s.operation === o.key))
        await c.query(
          "INSERT INTO " +
            table("operation_slots") +
            "(run_id,operation_key,slot_key) VALUES($1,$2,$3)",
          [g.runId, o.key, s.key],
        );
    }
    for (const edge of g.edges)
      await c.query(
        "INSERT INTO " +
          table("operation_edges") +
          "(run_id,attempt_key,operation_key) VALUES($1,$2,$3)",
        [g.runId, edge.attempt, edge.operation],
      );
  }
  const seal = (c: PoolClient, g: Graph) =>
    c.query(
      "UPDATE " +
        table("runs") +
        " SET preparation_sealed=true WHERE run_id=$1",
      [g.runId],
    );
  async function prepare(g: Graph) {
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await insert(c, g);
      await seal(c, g);
      await c.query("COMMIT");
    } catch (error) {
      await c.query("ROLLBACK");
      throw error;
    } finally {
      c.release();
    }
  }
  async function activate(g: Graph): Promise<ControlledActiveRun> {
    const t: ControlTuple = {
      runId: g.runId,
      activationId: g.activationId,
      sourceSha: g.sourceSha,
      manifestSha256: g.manifestSha256,
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev",
      deploymentId: "dep-synthetic-status-admission",
      bootId: randomUUID(),
      notBefore: g.notBefore,
      expiresAt: g.expiresAt,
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
        await db.pool.query("SELECT clock_timestamp() AS now")
      ).rows[0].now.toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    });
    return ledger.activateControlled(t);
  }
  async function absent(g: Graph) {
    expect(
      (
        await db.pool.query(
          "SELECT run_id FROM " + table("runs") + " WHERE run_id=$1",
          [g.runId],
        )
      ).rows,
    ).toEqual([]);
  }
  async function bindProducer(g: Graph, active: ControlledActiveRun) {
    return ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "finalize"),
      {
        policyKey: "finalize",
        instanceKeys: g.operations
          .filter((o) => o.policy === "finalize")
          .map((o) => o.key),
      },
    );
  }
  async function statusPair(
    c: PoolClient,
    g: Graph,
    request: RequestReservation,
    changeMode = false,
  ) {
    const status = g.operations.find((o) => o.mode === "STATUS_ONLY")!;
    await c.query(
      "UPDATE " +
        table("request_attempts") +
        " SET state='BOUND',bound_operation_key=$3 WHERE run_id=$1 AND attempt_key=$2",
      [g.runId, request.attemptKey, status.key],
    );
    await c.query(
      "UPDATE " +
        table("bound_operations") +
        " SET state='BOUND',bound_attempt_key=$3" +
        (changeMode ? ",finalization_mode=NULL" : "") +
        " WHERE run_id=$1 AND operation_key=$2",
      [g.runId, status.key, request.attemptKey],
    );
  }
  it("seals a raw complete explicit family and binds exactly one processing attempt", async () => {
    const g = await graph();
    await prepare(g);
    const active = await activate(g),
      producer = await bindProducer(g, active);
    expect(producer.policyAttemptKey).toBe("producer");
    expect(producer.slots).toHaveLength(5);
    const status = await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "finalize"),
      { policyKey: "finalize", instanceKeys: g.operations.map((o) => o.key) },
    );
    expect(status.policyAttemptKey).toBe("status-0");
    expect(status.slots).toHaveLength(0);
    expect(
      (
        await db.pool.query(
          "SELECT counters FROM " + table("runs") + " WHERE run_id=$1",
          [g.runId],
        )
      ).rows[0].counters,
    ).toMatchObject({ authenticatedRequests: 2, processingAttempts: 1 });
  });
  it("keeps legacy NULL mode same-policy processing equality strict", async () => {
    const valid = await graph();
    for (const op of valid.operations) {
      op.mode = null;
      op.processing = 1;
    }
    await expect(prepare(valid)).resolves.toBeUndefined();
    const invalid = await graph();
    for (const op of invalid.operations) op.mode = null;
    await expect(prepare(invalid)).rejects.toMatchObject({ code: "P0001" });
    await absent(invalid);
  });
  it.each(["PRODUCER", "STATUS_ONLY"] as const)(
    "rejects mixing a legacy NULL member with explicit %s",
    async (retained) => {
      const g = await graph();
      for (const op of g.operations) if (op.mode !== retained) op.mode = null;
      await expect(prepare(g)).rejects.toMatchObject({ code: "P0001" });
      await absent(g);
    },
  );
  it.each([
    "MISSING_PRODUCER",
    "DUPLICATE_PRODUCER",
    "STATUS_FIRST",
    "WRONG_ROLE",
  ] as const)(
    "rejects %s specifically at sealing after valid row/mapping insertion",
    async (mode) => {
      const g = await graph();
      if (mode === "MISSING_PRODUCER") {
        g.operations = g.operations.filter((o) => o.mode === "STATUS_ONLY");
        g.operations.push({
          key: "filler",
          attachmentId: g.attachmentId,
          policy: null,
          attempt: null,
          mode: null,
          processing: 0,
          roles: ["ATTACHMENT"],
        });
      }
      if (mode === "DUPLICATE_PRODUCER") {
        const first = g.operations[0];
        g.operations.push({
          ...first,
          key: "family.2-producer",
          attempt: "producer-extra",
          roles: [...first.roles],
        });
        g.attempts.push({ key: "request.2", candidate: "finalize" });
      }
      if (mode === "STATUS_FIRST") g.operations[0].key = "zz-producer";
      if (mode === "WRONG_ROLE") g.operations[0].roles[0] = "REPLAY_OWNER";
      rebuild(g);
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        await insert(c, g);
        await expect(seal(c, g)).rejects.toMatchObject({ code: "P0001" });
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
      await absent(g);
    },
  );
  it.each(["PATH", "AUTH", "ATTACHMENT"] as const)(
    "rejects an otherwise generic-compatible STATUS edge with wrong %s",
    async (mode) => {
      const g = await graph(),
        candidate = {
          key: "wrong",
          method: mode === "AUTH" ? "GET" : "POST",
          path:
            mode === "PATH"
              ? "/api/v1/attachments/" + g.attachmentId
              : mode === "AUTH"
                ? "/api/v1/attachments/" + g.attachmentId + "/content"
                : "/api/v1/attachments/" + randomUUID() + "/finalize",
          auth: mode === "AUTH" ? "ANON" : "AUTH",
        };
      g.candidates.push(candidate);
      g.attempts.push({ key: "request.wrong", candidate: "wrong" });
      g.extraEdges = 1;
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        await insert(c, g);
        await expect(
          c.query(
            "INSERT INTO " +
              table("operation_edges") +
              "(run_id,attempt_key,operation_key) VALUES($1,$2,$3)",
            [
              g.runId,
              "request.wrong",
              g.operations.find((o) => o.mode === "STATUS_ONLY")!.key,
            ],
          ),
        ).rejects.toMatchObject({ code: "P0001" });
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
      await absent(g);
    },
  );
  it("keeps mode immutable during an otherwise valid reciprocal STATUS binding", async () => {
    const g = await graph();
    await prepare(g);
    const active = await activate(g);
    await bindProducer(g, active);
    const request = await ledger.reserveRequest(active, "finalize");
    for (const change of [false, true]) {
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        if (change)
          await expect(statusPair(c, g, request, true)).rejects.toMatchObject({
            code: "P0001",
          });
        else {
          await statusPair(c, g, request);
          await expect(
            c.query("SET CONSTRAINTS ALL IMMEDIATE"),
          ).resolves.toBeDefined();
        }
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    }
    expect(
      (
        await db.pool.query(
          "SELECT finalization_mode,state FROM " +
            table("bound_operations") +
            " WHERE run_id=$1 AND operation_key=$2",
          [g.runId, g.operations[1].key],
        )
      ).rows,
    ).toEqual([{ finalization_mode: "STATUS_ONLY", state: "AVAILABLE" }]);
  });
  it("denies a STATUS-only subset before the producer binds and permits it afterward without refunding the failed request", async () => {
    const g = await graph(2);
    await prepare(g);
    const active = await activate(g),
      statusKey = g.operations[1].key;
    await expect(
      ledger.bindMatchedPolicy(
        await ledger.reserveRequest(active, "finalize"),
        { policyKey: "finalize", instanceKeys: [statusKey] },
      ),
    ).rejects.toThrow();
    const producer = await bindProducer(g, active);
    expect(producer.policyAttemptKey).toBe("producer");
    const status = await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "finalize"),
      { policyKey: "finalize", instanceKeys: [statusKey] },
    );
    expect(status.policyAttemptKey).toBe("status-0");
    expect(
      (
        await db.pool.query(
          "SELECT counters FROM " + table("runs") + " WHERE run_id=$1",
          [g.runId],
        )
      ).rows[0].counters,
    ).toMatchObject({ authenticatedRequests: 3, processingAttempts: 1 });
    expect(
      (
        await db.pool.query(
          "SELECT state FROM " +
            table("request_attempts") +
            " WHERE run_id=$1 ORDER BY attempt_key",
          [g.runId],
        )
      ).rows.map((r) => r.state),
    ).toEqual(["RESERVED", "BOUND", "BOUND"]);
  });
  it.each(["REQUEST_ONLY", "OPERATION_ONLY"] as const)(
    "preserves the existing one-sided binding rejection: %s",
    async (mode) => {
      const g = await graph();
      await prepare(g);
      const active = await activate(g),
        request = await ledger.reserveRequest(active, "finalize"),
        producer = g.operations[0],
        c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        if (mode === "REQUEST_ONLY") {
          await c.query(
            "UPDATE " +
              table("request_attempts") +
              " SET state='BOUND',bound_operation_key=$3 WHERE run_id=$1 AND attempt_key=$2",
            [g.runId, request.attemptKey, producer.key],
          );
          await expect(
            c.query("SET CONSTRAINTS ALL IMMEDIATE"),
          ).rejects.toMatchObject({ code: "P0001" });
        } else
          await expect(
            c.query(
              "UPDATE " +
                table("bound_operations") +
                " SET state='BOUND',bound_attempt_key=$3 WHERE run_id=$1 AND operation_key=$2",
              [g.runId, producer.key, request.attemptKey],
            ),
          ).rejects.toMatchObject({ code: "P0001" });
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
      expect(
        (
          await db.pool.query(
            "SELECT state FROM " +
              table("bound_operations") +
              " WHERE run_id=$1",
            [g.runId],
          )
        ).rows.every((r) => r.state === "AVAILABLE"),
      ).toBe(true);
    },
  );
});
