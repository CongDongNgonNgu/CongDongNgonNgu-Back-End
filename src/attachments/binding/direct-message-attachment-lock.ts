import type { SqlClient } from '../../common/sql.port';
import { authorizeDraftScope, opaqueAttachmentAuthorizationError } from '../authorization/attachment-authorization';
import { assertParentBudget, type AttachmentFormat } from '../attachment-policy';

/** Internal send preparation only: acquire sorted draft locks after canonical
 * pair/conversation locks and BEFORE existing message rate counters. No mutation
 * or binding permission is granted here; bindNewParent still validates the new
 * server-inserted message in the same transaction after rate admission. */
export async function lockDirectMessageAttachments(
  client: SqlClient, actor: string, conversationId: string,
  ids: readonly string[], permittedFormats: readonly AttachmentFormat[],
): Promise<void> {
  const authorized = await authorizeDraftScope(client, actor, { kind: 'DIRECT_MESSAGE', conversationId });
  const rows = (await client.query<{
    id: string; uploader_id: string; scope: string; scope_id: string;
    scope_generation: string | null; state: string; first_bound_at: Date | null;
    valid: boolean; format: AttachmentFormat; expected_bytes: string;
  }>('SELECT *,expires_at>clock_timestamp() AS valid FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[...ids].sort()])).rows;
  if (rows.length !== ids.length || rows.some(row => row.uploader_id !== actor || row.scope !== 'DIRECT_MESSAGE' || row.scope_id !== conversationId || row.scope_generation !== authorized.generation || row.state !== 'READY' || row.first_bound_at || !row.valid || !permittedFormats.includes(row.format))) throw opaqueAttachmentAuthorizationError();
  if ((await client.query('SELECT 1 FROM attachment_bindings WHERE attachment_id=ANY($1::uuid[])', [ids])).rowCount) throw opaqueAttachmentAuthorizationError();
  assertParentBudget('DIRECT_MESSAGE', null, rows.map(row => ({format: row.format, sourceBytes: Number(row.expected_bytes)})));
}
