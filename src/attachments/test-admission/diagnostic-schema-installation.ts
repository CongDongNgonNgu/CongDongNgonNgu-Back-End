import type { SqlPool, SqlClient } from "../../common/sql.port";
import { preflightDiagnosticDatabase } from "./diagnostic-database-preflight";
import { RUN_LEDGER_DDL } from "./run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "./activation-control-schema";
import { STARTUP_EXPECTATION_DDL } from "./startup-expectation-schema";
const schema = "phase30_test_execution";
const aborted = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)!.get!;
export const DIAGNOSTIC_SCHEMA_NAMESPACE_SQL =
  "SELECT nspname FROM pg_catalog.pg_namespace WHERE nspname=$1";
/** Explicit tooling recipe only. Never call on runtime startup. Any existing
 * namespace requires separate compatible catalog review; no ALTER/DROP/reset. */
export async function prepareDiagnosticSchema(
  sql: SqlPool,
  signal: AbortSignal,
  deadline: number,
  apply = false,
): Promise<Readonly<{ state: "ABSENT_VERIFIED" | "INSTALLED" }>> {
  if (typeof apply !== "boolean") throw Error("DIAGNOSTIC_SCHEMA_MODE");
  await preflightDiagnosticDatabase(sql, signal, deadline);
  const live = () => {
    if (aborted.call(signal) || performance.now() >= deadline)
      throw Error("DIAGNOSTIC_SCHEMA_STOPPED");
  };
  live();
  let client: SqlClient | undefined,
    open = false,
    failed = false,
    error: unknown,
    releaseError: Error | undefined;
  try {
    client = await sql.connect();
    live();
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    open = true;
    live();
    await client.query("SET LOCAL statement_timeout='5000ms'");
    live();
    await client.query("SET LOCAL lock_timeout='1000ms'");
    live();
    const existing = await client.query(DIAGNOSTIC_SCHEMA_NAMESPACE_SQL, [
      schema,
    ]);
    live();
    if (existing.rowCount !== 0 || existing.rows.length !== 0)
      throw Error("DIAGNOSTIC_SCHEMA_REQUIRES_COMPATIBLE_REVIEW");
    if (apply) {
      // CREATE SCHEMA uniqueness serializes competing creators. A loser rolls back;
      // it never assumes another writer installed the same definition.
      await client.query("CREATE SCHEMA phase30_test_execution");
      live();
      await client.query(RUN_LEDGER_DDL);
      live();
      await client.query(ACTIVATION_CONTROL_DDL);
      live();
      await client.query(STARTUP_EXPECTATION_DDL);
      live();
    }
    await client.query("COMMIT");
    open = false;
    live();
  } catch (original) {
    failed = true;
    error = original;
    if (client && open)
      try {
        await client.query("ROLLBACK");
        open = false;
      } catch (cleanup) {
        error = new AggregateError(
          [error, cleanup],
          "DIAGNOSTIC_SCHEMA_ROLLBACK_DEBT",
        );
        releaseError =
          cleanup instanceof Error
            ? cleanup
            : Error("DIAGNOSTIC_SCHEMA_ROLLBACK_DEBT");
      }
  } finally {
    if (client)
      try {
        client.release(releaseError);
      } catch (cleanup) {
        if (failed)
          error = new AggregateError(
            [error, cleanup],
            "DIAGNOSTIC_SCHEMA_RELEASE_DEBT",
          );
        else {
          failed = true;
          error = cleanup;
        }
      }
  }
  if (failed) throw error;
  live();
  return Object.freeze({ state: apply ? "INSTALLED" : "ABSENT_VERIFIED" });
}
