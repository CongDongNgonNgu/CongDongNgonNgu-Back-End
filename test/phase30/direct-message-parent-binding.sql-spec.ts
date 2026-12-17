import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { SqlHarness } from '../phase22/sql-harness';
import { transaction } from '../../src/study-groups/study-group.store';
import { AttachmentLifecycleLedger } from '../../src/attachments/lifecycle/attachment-lifecycle-ledger';
import { selectAttachmentMetadata } from '../../src/attachments/access/attachment-access';
import { PostgresDirectConversationRepository } from '../../src/messaging/postgres-direct-conversation.repository';
import { PostgresDirectMessageRepository } from '../../src/messaging/postgres-direct-message.repository';
import { MessageCursorCodec } from '../../src/messaging/message-cursor';
import { ConfigService } from '@nestjs/config';
import { CommunityService } from '../../src/community/community.service';
import { CommunityRateLimiter } from '../../src/community/community.rate-limiter';
import { PostgresCommunityRepository } from '../../src/community/postgres-community.repository';
import { PostgresIdentityRepository } from '../../src/identity/postgres-identity.repository';
import { PostgresProfileRepository } from '../../src/profile/postgres-profile.repository';
import { MessageContextResolver } from '../../src/communication/learning-context-resolver';
const enabled={enabled:true,image:false,video:false,text:true};

describe('Phase30 actual canonical DM attachment binding',()=>{
 const db=new SqlHarness();let actor:string,partner:string,outsider:string,conversationId:string,generation:string,conversations:PostgresDirectConversationRepository,messages:PostgresDirectMessageRepository;
 const cursors=new MessageCursorCodec('synthetic-dm-attachment-cursor-secret');
 beforeAll(async()=>{
  await db.open();await db.migration('0027_phase22_study_groups.down.sql');
  const files=(await readdir(path.resolve(__dirname,'../../database/migrations'))).filter(file=>/^\d{4}_[\w-]+\.sql$/.test(file)&&Number(file.slice(0,4))>=2&&Number(file.slice(0,4))<=42).sort();
  for(const file of files)await db.migration(file);
 },180000);
 afterAll(async()=>db.close());
 beforeEach(async()=>{
  await db.reset();[actor,partner,outsider]=[randomUUID(),randomUUID(),randomUUID()].sort();
  const language=(await db.pool.query("INSERT INTO languages(code,slug,native_name,english_name,vietnamese_name) VALUES('en','english','English','English','English') ON CONFLICT(code) DO UPDATE SET active=true RETURNING id")).rows[0].id;
  for(const id of [actor,partner,outsider]){
   await db.pool.query("INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic DM attachment actor','ACTIVE',clock_timestamp())",[id,id+'@message.invalid']);
   await db.pool.query("INSERT INTO language_exchange_preferences(user_id,exchange_opt_in,discoverable,contact_permission) VALUES($1,true,true,'RELATIONSHIP_GATED')",[id]);
   const relation=(await db.pool.query("INSERT INTO user_languages(user_id,language_id,is_known,is_learning,declared_proficiency) VALUES($1,$2,true,true,'B1') RETURNING id",[id,language])).rows[0].id;
   await db.pool.query("INSERT INTO language_exchange_languages(user_id,user_language_id,direction) VALUES($1,$2,'OFFER'),($1,$2,'WANT')",[id,relation]);
  }
  generation=(await db.pool.query("INSERT INTO language_exchange_connections(participant_a_id,participant_b_id,requester_id,status) VALUES($1,$2,$1,'CONNECTED') RETURNING id",[actor,partner])).rows[0].id;
  conversations=new PostgresDirectConversationRepository(db.pool,cursors);
  conversationId=(await conversations.open(actor,partner)).id;
  messages=new PostgresDirectMessageRepository(db.pool,conversations,cursors,undefined,enabled);
 });
 async function ready(owner=actor,scopeGeneration=generation){
  const id=randomUUID();
  // Synthetic READY metadata only, not provider/processor or deployed acceptance.
  await db.pool.query("INSERT INTO attachments(id,uploader_id,scope,scope_id,conversation_id,scope_generation,client_upload_id,init_fingerprint,format,declared_mime,expected_bytes,display_filename,reserved_bytes,state,expires_at) VALUES($1,$2,'DIRECT_MESSAGE',$3,$3,$4,$5,$6,'TEXT','text/plain',5,'synthetic.txt',65541,'READY',clock_timestamp()+interval '1 hour')",[id,owner,conversationId,scopeGeneration,randomUUID(),'a'.repeat(64)]);return id;
 }
 async function stamp(){return{conversation:(await db.pool.query('SELECT next_sequence,change_version FROM direct_conversations WHERE id=$1',[conversationId])).rows[0],intents:(await db.pool.query('SELECT recipient_user_id,generation FROM direct_message_notification_intents ORDER BY recipient_user_id')).rows};}
 it('resolves ordinary and retained Community cards inside DM account locks without re-entering attachment ACL locks',async()=>{
  const url=new URL(db.scopedUrl);url.searchParams.set('options',(url.searchParams.get('options')??'')+' -c lock_timeout=1000');
  const pool=new Pool({connectionString:url.toString(),max:4});
  try{
   const posts=new PostgresCommunityRepository(pool),community=new CommunityService(posts,new PostgresProfileRepository(pool),new PostgresIdentityRepository(pool),new CommunityRateLimiter(),undefined,new ConfigService({attachments:enabled,auth:{accessSecret:'synthetic-learning-context-secret-32'}}));
   const resolver=new MessageContextResolver({getPublicResource:async()=>null},community);
   const repository=new PostgresDirectMessageRepository(pool,new PostgresDirectConversationRepository(pool,cursors),cursors,resolver,enabled);
   const post=await posts.createPost({authorUserId:actor,targetLanguageCode:'en',postType:'DISCUSSION',content:'Public canonical context',visibility:'PUBLIC',cefrLevel:null,topic:null,createdAt:new Date()});
   const sent=await repository.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Message with current context',contextType:'COMMUNITY_POST',contextId:post.id});
   const initial=await repository.history(partner,conversationId,{});expect(initial.items[0].context).toMatchObject({availability:'AVAILABLE',id:post.id});
   const retained=await repository.history(partner,conversationId,{after:initial.afterCursor,renderedIds:[sent.id]});expect(retained.items).toEqual([]);expect(retained.renderedItems[0].context).toMatchObject({availability:'AVAILABLE',id:post.id});
   await posts.updatePost(post.id,{visibility:'PRIVATE',updatedAt:new Date(),editedAt:new Date()});
   const revoked=await repository.history(partner,conversationId,{after:initial.afterCursor,renderedIds:[sent.id]});expect(revoked.renderedItems[0].context).toEqual({availability:'UNAVAILABLE'});
  }finally{await pool.end();}
 });
 it('refreshes retained rendered messages after another tab removes an attachment without moving history cursors',async()=>{
  const ids=[await ready(),await ready()],sent=await messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Retained DM text',attachmentIds:ids});
  const unchanged=await messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Unchanged DM text'});
  const initial=await messages.history(partner,conversationId,{});
  await transaction(db.pool,client=>new AttachmentLifecycleLedger().deleteOwned(client,actor,ids[0]));
  const after=await stamp(),ordinary=await messages.history(partner,conversationId,{after:initial.afterCursor});
  const refreshed=await messages.history(partner,conversationId,{after:initial.afterCursor,renderedIds:[sent.id,unchanged.id]});
  expect(refreshed.items).toEqual([]);expect(refreshed.renderedItems).toHaveLength(2);
  expect(refreshed.renderedItems[0]).toMatchObject({id:sent.id,text:'Retained DM text',hasRemovedAttachments:true,attachments:[{id:ids[1]}]});
  expect(refreshed.renderedItems[1]).toEqual(unchanged);
  expect({...refreshed,renderedItems:[],beforeCursor:undefined,afterCursor:undefined}).toEqual({...ordinary,beforeCursor:undefined,afterCursor:undefined});
  for(const key of ['beforeCursor','afterCursor'] as const)expect(cursors.readHistory(refreshed[key],partner,conversationId)).toBe(cursors.readHistory(ordinary[key],partner,conversationId));
  expect(await stamp()).toEqual(after);
  await db.pool.query("INSERT INTO language_exchange_connections(participant_a_id,participant_b_id,requester_id,status) VALUES($1,$2,$1,'CONNECTED')",[actor,outsider]);
  const foreignConversation=(await conversations.open(actor,outsider)).id,foreignMessage=await messages.send(actor,foreignConversation,{clientMessageId:randomUUID(),text:'Other conversation'});
  for(const foreign of [randomUUID(),foreignMessage.id])await expect(messages.history(partner,conversationId,{renderedIds:[foreign]})).rejects.toMatchObject({code:'MESSAGE_UNAVAILABLE'});
  await expect(messages.history(partner,conversationId,{renderedIds:Array(21).fill(sent.id)})).rejects.toMatchObject({code:'MESSAGE_INVALID_PAGINATION'});
 });
 it('binds ordered same-scope files with the actual send and projects only current minimal references',async()=>{
  const ids=[await ready(),await ready()].sort().reverse(),payload={clientMessageId:randomUUID(),text:'Original DM text',attachmentIds:ids};
  const sent=await messages.send(actor,conversationId,payload),after=await stamp();
  expect(sent.attachments).toEqual(ids.map(id=>({id,format:'TEXT',caption:'',alt:''})));
  expect(Object.keys(sent.attachments![0]).sort()).toEqual(['alt','caption','format','id']);
  expect((await db.pool.query('SELECT original_attachment_ids FROM direct_messages WHERE id=$1',[sent.id])).rows[0].original_attachment_ids).toEqual(ids);
  expect((await messages.send(actor,conversationId,payload)).id).toBe(sent.id);expect(await stamp()).toEqual(after);
  expect((await messages.history(partner,conversationId,{})).items[0].attachments?.map(ref=>ref.id)).toEqual(ids);
  await expect(messages.history(outsider,conversationId,{})).rejects.toMatchObject({code:'CONVERSATION_UNAVAILABLE'});
 });
 it('retains original retry identity after real removal and never rebinds removed files',async()=>{
  const ids=[await ready(),await ready()],payload={clientMessageId:randomUUID(),text:'Original retry',attachmentIds:ids};
  const sent=await messages.send(actor,conversationId,payload);
  await transaction(db.pool,client=>new AttachmentLifecycleLedger().deleteOwned(client,actor,ids[0]));
  const after=await stamp(),counters=(await db.pool.query('SELECT bucket,hits FROM direct_message_rate_limits WHERE actor_id=$1 ORDER BY bucket',[actor])).rows;
  expect((await messages.send(actor,conversationId,payload)).attachments?.map(ref=>ref.id)).toEqual([ids[1]]);
  expect((await messages.history(partner,conversationId,{})).items[0]).toMatchObject({hasRemovedAttachments:true});
  for(const changed of [[],[...ids].reverse()])await expect(messages.send(actor,conversationId,{...payload,attachmentIds:changed})).rejects.toMatchObject({code:'MESSAGE_IDEMPOTENCY_CONFLICT'});
  expect(await stamp()).toEqual(after);expect((await db.pool.query('SELECT bucket,hits FROM direct_message_rate_limits WHERE actor_id=$1 ORDER BY bucket',[actor])).rows).toEqual(counters);
  expect((await db.pool.query('SELECT state FROM attachments WHERE id=$1',[ids[0]])).rows[0].state).toBe('DELETED');
  expect((await db.pool.query('SELECT original_attachment_ids FROM direct_messages WHERE id=$1',[sent.id])).rows[0].original_attachment_ids).toEqual(ids);
 });
 it('commits both denied counters without any message, binding, sequence or notification mutation',async()=>{
  await messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Warm up'});
  await db.pool.query("UPDATE direct_message_rate_limits SET hits=CASE bucket WHEN 'SEND_MINUTE' THEN 60 ELSE 1000 END WHERE actor_id=$1",[actor]);
  const id=await ready(),before=await stamp();
  await expect(messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Rate denied',attachmentIds:[id]})).rejects.toMatchObject({code:'MESSAGE_RATE_LIMITED'});
  expect((await db.pool.query('SELECT hits FROM direct_message_rate_limits WHERE actor_id=$1 ORDER BY bucket',[actor])).rows).toEqual([{hits:1001},{hits:61}]);
  expect(await stamp()).toEqual(before);expect((await db.pool.query('SELECT id FROM direct_messages')).rowCount).toBe(1);
  expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings')).rowCount).toBe(0);
  expect((await db.pool.query('SELECT first_bound_at FROM attachments WHERE id=$1',[id])).rows[0].first_bound_at).toBeNull();
 });
 it('fails closed on disabled formats, wrong uploader or stale generation before any send mutation',async()=>{
  const ids=[await ready(),await ready(partner),await ready(actor,randomUUID())],before=await stamp();
  const disabled=new PostgresDirectMessageRepository(db.pool,conversations,cursors);
  await expect(disabled.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Disabled',attachmentIds:[ids[0]]})).rejects.toMatchObject({response:{code:'ATTACHMENTS_UNAVAILABLE'}});
  for(const id of ids.slice(1))await expect(messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Invalid owner or generation',attachmentIds:[id]})).rejects.toMatchObject({response:{code:'ATTACHMENT_UNAVAILABLE'}});
  const images=new PostgresDirectMessageRepository(db.pool,conversations,cursors,undefined,{enabled:true,image:true,video:false,text:false});
  await expect(images.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Denied format',attachmentIds:[ids[0]]})).rejects.toMatchObject({response:{code:'ATTACHMENT_UNAVAILABLE'}});
  expect(await stamp()).toEqual(before);expect((await db.pool.query('SELECT id FROM direct_messages')).rowCount).toBe(0);expect((await db.pool.query('SELECT actor_id FROM direct_message_rate_limits')).rowCount).toBe(0);
 });
 it('current blocking denies message projection and exact attachment metadata to either participant',async()=>{
  const id=await ready(),sent=await messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Private content',attachmentIds:[id]});
  await db.pool.query('INSERT INTO language_exchange_blocks(blocker_user_id,blocked_user_id) VALUES($1,$2)',[partner,actor]);
  for(const viewer of [actor,partner]){
   await expect(messages.history(viewer,conversationId,{})).rejects.toMatchObject({code:'CONVERSATION_UNAVAILABLE'});
   await expect(messages.history(viewer,conversationId,{renderedIds:[sent.id]})).rejects.toMatchObject({code:'CONVERSATION_UNAVAILABLE'});
   await expect(transaction(db.pool,client=>selectAttachmentMetadata(client,viewer,id))).rejects.toThrow();
  }
 });
 it('keeps legacy sends and original-ID immutability without allowing attachment-only messages',async()=>{
  const legacy=new PostgresDirectMessageRepository(db.pool,conversations,cursors),payload={clientMessageId:randomUUID(),text:'Legacy send'};
  const sent=await legacy.send(actor,conversationId,payload);expect(sent).not.toHaveProperty('attachments');expect(await legacy.send(actor,conversationId,payload)).toEqual(sent);
  expect((await db.pool.query('SELECT original_attachment_ids FROM direct_messages WHERE id=$1',[sent.id])).rows[0].original_attachment_ids).toEqual([]);
  await expect(db.pool.query('UPDATE direct_messages SET original_attachment_ids=$2 WHERE id=$1',[sent.id,[randomUUID()]])).rejects.toBeDefined();
  await expect(messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'',attachmentIds:[await ready()]})).rejects.toMatchObject({code:'MESSAGE_INVALID_TEXT'});
  const duplicate=randomUUID();
  for(const invalid of [null,[null],[duplicate,duplicate],Array.from({length:5},()=>randomUUID()),[[duplicate]],'[2:2]={'+duplicate+'}']){
   await expect(db.pool.query("INSERT INTO direct_messages(conversation_id,participant_a_id,participant_b_id,sender_user_id,sequence,text,client_message_id,original_attachment_ids) VALUES($1,$2,$3,$2,100,'Malformed original IDs',$4,$5::uuid[])",[conversationId,actor,partner,randomUUID(),invalid])).rejects.toBeDefined();
  }
  expect((await db.pool.query('SELECT id FROM direct_messages')).rowCount).toBe(1);
 });
 it('locks attachments before waiting for the existing message rate counters',async()=>{
  await messages.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Initial counters'});
  const id=await ready(),sendPool=new Pool({connectionString:db.scopedUrl,max:1}),limiter=await db.pool.connect();let pending:Promise<unknown>|undefined;
  try{
   const pid=(await sendPool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
   await limiter.query('BEGIN');await limiter.query('SELECT actor_id FROM direct_message_rate_limits WHERE actor_id=$1 FOR UPDATE',[actor]);
   const repo=new PostgresDirectMessageRepository(sendPool,new PostgresDirectConversationRepository(sendPool,cursors),cursors,undefined,enabled);
   pending=repo.send(actor,conversationId,{clientMessageId:randomUUID(),text:'Ordered locks',attachmentIds:[id]});void pending.catch(()=>undefined);
   let blocked=false;const until=Date.now()+5000;while(Date.now()<until&&!blocked){blocked=(await db.pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock') AS blocked",[pid])).rows[0].blocked;if(!blocked)await new Promise(resolve=>setTimeout(resolve,20));}
   expect(blocked).toBe(true);await expect(db.pool.query('SELECT id FROM attachments WHERE id=$1 FOR UPDATE NOWAIT',[id])).rejects.toMatchObject({code:'55P03'});
   await limiter.query('COMMIT');await expect(pending).resolves.toMatchObject({text:'Ordered locks'});
  }finally{await limiter.query('ROLLBACK');limiter.release();await pending?.catch(()=>undefined);await sendPool.end();}
 });
});
