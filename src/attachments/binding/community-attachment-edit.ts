import type { SqlClient } from '../../common/sql.port';
import { authorizeBoundParent, opaqueAttachmentAuthorizationError } from '../authorization/attachment-authorization';
import { assertParentBudget, type AttachmentFormat } from '../attachment-policy';
import { AttachmentLifecycleLedger } from '../lifecycle/attachment-lifecycle-ledger';
import { AttachmentBindingError } from './attachment-binding';

interface FileRow {
  id: string; uploader_id: string; scope: string; scope_id: string;
  community_post_type: string | null; community_visibility: string | null;
  state: string; first_bound_at: Date | null; valid: boolean;
  format: AttachmentFormat; expected_bytes: string;
}
const deny = (): never => { throw opaqueAttachmentAuthorizationError(); };
const uuid = (id: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);

/** Internal existing-Community edit only. Caller owns READ COMMITTED, and must
 * roll back the parent edit, bindings and cleanup debt together on any failure.
 * Group/DM immutable send bindings never enter this operation. */
export async function editCommunityAttachments<T>(
  client: SqlClient, actor: string, postId: string,
  requestedIds: readonly string[] | undefined, permittedFormats: readonly AttachmentFormat[],
  updateParent: (client: SqlClient) => Promise<T>,
): Promise<T> {
  if (!uuid(actor) || !uuid(postId)) return deny();
  if (requestedIds !== undefined && (!Array.isArray(requestedIds) || requestedIds.length > 4 || new Set(requestedIds).size !== requestedIds.length || requestedIds.some(id => typeof id !== 'string' || !uuid(id)))) throw new AttachmentBindingError();
  const parent = {kind: 'COMMUNITY' as const, postId};
  const authorized = await authorizeBoundParent(client, actor, parent);
  if (authorized.authorId !== actor) return deny();
  const current = (await client.query<{attachment_id: string; position: number}>(
    'SELECT attachment_id,position FROM attachment_bindings WHERE community_post_id=$1 AND removed_at IS NULL ORDER BY position LIMIT 5', [postId],
  )).rows;
  if (current.length > 4) return deny();
  const ids = requestedIds === undefined ? current.map(row => row.attachment_id) : [...requestedIds];
  const existing = new Set(current.map(row => row.attachment_id));
  const allIds = [...new Set([...existing, ...ids])].sort();
  const rows = allIds.length ? (await client.query<FileRow>(
    'SELECT *,expires_at>clock_timestamp() AS valid FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE', [allIds],
  )).rows : [];
  if (rows.length !== allIds.length) return deny();
  const files = new Map(rows.map(row => [row.id, row]));
  const result = await updateParent(client);
  const final = await authorizeBoundParent(client, actor, parent);
  if (final.authorId !== actor || final.intent.kind !== 'COMMUNITY') return deny();
  const additions = ids.filter(id => !existing.has(id));
  if (additions.length && (await client.query("SELECT id FROM users WHERE id=$1 AND status='ACTIVE' AND email_verified_at IS NOT NULL", [actor])).rowCount !== 1) return deny();
  for (const id of ids) {
    const row = files.get(id)!;
    if (row.uploader_id !== actor || row.scope !== 'COMMUNITY' || row.state !== 'READY' || !permittedFormats.includes(row.format)) return deny();
    if (existing.has(id)) { if (!row.first_bound_at) return deny(); }
    else if (!row.valid || row.first_bound_at || row.scope_id !== final.intent.languageId || row.community_post_type !== final.intent.postType || row.community_visibility !== final.intent.visibility) return deny();
  }
  if (additions.length && (await client.query('SELECT 1 FROM attachment_bindings WHERE attachment_id=ANY($1::uuid[])', [additions])).rowCount) throw new AttachmentBindingError();
  if (!current.length && !ids.length) return result;
  assertParentBudget('COMMUNITY', final.intent.postType, ids.map(id => ({format: files.get(id)!.format, sourceBytes: Number(files.get(id)!.expected_bytes)})));
  // End-of-transaction uniqueness permits a full four-file permutation. The
  // original immediate guard remains the default outside this trusted edit.
  await client.query('SET CONSTRAINTS phase30_community_live_attachment_position DEFERRED');
  const lifecycle = new AttachmentLifecycleLedger();
  for (const id of [...existing].filter(id => !ids.includes(id)).sort()) await lifecycle.deleteOwned(client, actor, id);
  for (let position = 0; position < ids.length; position++) {
    const id = ids[position];
    if (existing.has(id)) await client.query('UPDATE attachment_bindings SET position=$2 WHERE attachment_id=$1 AND community_post_id=$3 AND removed_at IS NULL', [id, position, postId]);
    else await client.query("INSERT INTO attachment_bindings(attachment_id,uploader_id,scope,scope_id,community_post_id,position) VALUES($1,$2,'COMMUNITY',$3,$4,$5)", [id, actor, final.intent.languageId, postId, position]);
  }
  return result;
}
