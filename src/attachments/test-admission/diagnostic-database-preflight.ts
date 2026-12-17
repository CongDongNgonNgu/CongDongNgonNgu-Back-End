import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { resolve, join } from "node:path";
import { types } from "node:util";
import type { SqlPool, SqlClient } from "../../common/sql.port";
export const DIAGNOSTIC_MIGRATION_FILES = Object.freeze([
  "0001_identity.sql",
  "0002_language_profile.sql",
  "0003_community.sql",
  "0004_corrections_qa.sql",
  "0005_phase06_contribution_candidates.sql",
  "0006_language_exchange_preferences.sql",
  "0007_language_exchange_connections.sql",
  "0008_language_exchange_safety.sql",
  "0009_open_language_library.sql",
  "0010_library_search.sql",
  "0011_library_contribution_events.sql",
  "0012_phase10_reputation_ledger.sql",
  "0013_phase11_membership_model.sql",
  "0014_phase11_checkout_payment.sql",
  "0015_phase11_webhook_fulfillment_lifecycle.sql",
  "0016_phase12_notifications_read_state.sql",
  "0017_phase12_notification_preferences.sql",
  "0018_phase13_speaking_rooms.sql",
  "0019_phase13_room_participants.sql",
  "0020_phase13_room_queue_moderation_chat.sql",
  "0021_phase14_challenges.sql",
  "0022_phase14_events.sql",
  "0023_phase14_event_participation.sql",
  "0024_phase15_role_policy.sql",
  "0025_phase15_moderation_reports.sql",
  "0026_phase15_admin_audit.sql",
  "0027_phase22_study_groups.sql",
  "0028_phase23_library_relations.sql",
  "0029_phase26_exchange_limits.sql",
  "0030_phase26_connection_outbox.sql",
  "0031_phase26_connected_notification.sql",
  "0032_phase26_direct_messaging.sql",
  "0033_phase26_message_intents_limits.sql",
  "0034_phase26_message_stream_leases.sql",
  "0035_phase26_message_context.sql",
  "0036_phase26_message_notifications.sql",
  "0037_phase27_community_search.sql",
  "0038_phase27_group_collaboration.sql",
  "0039_phase30_attachments.sql",
  "0040_phase30_group_attachment_fingerprints.sql",
  "0041_phase30_community_attachment_order.sql",
  "0042_phase30_message_attachment_fingerprints.sql",
] as const);
export const DIAGNOSTIC_DATABASE_IDENTITY_SQL =
  "SELECT current_database() AS database_name, current_schema() AS schema_name, current_setting('server_version_num')::int AS server_version, current_setting('transaction_read_only') AS transaction_read_only";
export const DIAGNOSTIC_MIGRATION_LEDGER_SQL =
  "SELECT filename, checksum FROM public.schema_migrations ORDER BY filename";
const directory = resolve(__dirname, "../../../database/migrations");
const nativeAborted = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)!.get!;
// A failed close remains retained; rejection is never permission to forget an original handle.
const retainedHandles = new Set<FileHandle>();
const fail = () => Error("DIAGNOSTIC_DATABASE_PREFLIGHT");
/** Same UTF8 text normalization as database/migrate.cjs, no SQL/admission authority. */
export function diagnosticMigrationChecksum(content: string): string {
  if (typeof content !== "string" || Buffer.byteLength(content) > 65536)
    throw fail();
  return createHash("sha256")
    .update(content.replace(/\r\n/g, "\n").replace(/\r/g, "\n"))
    .digest("hex");
}
async function sourceChecksums(
  live: () => void,
): Promise<ReadonlyMap<string, string>> {
  live();
  const names = (await readdir(directory))
    .filter((name) => name.endsWith(".sql") && !name.endsWith(".down.sql"))
    .sort();
  live();
  if (
    names.length !== DIAGNOSTIC_MIGRATION_FILES.length ||
    names.some((name, index) => name !== DIAGNOSTIC_MIGRATION_FILES[index])
  )
    throw fail();
  const checksums = new Map<string, string>();
  for (const name of DIAGNOSTIC_MIGRATION_FILES) {
    live();
    const handle = await open(
      join(directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    retainedHandles.add(handle);
    let failed = false,
      original: unknown;
    try {
      live();
      const before = await handle.stat({ bigint: true });
      live();
      if (!before.isFile() || before.size < 1n || before.size > 65536n)
        throw fail();
      const buffer = Buffer.alloc(Number(before.size) + 1);
      let at = 0;
      while (at < buffer.length) {
        live();
        const { bytesRead } = await handle.read(
          buffer,
          at,
          buffer.length - at,
          at,
        );
        live();
        if (
          !Number.isSafeInteger(bytesRead) ||
          bytesRead < 0 ||
          bytesRead > buffer.length - at
        )
          throw fail();
        if (!bytesRead) break;
        at += bytesRead;
      }
      const after = await handle.stat({ bigint: true });
      live();
      if (
        at !== Number(before.size) ||
        !after.isFile() ||
        ["dev", "ino", "size", "nlink", "mtimeNs", "ctimeNs"].some(
          (key) => (before as any)[key] !== (after as any)[key],
        )
      )
        throw fail();
      checksums.set(
        name,
        diagnosticMigrationChecksum(buffer.subarray(0, at).toString("utf8")),
      );
    } catch (error) {
      failed = true;
      original = error;
    }
    try {
      await handle.close();
      retainedHandles.delete(handle);
    } catch (error) {
      if (failed)
        throw new AggregateError(
          [original, error],
          "DIAGNOSTIC_MIGRATION_READ_AND_CLOSE_FAILED",
        );
      throw error;
    }
    if (failed) throw original;
    live();
  }
  return checksums;
}
/** Internal fixed recipe only. Returns the ORIGINAL complete task, never a foreground race or approval receipt. */
export async function preflightDiagnosticDatabase(
  sql: SqlPool,
  signal: AbortSignal,
  deadline: number,
): Promise<void> {
  if (
    !signal ||
    types.isProxy(signal) ||
    !(signal instanceof AbortSignal) ||
    typeof deadline !== "number" ||
    !Number.isFinite(deadline)
  )
    throw fail();
  const live = () => {
    if (nativeAborted.call(signal) || performance.now() >= deadline)
      throw fail();
  };
  live();
  // Local file IO completes before entering the DB transaction: no SQL locks held across filesystem reads.
  const expected = await sourceChecksums(live);
  live();
  let client: SqlClient | undefined,
    transactionOpen = false,
    failed = false,
    original: unknown,
    releaseError: Error | undefined;
  try {
    live();
    client = await sql.connect();
    live();
    await client.query("BEGIN READ ONLY");
    transactionOpen = true;
    live();
    await client.query("SET LOCAL statement_timeout = '3000ms'");
    live();
    await client.query("SET LOCAL lock_timeout = '1000ms'");
    live();
    const identity = await client.query(DIAGNOSTIC_DATABASE_IDENTITY_SQL);
    live();
    if (identity.rowCount !== 1 || identity.rows.length !== 1) throw fail();
    const row = identity.rows[0];
    if (
      row.database_name !== "neondb" ||
      row.schema_name !== "public" ||
      !Number.isInteger(row.server_version) ||
      row.server_version < 180000 ||
      row.server_version >= 190000 ||
      row.transaction_read_only !== "on"
    )
      throw fail();
    const ledger = await client.query(DIAGNOSTIC_MIGRATION_LEDGER_SQL);
    live();
    if (ledger.rowCount !== DIAGNOSTIC_MIGRATION_FILES.length || ledger.rows.length !== DIAGNOSTIC_MIGRATION_FILES.length) throw fail();
    const seen = new Set<string>();
    for (const entry of ledger.rows) {
      if (
        typeof entry.filename !== "string" ||
        typeof entry.checksum !== "string" ||
        seen.has(entry.filename) ||
        expected.get(entry.filename) !== entry.checksum
      )
        throw fail();
      seen.add(entry.filename);
    }
    if (seen.size !== expected.size) throw fail();
    live();
    await client.query("COMMIT");
    transactionOpen = false;
    live();
  } catch (error) {
    failed = true;
    original = error;
    if (client && transactionOpen) {
      try {
        await client.query("ROLLBACK");
        transactionOpen = false;
      } catch (cleanup) {
        original = new AggregateError(
          [original, cleanup],
          "DIAGNOSTIC_PREFLIGHT_AND_ROLLBACK_FAILED",
        );
        releaseError = cleanup instanceof Error ? cleanup : fail();
      }
    }
  } finally {
    if (client) {
      try {
        client.release(releaseError);
      } catch (cleanup) {
        if (failed)
          original = new AggregateError(
            [original, cleanup],
            "DIAGNOSTIC_PREFLIGHT_AND_RELEASE_FAILED",
          );
        else {
          failed = true;
          original = cleanup;
        }
      }
    }
  }
  if (failed) throw original;
}
