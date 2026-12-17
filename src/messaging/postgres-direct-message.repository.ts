import { bindNewParent, AttachmentBindingError } from '../attachments/binding/attachment-binding';
import { lockDirectMessageAttachments } from '../attachments/binding/direct-message-attachment-lock';
import { AttachmentAuthorizationError, authorizeBoundParent, opaqueAttachmentAuthorizationError } from '../attachments/authorization/attachment-authorization';
import { AttachmentPolicyError, type AttachmentFormat, type parseAttachmentCapabilities } from '../attachments/attachment-policy';
import { AttachmentInitiationUnavailable } from '../attachments/initiation/attachment-initiation-repository';
import { selectAttachmentMetadata } from '../attachments/access/attachment-access';
import { attachmentHttpError } from '../attachments/http/attachment-errors';
import type { Pool, PoolClient } from 'pg';
import { MessageFailure } from './message-failure';
import { parseSequence } from './message-validation';
import { normalizeMessagePayload, type MessagePayloadInput, type MessageContextReference } from './message-context';
import type { MessageContextResolver, MessageContextCard } from './message-context-resolver';
import { PostgresDirectConversationRepository } from './postgres-direct-conversation.repository';
import type { DirectMessage, DirectMessageAttachment, MessageHistoryInput, MessageHistoryPage } from './direct-conversation.types';
import { MessageCursorCodec } from './message-cursor';
import { consumeMessageBudget } from './message-rate-limit';

interface MessageRow {
  original_attachment_ids?: string[];
  id: string; conversation_id: string; sender_user_id: string; sequence: string;
  text: string; client_message_id: string; created_at: Date;
  context_type: string | null; context_id: string | null;
}

export class PostgresDirectMessageRepository {
  private readonly attachmentFormats: readonly AttachmentFormat[];
  constructor(private readonly pool: Pool, private readonly conversations: PostgresDirectConversationRepository,
    private readonly cursors?: MessageCursorCodec,
    private readonly contexts?: Pick<MessageContextResolver, 'resolve' | 'resolvePage'>,
    capability?: ReturnType<typeof parseAttachmentCapabilities>) {
    this.attachmentFormats = capability?.enabled === true ? (['IMAGE','VIDEO','TEXT'] as const).filter(format => capability[format.toLowerCase() as 'image'|'video'|'text'] === true) : [];
  }

  async history(actor: string, conversationId: string, input: MessageHistoryInput): Promise<MessageHistoryPage> {
    const cursors = this.cursors;
    if (!cursors) throw new Error('Messaging cursor configuration is required');
    const limit = input.limit ?? 30;
    const renderedIds = input.renderedIds === undefined ? [] : input.renderedIds;
    if (!Array.isArray(renderedIds) || renderedIds.length > 20 || renderedIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) || new Set(renderedIds.map(id => id.toLowerCase())).size !== renderedIds.length) {
      throw new MessageFailure('MESSAGE_INVALID_PAGINATION', 400, 'Message pagination is invalid');
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (input.before !== undefined && input.after !== undefined)) {
      throw new MessageFailure('MESSAGE_INVALID_PAGINATION', 400, 'Message pagination is invalid');
    }
    const ascending = input.after !== undefined;
    const supplied = input.after ?? input.before;
    const boundary = supplied === undefined ? null : cursors.readHistory(supplied, actor, conversationId);
    return this.conversations.withConversation(actor, conversationId, async (client, row) => {
      const result = await client.query<MessageRow>(`SELECT * FROM direct_messages
        WHERE conversation_id=$1 AND ($2::bigint IS NULL OR
          ($3::boolean AND sequence>$2::bigint) OR (NOT $3::boolean AND sequence<$2::bigint))
        ORDER BY sequence ${ascending ? 'ASC' : 'DESC'} LIMIT $4`, [conversationId, boundary, ascending, limit + 1]);
      const selected = result.rows.slice(0, limit);
      if (!ascending) selected.reverse();
      const references = selected.map(reference);
      if (references.some(Boolean) && !this.contexts) throw new Error('Messaging context resolver is required');
      const cards = this.contexts ? await this.contexts.resolvePage(actor, references) : references.map(() => null);
      const items = await Promise.all(selected.map((message, index) => this.projectMessage(client, actor, message, cards[index])));
      const rendered = renderedIds.length ? (await client.query<MessageRow>(
        'SELECT * FROM direct_messages WHERE conversation_id=$1 AND id=ANY($2::uuid[]) ORDER BY sequence',
        [conversationId, renderedIds],
      )).rows : [];
      if (rendered.length !== renderedIds.length) throw new MessageFailure('MESSAGE_UNAVAILABLE', 404, 'Message is not available');
      const renderedReferences = rendered.map(reference);
      if (renderedReferences.some(Boolean) && !this.contexts) throw new Error('Messaging context resolver is required');
      const renderedCards = this.contexts ? await this.contexts.resolvePage(actor, renderedReferences) : renderedReferences.map(() => null);
      const renderedItems = await Promise.all(rendered.map((message,index) => this.projectMessage(client,actor,message,renderedCards[index])));
      const first = items[0]?.sequence ?? boundary ?? row.next_sequence;
      const last = items[items.length - 1]?.sequence ?? (ascending ? boundary ?? '0'
        : (parseSequence(row.next_sequence) - 1n).toString());
      const beforeCursor = cursors.history(actor, conversationId, first);
      const afterCursor = cursors.history(actor, conversationId, last);
      return { items, renderedItems, beforeCursor, afterCursor,
        nextCursor: result.rows.length > limit ? (ascending ? afterCursor : beforeCursor) : null };
    });
  }

  async context(actor: string, conversationId: string, messageId: string): Promise<{
    messageId: string; context: MessageContextCard | null;
  }> {
    return this.conversations.withConversation(actor, conversationId, async client => {
      const message = (await client.query<MessageRow>(`SELECT * FROM direct_messages
        WHERE conversation_id=$1 AND id=$2`, [conversationId, messageId])).rows[0];
      if (!message) throw new MessageFailure('MESSAGE_UNAVAILABLE', 404, 'Message is not available');
      return { messageId: message.id, context: await this.resolveContext(actor, reference(message)) };
    });
  }

  async markRead(actor: string, conversationId: string, input: string): Promise<void> {
    const sequence = parseSequence(input);
    await this.conversations.withConversation(actor, conversationId, async (client, row) => {
      if (sequence >= parseSequence(row.next_sequence) || (sequence > 0n &&
        !(await client.query('SELECT id FROM direct_messages WHERE conversation_id=$1 AND sequence=$2::bigint',
          [conversationId, sequence.toString()])).rowCount)) {
        throw new MessageFailure('MESSAGE_INVALID_READ', 400, 'Read position is invalid');
      }
      const lastRead = actor === row.participant_a_id ? row.last_read_a : row.last_read_b;
      if (sequence <= parseSequence(lastRead)) return;
      if (parseSequence(row.change_version) === 9223372036854775807n) {
        throw new MessageFailure('MESSAGE_CAPACITY_REACHED', 409, 'Conversation capacity reached');
      }
      await client.query(`UPDATE direct_conversations SET
        last_read_a=CASE WHEN participant_a_id=$2 THEN $3::bigint ELSE last_read_a END,
        last_read_b=CASE WHEN participant_b_id=$2 THEN $3::bigint ELSE last_read_b END,
        change_version=change_version+1 WHERE id=$1`, [conversationId, actor, sequence.toString()]);
      // A partial read changes the first-unread episode even without another
      // send. Persist that work with the authoritative monotonic read change.
      await queueUnreadNotification(client, conversationId, actor);
    });
  }

  async send(actor: string, conversationId: string,
    input: MessagePayloadInput & { clientMessageId: string }): Promise<DirectMessage> {
    const { text, context, attachmentIds } = normalizeMessagePayload(input);
    const ids = attachmentIds ?? [];
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.clientMessageId)) {
      throw new MessageFailure('MESSAGE_INVALID_CLIENT_ID', 400, 'Client message identifier is invalid');
    }
    // Disposable metadata cleanup takes no upstream locks and never retains a
    // counter lock while entering the protected account/pair transaction.
    await this.pool.query(`DELETE FROM direct_message_rate_limits WHERE ctid IN (
      SELECT ctid FROM direct_message_rate_limits WHERE reset_at<=clock_timestamp()
      ORDER BY reset_at LIMIT 100 FOR UPDATE SKIP LOCKED)`);
    try {
    const result = await this.conversations.withConversation(actor, conversationId, async (client, row) => {
      const existing = (await client.query<MessageRow>(`SELECT * FROM direct_messages
        WHERE conversation_id=$1 AND sender_user_id=$2 AND client_message_id=$3`,
      [conversationId, actor, input.clientMessageId])).rows[0];
      if (existing) {
        if (existing.text !== text || (existing.context_type ?? null) !== (context?.type ?? null)
          || (existing.context_id ?? null) !== (context?.id ?? null) || JSON.stringify(existing.original_attachment_ids ?? []) !== JSON.stringify(ids))
          throw new MessageFailure('MESSAGE_IDEMPOTENCY_CONFLICT', 409, 'Message retry conflicts');
        // This acknowledges an already committed share. Current pair is checked
        // above; revoked targets return no reference/path/preview and no mutation.
        return { message: await this.projectMessage(client,actor,existing,await this.resolveContext(actor, context)), retryAfter: 0 };
      }
      const card = await this.resolveContext(actor, context);
      if (context && card?.availability !== 'AVAILABLE')
        throw new MessageFailure('MESSAGE_CONTEXT_UNAVAILABLE', 404, 'Content is not available');
      if (ids.length) {
        if (!this.attachmentFormats.length) throw new AttachmentInitiationUnavailable();
        await lockDirectMessageAttachments(client,actor,conversationId,ids,this.attachmentFormats);
      }
      const minute = await consumeMessageBudget(client, actor, 'SEND_MINUTE', 60, 60);
      const hour = await consumeMessageBudget(client, actor, 'SEND_HOUR', 1000, 3600);
      if (minute || hour) return { message: null, retryAfter: Math.max(minute, hour) };
      const sequence = parseSequence(row.next_sequence);
      const version = parseSequence(row.change_version);
      if (sequence === 9223372036854775807n || version === 9223372036854775807n) {
        throw new MessageFailure('MESSAGE_CAPACITY_REACHED', 409, 'Conversation capacity reached');
      }
      const insert = async () => {
        const columns=ids.length?',original_attachment_ids':'', parameter=ids.length?',$10::uuid[]':'';
        const values: unknown[]=[conversationId,row.participant_a_id,row.participant_b_id,actor,sequence.toString(),text,input.clientMessageId,context?.type??null,context?.id??null];
        if(ids.length)values.push(ids);
        return (await client.query<MessageRow>(`INSERT INTO direct_messages(conversation_id,
          participant_a_id,participant_b_id,sender_user_id,sequence,text,client_message_id,context_type,context_id${columns})
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9${parameter}) RETURNING *`,values)).rows[0];
      };
      const inserted = ids.length ? (await bindNewParent(client,actor,ids,async () => {
        const result=await insert();return {parent:{kind:'DIRECT_MESSAGE' as const,conversationId,messageId:result.id},result};
      })).result : await insert();
      await client.query(`UPDATE direct_conversations SET next_sequence=next_sequence+1,
        change_version=change_version+1,updated_at=clock_timestamp() WHERE id=$1`, [conversationId]);
      const recipient = actor === row.participant_a_id ? row.participant_b_id : row.participant_a_id;
      await queueUnreadNotification(client, conversationId, recipient);
      return { message: await this.projectMessage(client,actor,inserted,card), retryAfter: 0 };
    });
    // withConversation commits both counters on denial. No message/sequence/intent
    // was changed, and no independent limiter transaction can self-deadlock.
    if (!result.message) throw new MessageFailure('MESSAGE_RATE_LIMITED', 429, 'Too many messages', result.retryAfter);
    return result.message;
    } catch(error) {
      if(error instanceof AttachmentBindingError || error instanceof AttachmentAuthorizationError || error instanceof AttachmentPolicyError || error instanceof AttachmentInitiationUnavailable) throw attachmentHttpError(error);
      throw error;
    }
  }

  private async projectMessage(client: PoolClient, actor: string, row: MessageRow, context: MessageContextCard | null): Promise<DirectMessage> {
    const message=project(row,context);
    if(!this.attachmentFormats.length)return message;
    return {...message,...await this.attachmentReferences(client,actor,row.conversation_id,row.id,row.original_attachment_ids??[])};
  }
  // Bounded parent references only; full file/status routes keep their own quotas.
  private async attachmentReferences(client: PoolClient, actor: string, conversationId: string, messageId: string, originalIds: readonly string[]): Promise<{attachments:DirectMessageAttachment[];hasRemovedAttachments?:boolean}> {
    try {
      await authorizeBoundParent(client,actor,{kind:'DIRECT_MESSAGE',conversationId,messageId});
      const rows=(await client.query<{attachment_id:string;position:number}>("SELECT b.attachment_id,b.position FROM attachment_bindings b JOIN attachments a ON a.id=b.attachment_id WHERE b.scope_id=$1 AND b.direct_message_id=$2 AND b.removed_at IS NULL AND a.state='READY' AND a.first_bound_at IS NOT NULL ORDER BY b.attachment_id LIMIT 5 FOR SHARE OF b",[conversationId,messageId])).rows;
      if(rows.length>4)throw opaqueAttachmentAuthorizationError();
      const refs:{position:number;value:DirectMessageAttachment}[]=[];
      for(const row of rows){const metadata=await selectAttachmentMetadata(client,actor,row.attachment_id);if(this.attachmentFormats.includes(metadata.format))refs.push({position:row.position,value:{id:metadata.id,format:metadata.format,caption:metadata.caption,alt:metadata.alt}});}
      return {attachments:refs.sort((a,b)=>a.position-b.position).map(row=>row.value),...(originalIds.length>rows.length?{hasRemovedAttachments:true}: {})};
    }catch(error){if(error instanceof AttachmentAuthorizationError)return {attachments:[]};throw error;}
  }

  private async resolveContext(actor: string, context: MessageContextReference | null): Promise<MessageContextCard | null> {
    if (!context) return null;
    if (!this.contexts) throw new Error('Messaging context resolver is required');
    return this.contexts.resolve(actor, context);
  }
}

async function queueUnreadNotification(client: PoolClient, conversationId: string, recipient: string) {
  await client.query(`INSERT INTO direct_message_notification_intents(conversation_id,recipient_user_id,generation)
    VALUES($1,$2,1) ON CONFLICT(conversation_id,recipient_user_id) DO UPDATE SET
    generation=direct_message_notification_intents.generation+1,updated_at=clock_timestamp(),
    attempts=0,available_at=clock_timestamp()`, [conversationId, recipient]);
}

function reference(row: MessageRow): MessageContextReference | null {
  return row.context_type == null && row.context_id == null ? null
    : { type: row.context_type ?? '', id: row.context_id ?? '' } as MessageContextReference;
}

function project(row: MessageRow, context: MessageContextCard | null = null): DirectMessage {
  return { id: row.id, conversationId: row.conversation_id, senderUserId: row.sender_user_id,
    sequence: parseSequence(row.sequence).toString(), text: row.text, clientMessageId: row.client_message_id,
    createdAt: row.created_at.toISOString(), context };
}
