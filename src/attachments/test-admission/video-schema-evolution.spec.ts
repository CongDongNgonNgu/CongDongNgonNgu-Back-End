import * as boundary from "./video-schema-evolution";
const api = boundary as any;
describe("explicit owned TEST schema evolution", () => {
  it.each([
    null,
    undefined,
    {},
    {
      schema: "public",
      database: "neondb",
      optIn: "OWNED_TEST_VIDEO_EVOLUTION",
    },
    {
      schema: "phase30_test_execution",
      database: "production",
      optIn: "OWNED_TEST_VIDEO_EVOLUTION",
    },
    { schema: "phase30_test_execution", database: "neondb", optIn: false },
  ])(
    "rejects invalid explicit boundary before connection %p",
    async (options) => {
      const connect = jest.fn();
      await expect(
        api.evolveOwnedTestVideoSchema({ connect }, options),
      ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
      expect(connect).not.toHaveBeenCalled();
    },
  );
  it("rejects getter options without executing them", async () => {
    let n = 0;
    const connect = jest.fn(),
      options = {
        schema: "phase30_test_execution",
        database: "neondb",
        get optIn() {
          n++;
          return "OWNED_TEST_VIDEO_EVOLUTION";
        },
      };
    await expect(
      api.evolveOwnedTestVideoSchema({ connect }, options),
    ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
    expect(n).toBe(0);
    expect(connect).not.toHaveBeenCalled();
  });
  it("reconstructs only the pinned reviewed legacy DDL", () => {
    const text = api.legacyImageLedgerDdl();
    expect(text).toContain("finalization_format IN ('IMAGE')");
    expect(text).not.toContain("format='VIDEO'");
    expect(api.legacyImageLedgerDdl()).toBe(text);
  });
});
it.each([
  "postgres://localhost/production",
  "postgres://foreign/neondb",
  "postgres://localhost:5433/congdongngonngu_phase22_ci",
  "postgres://localhost/congdongngonngu_phase22_ci?options=-c%20search_path=public",
])(
  "rejects unapproved TEST transport before connection %s",
  async (connectionString) => {
    const connect = jest.fn();
    await expect(
      api.evolveOwnedTestVideoSchema(
        { options: { connectionString }, connect },
        {
          schema: "phase30_test_execution",
          database: connectionString.includes("neondb")
            ? "neondb"
            : "congdongngonngu_phase22_ci",
          optIn: "OWNED_TEST_VIDEO_EVOLUTION",
        },
      ),
    ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
    expect(connect).not.toHaveBeenCalled();
  },
);
it("checks the existing pure TEST guard before using the trusted pool", async () => {
  const connect = jest.fn(async () => {
    throw Error("POOL_SENTINEL");
  });
  await expect(
    api.evolveOwnedTestVideoSchema(
      {
        options: {
          connectionString: "postgres://localhost/congdongngonngu_phase22_ci",
        },
        connect,
      },
      {
        schema: "phase30_test_execution",
        database: "congdongngonngu_phase22_ci",
        optIn: "OWNED_TEST_VIDEO_EVOLUTION",
      },
    ),
  ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
  expect(connect).toHaveBeenCalledTimes(1);
});
it.each([
  { db: "production", version: 180000, owner: "operator", role: "operator" },
  {
    db: "congdongngonngu_phase22_ci",
    version: 170000,
    owner: "operator",
    role: "operator",
  },
  {
    db: "congdongngonngu_phase22_ci",
    version: 180000,
    owner: "foreign",
    role: "operator",
  },
])(
  "rolls back failed live database/version/owner preflight before target locks %p",
  async (pre) => {
    const release = jest.fn(),
      query = jest.fn(async (sql: string) => ({
        rows: sql.startsWith("SELECT current_database()") ? [pre] : [],
      }));
    const connect = jest.fn(async () => ({ query, release }));
    await expect(
      api.evolveOwnedTestVideoSchema(
        {
          options: {
            connectionString: "postgres://localhost/congdongngonngu_phase22_ci",
          },
          connect,
        },
        {
          schema: "phase30_test_execution",
          database: "congdongngonngu_phase22_ci",
          optIn: "OWNED_TEST_VIDEO_EVOLUTION",
        },
      ),
    ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
    expect(
      query.mock.calls.some(
        ([s]) => s.startsWith("LOCK TABLE") || s.startsWith("CREATE SCHEMA"),
      ),
    ).toBe(false);
    expect(query).toHaveBeenCalledWith("ROLLBACK");
    expect(release).toHaveBeenCalledWith(false);
  },
);
it("discards the exact original client when rollback fails", async () => {
  const release = jest.fn(),
    query = jest.fn(async (sql: string) => {
      if (sql === "ROLLBACK") throw Error("CONNECTION_LOST");
      return {
        rows: sql.startsWith("SELECT current_database()")
          ? [{ db: "foreign" }]
          : [],
      };
    });
  await expect(
    api.evolveOwnedTestVideoSchema(
      {
        options: {
          connectionString: "postgres://localhost/congdongngonngu_phase22_ci",
        },
        connect: async () => ({ query, release }),
      },
      {
        schema: "phase30_test_execution",
        database: "congdongngonngu_phase22_ci",
        optIn: "OWNED_TEST_VIDEO_EVOLUTION",
      },
    ),
  ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
  expect(release).toHaveBeenCalledWith(true);
});
