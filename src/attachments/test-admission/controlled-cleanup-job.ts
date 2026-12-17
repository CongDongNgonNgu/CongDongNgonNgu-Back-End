import type { SqlClient } from "../../common/sql.port";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-error";
export type RetirementPurpose =
  | "UPLOAD_FAILURE"
  | "SOURCE_UNFINALIZED_RETIREMENT"
  | "FINALIZE_FAILURE"
  | "FINALIZE_SOURCE_ORPHAN";
/** Called only with an already verified original private process proof. No provider or quiescence authority. */
export async function ensureControlledCleanupJob(
  c: SqlClient,
  entry: Record<string, any>,
  facts: {
    operationKey: string;
    owner: string;
    proof: "UNSENT" | "SETTLED";
    purpose: RetirementPurpose;
    attachmentVersion: number;
    objectVersion: number;
    sha256: string;
    bytes: number;
    reason: "ORPHAN" | "REJECTED" | "LATE_WRITE";
  },
): Promise<void> {
  const fail = (): never => {
    throw new AttachmentInitiationUnavailable();
  };
  const jobs = (
    await c.query(
      "SELECT id,reason,completed_at FROM attachment_cleanup_jobs WHERE object_id=$1 ORDER BY created_at FOR UPDATE",
      [entry.object_id],
    )
  ).rows;
  if (jobs.length) {
    if (
      jobs.length !== 1 ||
      jobs[0].id !== entry.job_id ||
      jobs[0].reason !== facts.reason ||
      jobs[0].completed_at ||
      entry.state !== "BOUND" ||
      entry.slot_state !== "BURNED" ||
      entry.retirement_purpose !== facts.purpose ||
      entry.executing_operation_key !== facts.operationKey
    )
      return fail();
    return;
  }
  if (entry.state !== "AVAILABLE" || entry.slot_state !== "AVAILABLE")
    return fail();
  if (
    (
      await c.query(
        "UPDATE phase30_test_execution.internal_cleanup_entries SET state='BOUND',proof_kind=$3,lease_owner=$4,attachment_version=$5,object_version=$6,retirement_purpose=$7,executing_operation_key=$8,manifest_sha256=$9,manifest_byte_count=$10 WHERE run_id=$1 AND entry_key=$2 AND state='AVAILABLE'",
        [
          entry.run_id,
          entry.entry_key,
          facts.proof,
          facts.owner,
          facts.attachmentVersion,
          facts.objectVersion,
          facts.purpose,
          facts.operationKey,
          facts.sha256,
          facts.bytes,
        ],
      )
    ).rowCount !== 1
  )
    return fail();
  if (
    (
      await c.query(
        "UPDATE phase30_test_execution.slots SET state='BURNED' WHERE run_id=$1 AND slot_key=$2 AND state='AVAILABLE'",
        [entry.run_id, entry.job_slot_key],
      )
    ).rowCount !== 1
  )
    return fail();
  await c.query(
    "INSERT INTO attachment_cleanup_jobs(id,attachment_id,object_id,reason) VALUES($1,$2,$3,$4)",
    [entry.job_id, entry.attachment_id, entry.object_id, facts.reason],
  );
  Object.assign(entry, {
    state: "BOUND",
    slot_state: "BURNED",
    retirement_purpose: facts.purpose,
    executing_operation_key: facts.operationKey,
  });
}
