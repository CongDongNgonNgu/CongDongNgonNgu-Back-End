import { OwnedSchemaFixtures } from "../../../test/phase30/owned-schema-fixture";
const schema = "phase30_evolution_" + "a".repeat(32);
it("ends the exact original pool and drops its known-created schema when first DDL rejects", async () => {
  const events: string[] = [],
    failure = Error("FIRST_DDL_FIXTURE_FAILURE"),
    pool = {
      end: jest.fn(async () => {
        events.push("END_ACK");
      }),
    };
  const admin = {
      query: jest.fn(async (sql: string) => {
        events.push(sql);
      }),
    },
    registry = new OwnedSchemaFixtures(admin);
  await expect(
    registry.setup(
      schema,
      () => pool,
      async (original) => {
        expect(original).toBe(pool);
        events.push("FIRST_DDL_REJECT");
        throw failure;
      },
    ),
  ).rejects.toBe(failure);
  expect(events).toEqual([
    'CREATE SCHEMA "' + schema + '"',
    "FIRST_DDL_REJECT",
    "END_ACK",
    'DROP SCHEMA "' + schema + '" CASCADE',
  ]);
  expect(pool.end).toHaveBeenCalledTimes(1);
  expect(registry.debt()).toEqual([]);
});
it("retains exact drop debt and original installation error after actual pool end ACK", async () => {
  const failure = Error("INSTALL_FAIL"),
    drop = Error("DROP_FAIL"),
    pool = { end: jest.fn(async () => {}) },
    admin = {
      query: jest.fn(async (sql: string) => {
        if (sql.startsWith("DROP")) throw drop;
      }),
    },
    registry = new OwnedSchemaFixtures(admin);
  const error = await registry
    .setup(
      schema,
      () => pool,
      async () => {
        throw failure;
      },
    )
    .catch((e) => e);
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors).toEqual([failure, expect.any(AggregateError)]);
  expect(pool.end).toHaveBeenCalledTimes(1);
  expect(registry.debt()).toEqual([
    { schema, creationUnknown: false, poolClosed: true, schemaDropped: false },
  ]);
});
it("retains original pending end, never drops early or mints a replacement cleanup task", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((r) => {
      finish = r;
    }),
    pool = { end: jest.fn(() => pending) },
    admin = { query: jest.fn(async (_sql: string) => {}) },
    registry = new OwnedSchemaFixtures(admin),
    failure = Error("INSTALL");
  let settled = false;
  const task = registry
    .setup(
      schema,
      () => pool,
      async () => {
        throw failure;
      },
    )
    .catch((e) => {
      settled = true;
      return e;
    });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  expect(settled).toBe(false);
  expect(admin.query).toHaveBeenCalledTimes(1);
  expect(registry.debt()).toEqual([
    { schema, creationUnknown: false, poolClosed: false, schemaDropped: false },
  ]);
  finish();
  expect(await task).toBe(failure);
  expect(registry.debt()).toEqual([]);
});
it("reports failed original end and does not drop its schema while closure remains unknown", async () => {
  const pool = {
      end: jest.fn(async () => {
        throw Error("END_UNKNOWN");
      }),
    },
    admin = { query: jest.fn(async (_sql: string) => {}) },
    registry = new OwnedSchemaFixtures(admin);
  await expect(
    registry.setup(
      schema,
      () => pool,
      async () => {
        throw Error("INSTALL");
      },
    ),
  ).rejects.toBeInstanceOf(AggregateError);
  expect(admin.query).toHaveBeenCalledTimes(1);
  expect(registry.debt()).toEqual([
    { schema, creationUnknown: false, poolClosed: false, schemaDropped: false },
  ]);
});
it("never drops an unknown CREATE acknowledgment or unowned namespace", async () => {
  const admin = {
      query: jest.fn(async () => {
        throw Error("CREATE_UNKNOWN");
      }),
    },
    registry = new OwnedSchemaFixtures(admin),
    open = jest.fn(() => ({ end: async () => {} }));
  await expect(registry.setup(schema, open, async () => {})).rejects.toThrow(
    "CREATE_UNKNOWN",
  );
  expect(open).not.toHaveBeenCalled();
  expect(registry.debt()).toEqual([
    { schema, creationUnknown: true, poolClosed: false, schemaDropped: false },
  ]);
  await expect(registry.setup("public", open, async () => {})).rejects.toThrow(
    "UNOWNED_SCHEMA",
  );
  expect(admin.query).toHaveBeenCalledTimes(1);
});
it("rejects copied cleanup handles and never closes a different live fixture", async () => {
  const admin = { query: jest.fn(async (_sql: string) => {}) },
    registry = new OwnedSchemaFixtures(admin),
    a = { end: jest.fn(async () => {}) },
    b = { end: jest.fn(async () => {}) },
    other = "phase30_evolution_" + "b".repeat(32);
  const first = await registry.setup(
      schema,
      () => a,
      async () => {},
    ),
    second = await registry.setup(
      other,
      () => b,
      async () => {},
    );
  await expect(registry.cleanup({ ...first })).rejects.toThrow(
    "UNOWNED_SCHEMA",
  );
  expect(a.end).not.toHaveBeenCalled();
  expect(b.end).not.toHaveBeenCalled();
  await registry.cleanup(first);
  await registry.cleanup(first);
  expect(a.end).toHaveBeenCalledTimes(1);
  expect(b.end).not.toHaveBeenCalled();
  expect(admin.query.mock.calls.filter(([s]) => s.startsWith("DROP"))).toEqual([
    ['DROP SCHEMA "' + schema + '" CASCADE'],
  ]);
  await registry.cleanup(second);
  expect(b.end).toHaveBeenCalledTimes(1);
  expect(registry.debt()).toEqual([]);
});
