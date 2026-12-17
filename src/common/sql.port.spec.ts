import type { Pool, PoolClient } from "pg";
import type { SqlPool, SqlClient } from "./sql.port";
import type { DiagnosticPgSql } from "../attachments/test-admission/diagnostic-pg-owner";
import { transaction } from "../study-groups/study-group.store";
/** Never executed: compile-time contract and overload compatibility only. */
function contract(pool: Pool, owned: DiagnosticPgSql) {
  const ordinary: SqlPool = pool,
    observed: SqlPool = owned;
  const ordinaryClient: Promise<SqlClient> = ordinary.connect();
  void ordinaryClient;
  transaction<number>(pool, async (client) => {
    const raw: PoolClient = client;
    void raw;
    return 1;
  });
  transaction(pool, async (client) => {
    const raw: PoolClient = client;
    void raw;
    return 1;
  });
  transaction<number>(owned, async (client) => {
    await client.query("SELECT 1");
    return 1;
  });
  transaction(owned, async (client) => {
    await client.query("SELECT 1");
    return 1;
  });
  // @ts-expect-error Consumer port deliberately excludes whole-Pool resource API.
  observed.end();
  // @ts-expect-error Callback queries are not part of this promise-only port.
  observed.query("SELECT 1", () => {});
  // @ts-expect-error QueryConfig is not admitted by the consumer port.
  observed.query({ text: "SELECT 1" });
  // @ts-expect-error pg callback position cannot become a shared AbortSignal slot.
  observed.query("SELECT 1", [], new AbortController().signal);
  // @ts-expect-error Only the owner extension accepts optional connect signal.
  observed.connect(new AbortController().signal);
  // @ts-expect-error A consumer pool is not a complete pg Pool.
  const fake: Pool = observed;
  void fake;
}
it("keeps SQL ports compile-only and free of resource/admission authority", () => {
  expect(typeof contract).toBe("function");
});
