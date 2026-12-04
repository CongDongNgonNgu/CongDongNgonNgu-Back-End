import { randomUUID } from "node:crypto";
import { SqlHarness } from "../phase22/sql-harness";
import { STARTUP_EXPECTATION_SELECT } from "../../src/attachments/test-admission/startup-expectation-reader";
/** Actual source DDL in an exact-owned disposable schema ONLY; no canonical/history installation. */
describe("immutable startup expectation schema", () => {
  const db = new SqlHarness();
  let table: string, closed: Promise<void> | undefined;
  const close = () => (closed ??= db.close());
  beforeAll(async () => {
    try {
      await db.open();
      if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
        throw Error("UNOWNED_STARTUP_SCHEMA");
      const ddl =
        require("../../src/attachments/test-admission/startup-expectation-schema").STARTUP_EXPECTATION_DDL;
      expect(typeof ddl).toBe("string");
      if (!ddl.includes("phase30_test_execution.startup_expectations"))
        throw Error("FIXED_STARTUP_TABLE_REQUIRED");
      table = '"' + db.schema + '".startup_expectations';
      await db.pool.query(
        ddl.replaceAll("phase30_test_execution.", '"' + db.schema + '".'),
      );
    } catch (original) {
      try {
        await close();
      } catch (cleanup) {
        throw new AggregateError(
          [original, cleanup],
          "STARTUP_SCHEMA_SETUP_DEBT",
        );
      }
      throw original;
    }
  }, 180000);
  afterAll(async () => close(), 180000);
  function row(): Record<string, unknown> {
    return {
      schema: 1,
      waiting_nonce: randomUUID(),
      run_id: randomUUID(),
      activation_id: randomUUID(),
      source_sha: "a".repeat(40),
      manifest_sha256: "b".repeat(64),
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev",
      not_before: "2026-12-04T00:00:00.123Z",
      expires_at: "2026-12-04T00:10:00.123Z",
      expected_deployment_id: "dep-schema-only",
      processor_resources_sha256: "d".repeat(64),
      observed_at: "2026-12-04T00:00:30.456Z",
    };
  }
  async function insert(r: Record<string, unknown>) {
    const keys = Object.keys(row());
    return db.pool.query(
      "INSERT INTO " +
        table +
        "(" +
        keys.join(",") +
        ") VALUES(" +
        keys.map((_, i) => "$" + (i + 1)).join(",") +
        ") RETURNING waiting_nonce",
      keys.map((k) => r[k]),
    );
  }
  it("accepts the fixed row before run preparation and supports the exact production SELECT", async () => {
    const r = row();
    expect((await insert(r)).rows).toEqual([
      { waiting_nonce: r.waiting_nonce },
    ]);
    const marker = "FROM phase30_test_execution.startup_expectations";
    if (STARTUP_EXPECTATION_SELECT.split(marker).length !== 2)
      throw Error("QUERY_NAMESPACE_DRIFT");
    const result = await db.pool.query(
      STARTUP_EXPECTATION_SELECT.replace(marker, "FROM " + table),
      [
        r.waiting_nonce,
        r.run_id,
        r.activation_id,
        r.source_sha,
        r.manifest_sha256,
        r.service,
        r.branch,
        r.not_before,
        r.expires_at,
      ],
    );
    expect(result.rowCount).toBe(1);
    expect(result.rows[0].entry).toMatchObject({
      waitingNonce: r.waiting_nonce,
      expectedDeploymentId: r.expected_deployment_id,
      processorResourcesSha256: r.processor_resources_sha256,
      notBefore: r.not_before,
      expiresAt: r.expires_at,
      observedAt: r.observed_at,
    });
  });
  it("rejects a conflicting expectation for the same original waiting nonce", async () => {
    const r = row();
    await insert(r);
    await expect(
      insert({ ...r, expected_deployment_id: "dep-conflict" }),
    ).rejects.toMatchObject({ code: "23505" });
  });
  it.each([
    ["schema", 2],
    ["waiting_nonce", "00000000-0000-0000-0000-000000000000"],
    ["run_id", "00000000-0000-0000-0000-000000000000"],
    ["activation_id", "00000000-0000-0000-0000-000000000000"],
    ["source_sha", "A".repeat(40)],
    ["manifest_sha256", "b".repeat(63)],
    ["processor_resources_sha256", "D".repeat(64)],
    ["service", "foreign"],
    ["branch", "main"],
    ["expected_deployment_id", "dep-INVALID"],
    ["not_before", "2026-12-04T00:00:00.123456Z"],
    ["expires_at", "2026-12-04T00:10:00.124Z"],
    ["observed_at", "2026-12-03T23:59:59.999Z"],
    ["observed_at", "2026-12-04T00:10:00.124Z"],
    ["expires_at", "infinity"],
  ])("rejects invalid immutable %s=%s", async (key, value) => {
    await expect(insert({ ...row(), [key]: value })).rejects.toMatchObject({
      code: "23514",
    });
  });
  it("rejects missing operator resource digest", async () => {
    await expect(
      insert({ ...row(), processor_resources_sha256: null }),
    ).rejects.toMatchObject({ code: "23502" });
  });
  it.each(["UPDATE", "DELETE", "TRUNCATE"])(
    "rejects %s without losing or changing existing expectation history",
    async (operation) => {
      const r = row();
      await insert(r);
      const before = (
        await db.pool.query("SELECT count(*)::int n FROM " + table)
      ).rows[0].n;
      const sql =
        operation === "UPDATE"
          ? "UPDATE " +
            table +
            " SET source_sha='" +
            "e".repeat(40) +
            "' WHERE waiting_nonce=$1"
          : operation === "DELETE"
            ? "DELETE FROM " + table + " WHERE waiting_nonce=$1"
            : "TRUNCATE " + table;
      await expect(
        db.pool.query(sql, operation === "TRUNCATE" ? [] : [r.waiting_nonce]),
      ).rejects.toMatchObject({ code: "P0001" });
      expect(
        (await db.pool.query("SELECT count(*)::int n FROM " + table)).rows[0].n,
      ).toBe(before);
      expect(
        (
          await db.pool.query(
            "SELECT source_sha FROM " + table + " WHERE waiting_nonce=$1",
            [r.waiting_nonce],
          )
        ).rows,
      ).toEqual([{ source_sha: r.source_sha }]);
    },
  );
});
