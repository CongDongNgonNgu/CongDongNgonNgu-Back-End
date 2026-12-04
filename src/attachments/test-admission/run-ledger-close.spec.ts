import { randomUUID } from "node:crypto";
import { RunLedger } from "./run-ledger";
/** Driver model for original tuple/ACK ownership only; actualSQL boundary proof remains separate. */
async function fixture(mode = "active") {
  const tuple = {
    runId: randomUUID(),
    activationId: randomUUID(),
    sourceSha: "a".repeat(40),
    manifestSha256: "b".repeat(64),
    service: "srv-dahnerh594qs73fp3420",
    branch: "dev",
    deploymentId: "dep-close-model",
    bootId: randomUUID(),
    notBefore: "2026-12-04T00:00:00.000Z",
    expiresAt: "2026-12-04T00:10:00.000Z",
  };
  const calls: { sql: string; values?: unknown[] }[] = [];
  let closed = false,
    phase = false,
    enter!: () => void,
    release!: () => void;
  const entered = new Promise<void>((r) => (enter = r)),
    ack = new Promise<void>((r) => (release = r));
  const query = jest.fn(
    async (sql: string, values?: unknown[]): Promise<any> => {
      calls.push({ sql, values });
      if (phase && sql === "COMMIT") {
        if (mode === "held") {
          enter();
          await ack;
        }
        if (mode === "unknown") throw Error("ACK_UNKNOWN");
      }
      if (phase && sql.includes("FROM phase30_test_execution.runs"))
        return {
          rowCount: mode === "foreign" ? 0 : 1,
          rows:
            mode === "foreign"
              ? []
              : [{ state: mode === "closed" ? "CLOSED" : "ACTIVE" }],
        };
      if (
        phase &&
        sql.includes("FROM phase30_test_execution.activation_controls")
      )
        return {
          rowCount: mode === "control" ? 0 : 1,
          rows: mode === "control" ? [] : [{}],
        };
      if (phase && sql.includes("SET state='CLOSED'")) closed = true;
      return { rowCount: 1, rows: [{}] };
    },
  );
  const client = { query, release: jest.fn() },
    connect = jest.fn(async () => client),
    ledger = new RunLedger({ connect, query });
  const active = await ledger.activateControlled(tuple);
  calls.length = 0;
  connect.mockClear();
  phase = true;
  return {
    ledger,
    active,
    tuple,
    calls,
    query,
    connect,
    entered,
    release,
    closed: () => closed,
  };
}
const close = (l: RunLedger, a: any) => (l as any).closeControlled(a);
it("closes only its original tuple with run then consumed-control locks and no counter/slot mutation", async () => {
  const f = await fixture();
  await close(f.ledger, f.active);
  const locks = f.calls.filter((c) => c.sql.includes("FOR UPDATE"));
  expect(locks[0].sql).toContain("FROM phase30_test_execution.runs");
  expect(locks[1].sql).toContain(
    "FROM phase30_test_execution.activation_controls",
  );
  expect(locks[1].sql).toContain("state='CONSUMED'");
  const update = f.calls.find((c) => c.sql.includes("SET state='CLOSED'"))!;
  expect(update).toBeDefined();
  for (const value of Object.values(f.tuple))
    expect(update.values).toContain(value);
  expect(
    f.calls.filter((c) =>
      /INSERT|DELETE|BURNED|counters|activation_controls SET/i.test(c.sql),
    ),
  ).toHaveLength(0);
  expect(f.calls.at(-1)?.sql).toBe("COMMIT");
  expect(f.closed()).toBe(true);
});
it("copied and foreign-ledger handles cannot issue cleanup SQL", async () => {
  const a = await fixture(),
    b = await fixture();
  await expect(close(a.ledger, { ...a.active })).rejects.toThrow();
  await expect(close(b.ledger, a.active)).rejects.toThrow();
  expect(a.connect).not.toHaveBeenCalled();
  expect(b.connect).not.toHaveBeenCalled();
});
it("same original held close returns the same task and no second dispatch", async () => {
  const f = await fixture("held"),
    task = close(f.ledger, f.active);
  await f.entered;
  expect(close(f.ledger, f.active)).toBe(task);
  expect(f.connect).toHaveBeenCalledTimes(1);
  f.release();
  await task;
  expect(close(f.ledger, f.active)).toBe(task);
  expect(f.connect).toHaveBeenCalledTimes(1);
});
it("unknown close ACK remains sealed and cannot create a replacement SQL attempt", async () => {
  const f = await fixture("unknown");
  await expect(close(f.ledger, f.active)).rejects.toThrow();
  const count = f.calls.length;
  await expect(close(f.ledger, f.active)).rejects.toThrow();
  expect(f.calls).toHaveLength(count);
  expect(f.calls.at(-1)?.sql).toBe("ROLLBACK");
});
it.each(["foreign", "control"])(
  "mismatched original %s SQL row denies state mutation",
  async (mode) => {
    const f = await fixture(mode);
    await expect(close(f.ledger, f.active)).rejects.toThrow();
    expect(f.closed()).toBe(false);
    expect(f.calls.at(-1)?.sql).toBe("ROLLBACK");
  },
);
it("an exact already-CLOSED original can acknowledge monotonically without updating history", async () => {
  const f = await fixture("closed");
  await close(f.ledger, f.active);
  expect(f.closed()).toBe(false);
  expect(f.calls.at(-1)?.sql).toBe("COMMIT");
});
it("late replaced local ownership method cannot approve a copied close handle", async () => {
  const f = await fixture(),
    hook = jest.fn(() => f.active);
  Object.defineProperty(f.ledger, "requireControlled", {
    get() {
      hook();
      return () => f.active;
    },
  });
  await expect(close(f.ledger, { ...f.active })).rejects.toThrow();
  expect(hook).not.toHaveBeenCalled();
  expect(f.connect).not.toHaveBeenCalled();
});
it("scoped source retirement returns zero only for its genuine original run with no captured sources", async () => {
  const f = await fixture(),
    retire = (f.ledger as any).retireUnfinalizedSources;
  expect(typeof retire).toBe("function");
  expect(await retire.call(f.ledger, f.active)).toEqual({ remaining: 0 });
  await expect(retire.call(f.ledger, { ...f.active })).rejects.toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});
