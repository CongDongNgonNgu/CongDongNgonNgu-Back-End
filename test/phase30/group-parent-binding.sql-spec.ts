import { transaction } from '../../src/study-groups/study-group.store';
import { AttachmentLifecycleLedger } from '../../src/attachments/lifecycle/attachment-lifecycle-ledger';
import { selectAttachmentMetadata } from '../../src/attachments/access/attachment-access';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { SqlHarness } from '../phase22/sql-harness';
import { StudyGroupService } from '../../src/study-groups/study-group.service';
import { GroupSyncCursor } from '../../src/study-groups/group-sync-cursor';
const enabled={enabled:true,image:false,video:false,text:true};
describe('Phase30 actual Group send attachment identity',()=>{
 const db=new SqlHarness();let actor:string,member:string,group:string,service:StudyGroupService;
 beforeAll(async()=>{
  await db.open();await db.migration('0027_phase22_study_groups.down.sql');
  const files=(await readdir(path.resolve(__dirname,'../../database/migrations'))).filter(f=>/^\d{4}_[\w-]+\.sql$/.test(f)&&Number(f.slice(0,4))>=2&&Number(f.slice(0,4))<=40).sort();
  for(const file of files)await db.migration(file);
 },180000);
 afterAll(async()=>db.close());
 beforeEach(async()=>{
  await db.reset();actor=randomUUID();member=randomUUID();
  for(const id of [actor,member])await db.pool.query("INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic Group attachment actor','ACTIVE',clock_timestamp())",[id,id+'@group.invalid']);
  // The existing current-owner FK is deferred until the same transaction commits.
  group=await transaction(db.pool,async client=>{
    const id=(await client.query("INSERT INTO study_groups(name,owner_user_id) VALUES('Synthetic attachment group',$1) RETURNING id",[actor])).rows[0].id;
    await client.query("INSERT INTO study_group_memberships(group_id,user_id,role) VALUES($1,$2,'OWNER'),($1,$3,'MEMBER')",[id,actor,member]);
    return id;
  });
  service=new StudyGroupService(db.pool,undefined,undefined,enabled);
 });
 async function ready(owner=actor){
  const id=randomUUID(),generation=(await db.pool.query('SELECT generation FROM study_group_memberships WHERE group_id=$1 AND user_id=$2',[group,owner])).rows[0].generation;
  // Synthetic READY metadata only; no provider/media acceptance is inferred.
  await db.pool.query("INSERT INTO attachments(id,uploader_id,scope,scope_id,group_id,scope_generation,client_upload_id,init_fingerprint,format,declared_mime,expected_bytes,display_filename,reserved_bytes,state,expires_at) VALUES($1,$2,'STUDY_GROUP',$3,$3,$4,$5,$6,'TEXT','text/plain',5,'synthetic.txt',65541,'READY',clock_timestamp()+interval '1 hour')",[id,owner,group,generation,randomUUID(),'a'.repeat(64)]);
  return id;
 }
 async function stamp(){return(await db.pool.query('SELECT text_sequence,change_version FROM study_groups WHERE id=$1',[group])).rows[0];}
 it('refreshes already rendered texts with current tombstones while retaining pagination and unchanged texts',async()=>{
  const cursors=new GroupSyncCursor('synthetic-rendered-group-cursor-secret');service=new StudyGroupService(db.pool,undefined,cursors,enabled);
  const ids=[await ready(),await ready()],sent=await service.createText(actor,group,{body:'Retained Group text',clientMessageId:randomUUID(),attachmentIds:ids});
  const unchanged=await service.createText(actor,group,{body:'Unchanged Group text',clientMessageId:randomUUID()});
  const initial=await service.syncTexts(member,group,{});
  await transaction(db.pool,client=>new AttachmentLifecycleLedger().deleteOwned(client,actor,ids[0]));
  const after=await stamp(),ordinary=await service.syncTexts(member,group,{cursor:initial.cursor});
  const refreshed=await service.syncTexts(member,group,{cursor:initial.cursor,renderedIds:[sent.id,unchanged.id]});
  expect(refreshed.items).toEqual([]);expect(refreshed.renderedItems).toHaveLength(2);
  expect(refreshed.renderedItems[0]).toMatchObject({id:sent.id,body:'Retained Group text',hasRemovedAttachments:true,attachments:[{id:ids[1]}]});
  expect(refreshed.renderedItems[1]).toEqual(unchanged);
  expect({...refreshed,renderedItems:[],stillVisibleIds:[],cursor:undefined}).toEqual({...ordinary,cursor:undefined});
  const generation=(await db.pool.query('SELECT generation FROM study_group_memberships WHERE group_id=$1 AND user_id=$2',[group,member])).rows[0].generation;
  expect(cursors.decode(refreshed.cursor,group,member,generation,20)).toBe(cursors.decode(ordinary.cursor,group,member,generation,20));expect(await stamp()).toEqual(after);
  await expect(service.syncTexts(member,group,{renderedIds:[randomUUID()]})).rejects.toMatchObject({response:{code:'GROUP_UNAVAILABLE'}});
  await service.hideText(actor,group,unchanged.id);
  expect((await service.syncTexts(member,group,{renderedIds:[unchanged.id]})).renderedItems).toEqual([]);
  expect((await service.syncTexts(actor,group,{renderedIds:[unchanged.id]})).renderedItems[0]).toMatchObject({id:unchanged.id,hidden:true});
 });
 it('commits ordered bindings with the actual send and retries without inserting or incrementing sequence',async()=>{
  const ids=[await ready(),await ready()].sort().reverse(),clientMessageId=randomUUID(),payload={body:'Original Group text',clientMessageId,attachmentIds:ids};
  const sent=await service.createText(actor,group,payload),after=await stamp();
  expect(sent.attachments).toEqual(ids.map(id=>({id,format:'TEXT',caption:'',alt:''})));
  expect(Object.keys(sent.attachments![0]).sort()).toEqual(['alt','caption','format','id']);
  expect((await db.pool.query('SELECT original_attachment_ids FROM study_group_texts WHERE id=$1',[sent.id])).rows[0].original_attachment_ids).toEqual(ids);
  expect((await service.createText(actor,group,payload)).id).toBe(sent.id);expect(await stamp()).toEqual(after);
  expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE group_text_id=$1',[sent.id])).rowCount).toBe(2);
  expect((await service.listTexts(member,group)).items[0].attachments?.map(ref=>ref.id)).toEqual(ids);
  expect((await service.syncTexts(member,group)).items[0].attachments?.map(ref=>ref.id)).toEqual(ids);
 });
 it('retry identity survives removed attachments; reorder/omission conflicts never restore a binding',async()=>{
  const ids=[await ready(),await ready()],payload={body:'Original retry text',clientMessageId:randomUUID(),attachmentIds:ids};
  const sent=await service.createText(actor,group,payload);
  await transaction(db.pool,client=>new AttachmentLifecycleLedger().deleteOwned(client,actor,ids[0]));
  const after=await stamp();
  const replay=await service.createText(actor,group,payload);expect(replay.id).toBe(sent.id);expect(replay.attachments?.map(ref=>ref.id)).toEqual([ids[1]]);expect(replay.hasRemovedAttachments).toBe(true);
  expect((await service.listTexts(member,group)).items[0].hasRemovedAttachments).toBe(true);
  await expect(service.createText(actor,group,{...payload,attachmentIds:[...ids].reverse()})).rejects.toMatchObject({response:{code:'GROUP_SEND_CONFLICT'}});
  await expect(service.createText(actor,group,{...payload,attachmentIds:[]})).rejects.toMatchObject({response:{code:'GROUP_SEND_CONFLICT'}});
  expect(await stamp()).toEqual(after);
  expect((await db.pool.query('SELECT removed_at FROM attachment_bindings WHERE attachment_id=$1',[ids[0]])).rows[0].removed_at).not.toBeNull();
  const disabled=new StudyGroupService(db.pool);expect((await disabled.createText(actor,group,payload)).id).toBe(sent.id);
 });
 it('scope-generation or ownership denial rolls back the new text and sequence',async()=>{
  const stale=await ready(member);await db.pool.query("UPDATE study_group_memberships SET status='LEFT' WHERE group_id=$1 AND user_id=$2",[group,member]);
  await db.pool.query("UPDATE study_group_memberships SET status='ACTIVE' WHERE group_id=$1 AND user_id=$2",[group,member]);
  const after=await stamp();
  await expect(service.createText(member,group,{body:'Stale generation',clientMessageId:randomUUID(),attachmentIds:[stale]})).rejects.toMatchObject({response:{code:'ATTACHMENT_UNAVAILABLE'}});
  await expect(service.createText(actor,group,{body:'Wrong owner',clientMessageId:randomUUID(),attachmentIds:[stale]})).rejects.toMatchObject({response:{code:'ATTACHMENT_UNAVAILABLE'}});
  expect((await db.pool.query('SELECT id FROM study_group_texts')).rowCount).toBe(0);expect(await stamp()).toEqual(after);
  expect((await db.pool.query('SELECT first_bound_at FROM attachments WHERE id=$1',[stale])).rows[0].first_bound_at).toBeNull();
 });
 it('disabled format denial rolls back text, ordered bindings and sequence',async()=>{
  const id=await ready(),after=await stamp(),images=new StudyGroupService(db.pool,undefined,undefined,{enabled:true,image:true,video:false,text:false});
  await expect(images.createText(actor,group,{body:'Disabled format',clientMessageId:randomUUID(),attachmentIds:[id]})).rejects.toMatchObject({response:{code:'ATTACHMENT_UNAVAILABLE'}});
  expect((await db.pool.query('SELECT id FROM study_group_texts')).rowCount).toBe(0);expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings')).rowCount).toBe(0);expect(await stamp()).toEqual(after);
 });
 it('preserves legacy text-only retries and does not weaken empty-body policy',async()=>{
  const legacy=new StudyGroupService(db.pool),payload={body:'Legacy Group text',clientMessageId:randomUUID()};const first=await legacy.createText(actor,group,payload),after=await stamp();
  expect(first).not.toHaveProperty('attachments');expect((await legacy.createText(actor,group,payload)).id).toBe(first.id);expect(await stamp()).toEqual(after);
  expect((await db.pool.query('SELECT original_attachment_ids FROM study_group_texts WHERE id=$1',[first.id])).rows[0].original_attachment_ids).toEqual([]);
  await expect(service.createText(actor,group,{body:'',clientMessageId:randomUUID(),attachmentIds:[await ready()]})).rejects.toMatchObject({response:{code:'GROUP_INPUT_INVALID'}});
 });
 it('the database rejects malformed arrays and any original-ID/order update',async()=>{
  const ids=[await ready(),await ready()],sent=await service.createText(actor,group,{body:'Immutable original IDs',clientMessageId:randomUUID(),attachmentIds:ids});
  for(const changed of [[],[...ids].reverse(),[randomUUID()]])await expect(db.pool.query('UPDATE study_group_texts SET original_attachment_ids=$2 WHERE id=$1',[sent.id,changed])).rejects.toMatchObject({code:'23514'});
  for(const invalid of [null,[null],[ids[0],ids[0]],Array.from({length:5},()=>randomUUID()),[[ids[0]]]])await expect(db.pool.query("INSERT INTO study_group_texts(group_id,author_user_id,body,original_attachment_ids) VALUES($1,$2,'Invalid array',$3::uuid[])",[group,actor,invalid])).rejects.toBeDefined();
  await expect(db.pool.query("INSERT INTO study_group_texts(group_id,author_user_id,body,original_attachment_ids) VALUES($1,$2,'Invalid lower bound',$3::uuid[])",[group,actor,'[2:2]={'+ids[0]+'}'])).rejects.toMatchObject({code:'23514'});
  expect((await db.pool.query('SELECT original_attachment_ids FROM study_group_texts WHERE id=$1',[sent.id])).rows[0].original_attachment_ids).toEqual(ids);
 });
 it('a reader waiting behind membership revocation returns no stale references or deadlock',async()=>{
  await service.createText(actor,group,{body:'Private member read',clientMessageId:randomUUID(),attachmentIds:[await ready()]});
  const readerPool=new Pool({connectionString:db.scopedUrl,max:1}),revoker=await db.pool.connect();let pending:Promise<unknown>|undefined;
  try{
   const readerPid=(await readerPool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
   await revoker.query('BEGIN');await revoker.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[member]);await revoker.query('SELECT id FROM study_groups WHERE id=$1 FOR UPDATE',[group]);
   await revoker.query("UPDATE study_group_memberships SET status='LEFT' WHERE group_id=$1 AND user_id=$2",[group,member]);
   pending=new StudyGroupService(readerPool,undefined,undefined,enabled).listTexts(member,group);void pending.catch(()=>undefined);
   let blocked=false;const deadline=Date.now()+5000;
   while(Date.now()<deadline&&!blocked){blocked=(await db.pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock') AS blocked",[readerPid])).rows[0].blocked;if(!blocked)await new Promise(resolve=>setTimeout(resolve,20));}
   expect(blocked).toBe(true);await revoker.query('COMMIT');
   await expect(pending).rejects.toMatchObject({response:{code:'GROUP_UNAVAILABLE'}});
  }finally{await revoker.query('ROLLBACK');revoker.release();await pending?.catch(()=>undefined);await readerPool.end();}
 });

 it('hidden text references follow current roles and archived groups deny both projection and file metadata',async()=>{
  const id=await ready(),sent=await service.createText(actor,group,{body:'Private hidden text',clientMessageId:randomUUID(),attachmentIds:[id]});
  await service.hideText(actor,group,sent.id);
  expect((await service.listTexts(member,group)).items).toHaveLength(0);
  await expect(transaction(db.pool,client=>selectAttachmentMetadata(client,member,id))).rejects.toThrow();
  expect((await service.listTexts(actor,group)).items[0].attachments?.map(ref=>ref.id)).toEqual([id]);
  await db.pool.query("UPDATE study_group_memberships SET role='MODERATOR' WHERE group_id=$1 AND user_id=$2",[group,member]);
  expect((await service.listTexts(member,group)).items[0].attachments?.map(ref=>ref.id)).toEqual([id]);
  await service.archiveGroup(actor,group);
  await expect(service.listTexts(actor,group)).rejects.toThrow();
  await expect(transaction(db.pool,client=>selectAttachmentMetadata(client,actor,id))).rejects.toThrow();
 });
});
