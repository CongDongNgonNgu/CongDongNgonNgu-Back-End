import { randomUUID } from "node:crypto";
import { SqlHarness } from "../phase22/sql-harness";
import { STARTUP_EXPECTATION_SELECT } from "../../src/attachments/test-admission/startup-expectation-reader";

/** PostgreSQL18 query/serialization proof ONLY. Uses the exact production SELECT with
 * one checked namespace substitution. Does NOT invoke the remote-only reader factory,
 * install canonical tables, attest cold boot, validate operator truth or approve grants.
 * The table's proposed row constraints below belong only to this isolated fixture. */
describe("startup expectation fixed SELECT in exact owned SQL", () => {
  const db = new SqlHarness();
  let closeTask: Promise<void> | undefined;
  const closeOriginal = () => (closeTask ??= db.close());
  let table: string, select: string;
  beforeAll(async () => {
    try {
      await db.open();
      if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
        throw Error("UNOWNED_EXPECTATION_SCHEMA");
      const marker = "FROM phase30_test_execution.startup_expectations";
      if (STARTUP_EXPECTATION_SELECT.split(marker).length !== 2)
        throw Error("EXPECTATION_QUERY_NAMESPACE_DRIFT");
      table = `"${db.schema}".startup_expectations`;
      select = STARTUP_EXPECTATION_SELECT.replace(marker, `FROM ${table}`);
      await db.pool.query(`CREATE TABLE ${table} (
        schema integer NOT NULL CHECK(schema=1), waiting_nonce uuid NOT NULL,
        run_id uuid NOT NULL, activation_id uuid NOT NULL, source_sha text NOT NULL,
        manifest_sha256 text NOT NULL, service text NOT NULL, branch text NOT NULL,
        not_before timestamptz NOT NULL, expires_at timestamptz NOT NULL,
        expected_deployment_id text NOT NULL,
        processor_resources_sha256 text NOT NULL CHECK(processor_resources_sha256 ~ '^[a-f0-9]{64}$'),
        observed_at timestamptz NOT NULL
      )`);
    } catch (original) {
      try {
        await closeOriginal();
      } catch (cleanup) {
        throw new AggregateError(
          [original, cleanup],
          "EXPECTATION_FIXTURE_SETUP_DEBT",
        );
      }
      throw original;
    }
  }, 180000);
  afterAll(async () => closeOriginal(), 180000);
  beforeEach(async () => {
    await db.pool.query(`TRUNCATE ${table}`);
  });
  function row() {
    return {
      schema: 1,
      waitingNonce: randomUUID(),
      runId: randomUUID(),
      activationId: randomUUID(),
      sourceSha: "a".repeat(40),
      manifestSha256: "b".repeat(64),
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev",
      notBefore: "2026-12-04T00:00:00.123Z",
      expiresAt: "2026-12-04T00:10:00.123Z",
      expectedDeploymentId: "dep-query-only",
      processorResourcesSha256: "d".repeat(64),
      observedAt: "2026-12-04T00:00:30.456Z",
    };
  }
  const values = (r: ReturnType<typeof row>) => [
    r.waitingNonce,
    r.runId,
    r.activationId,
    r.sourceSha,
    r.manifestSha256,
    r.service,
    r.branch,
    r.notBefore,
    r.expiresAt,
  ];
  async function insert(
    r: ReturnType<typeof row>,
    digest: unknown = r.processorResourcesSha256,
  ) {
    await db.pool.query(
      `INSERT INTO ${table} VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [r.schema, ...values(r), r.expectedDeploymentId, digest, r.observedAt],
    );
  }
  async function query(args: unknown[], timezone = "UTC") {
    const client = await db.pool.connect();
    let began = false;
    try {
      await client.query("BEGIN READ ONLY");
      began = true;
      await client.query("SET LOCAL statement_timeout='2000ms'");
      await client.query("SET LOCAL lock_timeout='500ms'");
      await client.query("SELECT set_config('TimeZone',$1,true)", [timezone]);
      const before = (await client.query("SELECT clock_timestamp() AS now"))
        .rows[0].now as Date;
      const result = await client.query(select, args);
      const after = (await client.query("SELECT clock_timestamp() AS now"))
        .rows[0].now as Date;
      await client.query("COMMIT");
      began = false;
      return { result, before, after };
    } catch (original) {
      if (began) {
        try {
          await client.query("ROLLBACK");
        } catch (cleanup) {
          throw new AggregateError(
            [original, cleanup],
            "EXPECTATION_QUERY_ROLLBACK_DEBT",
          );
        }
      }
      throw original;
    } finally {
      client.release();
    }
  }
  it("round-trips closed row JSON/UTC milliseconds/resource digest and same-query server clock", async () => {
    const original = row();
    await insert(original);
    const { result, before, after } = await query(
      values(original),
      "Pacific/Chatham",
    );
    expect(result.rowCount).toBe(1);
    expect(result.rows[0].entry).toEqual(original);
    expect(result.rows[0].observed_at).toBeInstanceOf(Date);
    expect(result.rows[0].observed_at.getTime()).toBeGreaterThanOrEqual(
      before.getTime(),
    );
    expect(result.rows[0].observed_at.getTime()).toBeLessThanOrEqual(
      after.getTime(),
    );
  });
  it.each([
    "waitingNonce",
    "runId",
    "activationId",
    "sourceSha",
    "manifestSha256",
    "service",
    "branch",
    "notBefore",
    "expiresAt",
  ] as const)(
    "filters exact original %s, no newest-row fallback",
    async (field) => {
      const original = row();
      await insert(original);
      const changed = {
        ...original,
        [field]: ["notBefore", "expiresAt"].includes(field)
          ? "2026-12-04T00:09:00.999Z"
          : ["waitingNonce", "runId", "activationId"].includes(field)
            ? randomUUID()
            : "foreign",
      };
      expect((await query(values(changed))).result.rowCount).toBe(0);
    },
  );
  it("returns absence without choosing another process's expectation", async () => {
    await insert(row());
    expect((await query(values(row()))).result.rowCount).toBe(0);
  });
  it("does not hide duplicates/conflicting operator rows behind LIMIT1", async () => {
    const original = row();
    await insert(original);
    await insert({
      ...original,
      expectedDeploymentId: "dep-conflicting",
      processorResourcesSha256: "e".repeat(64),
    });
    const { result } = await query(values(original));
    expect(result.rowCount).toBe(2);
    expect(result.rows.map((r) => r.entry.expectedDeploymentId).sort()).toEqual(
      ["dep-conflicting", "dep-query-only"],
    );
    // The original reader's separate unit proof rejects length>1 before COMMIT/delivery.
  });
  it.each([null, "D".repeat(64), "d".repeat(63)])(
    "proposed fixture row requires resource digest %s",
    async (digest) => {
      await expect(insert(row(), digest)).rejects.toMatchObject({
        code: digest === null ? "23502" : "23514",
      });
      expect(
        (await db.pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]
          .n,
      ).toBe(0);
    },
  );
  it("same fixed SELECT requires the digest column; fixture-only DDL rolls back", async () => {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `ALTER TABLE ${table} RENAME COLUMN processor_resources_sha256 TO omitted_resource_digest`,
      );
      await expect(client.query(select, values(row()))).rejects.toMatchObject({
        code: "42703",
      });
    } finally {
      try {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
    const original = row();
    await insert(original);
    expect(
      (await query(values(original))).result.rows[0].entry
        .processorResourcesSha256,
    ).toBe(original.processorResourcesSha256);
  });
});
