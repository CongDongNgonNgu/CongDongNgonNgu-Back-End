import { createDiagnosticPgOwner } from "../../src/attachments/test-admission/diagnostic-pg-owner";

/** Actual approved PostgreSQL18 connection lifetime; no product/schema writes or mock driver. */
describe("diagnostic PostgreSQL original resource owner", () => {
  const owners: ReturnType<typeof createDiagnosticPgOwner>[] = [];
  function owner() {
    const connectionString = process.env.PHASE22_TEST_DATABASE_URL;
    if (!connectionString)
      throw Error("PHASE22_TEST_DATABASE_URL_REQUIRED_NO_SKIP");
    const result = createDiagnosticPgOwner({ connectionString });
    owners.push(result);
    return result;
  }
  afterEach(async () => {
    const results = await Promise.allSettled(
      owners.splice(0).map((o) => o.finishResourcePhase()),
    );
    // Error cases intentionally retain DEBT, while every actual client must still end.
    for (const result of results) {
      if (result.status === "rejected" && !(result.reason instanceof Error))
        throw result.reason;
    }
  });
  it("joins actual callback queries, pool end and all original client end events", async () => {
    const o = owner();
    const observed = await o.sql.query<{ version: number; schema: string }>(
      "SELECT current_setting('server_version_num')::int AS version,current_schema() AS schema",
    );
    expect(observed.rows[0].version).toBeGreaterThanOrEqual(180000);
    expect(observed.rows[0].schema).toBe("public");
    const receipt = await o.finishResourcePhase();
    expect(o.inspectClosure(receipt)).toBe("OWNED_PG_CLOSED");
    expect(o.snapshot()).toMatchObject({
      state: "CLOSED",
      pendingOriginalTasks: 0,
      leasedClients: 0,
      endAcknowledged: true,
    });
    expect(o.snapshot().clientsCreated).toBeGreaterThan(0);
    expect(o.snapshot().clientsEnded).toBe(o.snapshot().clientsCreated);
    expect(() => o.inspectClosure({ ...receipt })).toThrow();
    await expect(o.sql.query("SELECT 1")).rejects.toThrow();
  }, 30000);
  it("preserves the same borrowed transaction client until actual release", async () => {
    const o = owner(),
      c = await o.sql.connect();
    try {
      await c.query("BEGIN");
      const one = await c.query<{ value: number }>(
        "SELECT $1::int AS value",
        [37],
      );
      expect(one.rows).toEqual([{ value: 37 }]);
      await c.query("COMMIT");
      expect(o.snapshot().leasedClients).toBe(1);
    } finally {
      c.release();
    }
    const receipt = await o.finishResourcePhase();
    expect(o.inspectClosure(receipt)).toBe("OWNED_PG_CLOSED");
    expect(o.snapshot().clientsEnded).toBe(o.snapshot().clientsCreated);
  }, 30000);
  it("retains original query-error debt after genuine driver/client closure", async () => {
    const o = owner();
    await expect(o.sql.query("SELECT 1 / 0")).rejects.toThrow();
    await expect(o.finishResourcePhase()).rejects.toThrow();
    expect(o.snapshot()).toMatchObject({
      state: "DEBT",
      pendingOriginalTasks: 0,
      leasedClients: 0,
      endAcknowledged: true,
    });
    expect(o.snapshot().clientsEnded).toBe(o.snapshot().clientsCreated);
  }, 30000);
  it("does not manufacture release when final resource phase starts too early", async () => {
    const o = owner(),
      c = await o.sql.connect();
    const terminal = o.finishResourcePhase();
    void terminal.catch(() => undefined);
    expect(o.snapshot()).toMatchObject({ state: "DEBT", leasedClients: 1 });
    try {
      await expect(c.query("SELECT 1")).rejects.toThrow();
    } finally {
      c.release();
    }
    await expect(terminal).rejects.toThrow();
    expect(o.snapshot()).toMatchObject({
      state: "DEBT",
      leasedClients: 0,
      pendingOriginalTasks: 0,
      endAcknowledged: true,
    });
    expect(o.snapshot().clientsEnded).toBe(o.snapshot().clientsCreated);
  }, 30000);

  it("joins actual borrowed users without sealing SQL or ending the original pool", async () => {
    const o = owner(),
      client = await o.sql.connect();
    let joined = false;
    const users = o.joinOriginalUsers().then(() => {
      joined = true;
    });
    await client.query("BEGIN READ ONLY");
    expect((await client.query("SELECT 37 AS value")).rows).toEqual([
      { value: 37 },
    ]);
    await client.query("COMMIT");
    expect(joined).toBe(false);
    expect(o.snapshot().endRequested).toBe(false);
    client.release();
    await users;
    expect(o.snapshot()).toMatchObject({
      state: "OPEN",
      leasedClients: 0,
      endRequested: false,
    });
    expect((await o.sql.query("SELECT 41 AS value")).rows).toEqual([
      { value: 41 },
    ]);
    await o.joinOriginalUsers();
    expect(o.inspectClosure(await o.finishResourcePhase())).toBe(
      "OWNED_PG_CLOSED",
    );
  }, 30000);
  it("preserves actual query error debt while another original transaction lease is still owned", async () => {
    const o = owner(),
      client = await o.sql.connect();
    let terminal = false;
    try {
      await client.query("BEGIN READ ONLY");
      await expect(o.sql.query("SELECT 1 / 0")).rejects.toThrow();
      const users = o.joinOriginalUsers();
      void users.then(
        () => {
          terminal = true;
        },
        () => {
          terminal = true;
        },
      );
      expect((await client.query("SELECT 53 AS value")).rows).toEqual([
        { value: 53 },
      ]);
      expect(terminal).toBe(false);
      expect(o.snapshot().endRequested).toBe(false);
      await client.query("COMMIT");
      client.release();
      await expect(users).rejects.toThrow();
      expect(o.snapshot()).toMatchObject({
        state: "DEBT",
        leasedClients: 0,
        pendingOriginalTasks: 0,
        endRequested: false,
      });
    } finally {
      if (o.snapshot().leasedClients) client.release();
    }
    await expect(o.finishResourcePhase()).rejects.toThrow();
    expect(o.snapshot().clientsEnded).toBe(o.snapshot().clientsCreated);
  }, 30000);
});
