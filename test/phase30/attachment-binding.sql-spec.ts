import {AttachmentLifecycleLedger} from '../../src/attachments/lifecycle/attachment-lifecycle-ledger';
import {AttachmentQuotaLedger} from '../../src/attachments/attachment-quota-ledger';
import {authorizeBoundParent} from '../../src/attachments/authorization/attachment-authorization';
import { PostgresCorrectionsRepository } from '../../src/corrections/postgres-corrections.repository';
import { PostgresCommunityRepository } from '../../src/community/postgres-community.repository';
﻿import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type {SqlClient} from "../../src/common/sql.port";
import { SqlHarness } from "../phase22/sql-harness";
import { transaction } from "../../src/study-groups/study-group.store";
import { bindNewParent } from "../../src/attachments/binding/attachment-binding";
describe("Phase30 internal atomic initial binding", () => {
  const db = new SqlHarness();
  let actor: string, other: string, language: string, group: string;
  beforeAll(async () => {
    await db.open();
    await db.migration("0027_phase22_study_groups.down.sql");
    const files = (
      await readdir(path.resolve(__dirname, "../../database/migrations"))
    )
      .filter(
        (f) =>
          /^\d{4}_[\w-]+\.sql$/.test(f) &&
          Number(f.slice(0, 4)) >= 2 &&
          Number(f.slice(0, 4)) <= 39,
      )
      .sort();
    for (const f of files) await db.migration(f);
    await db.migration('0041_phase30_community_attachment_order.sql');
  }, 180000);
  afterAll(async () => db.close());
  beforeEach(async () => {
    await db.reset();
    actor = randomUUID();
    other = randomUUID();
    for (const id of [actor, other])
      await db.pool.query(
        "INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic binding actor','ACTIVE',now())",
        [id, id + "@phase30.invalid"],
      );
    language = (
      await db.pool.query(
        "INSERT INTO languages(code,slug,native_name,english_name,vietnamese_name) VALUES('en','english','English','English','English') ON CONFLICT(code) DO UPDATE SET active=true RETURNING id",
      )
    ).rows[0].id;
    group = await transaction(db.pool, async (c) => {
      const id = (
        await c.query(
          "INSERT INTO study_groups(name,owner_user_id) VALUES('Synthetic binding group',$1) RETURNING id",
          [actor],
        )
      ).rows[0].id;
      await c.query(
        "INSERT INTO study_group_memberships(group_id,user_id,role) VALUES($1,$2,'OWNER')",
        [id, actor],
      );
      return id;
    });
  });
  async function ready(
    options: {
      owner?: string;
      scope?: "COMMUNITY" | "STUDY_GROUP";
      expired?: boolean;
      format?: "TEXT" | "VIDEO";
      postType?: string;
      visibility?: string;
    } = {},
  ) {
    const id = randomUUID(),
      scope = options.scope ?? "COMMUNITY",
      format = options.format ?? "TEXT";
    const generation =
      scope === "STUDY_GROUP"
        ? (
            await db.pool.query(
              "SELECT generation FROM study_group_memberships WHERE group_id=$1 AND user_id=$2",
              [group, actor],
            )
          ).rows[0].generation
        : null;
    // Synthetic SQL READY fixture only, not a storage/processor acceptance claim.
    await db.pool.query(
      `INSERT INTO attachments(id,uploader_id,scope,scope_id,language_id,group_id,scope_generation,community_post_type,community_visibility,client_upload_id,init_fingerprint,format,declared_mime,expected_bytes,display_filename,reserved_bytes,state,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,5,$14,65541,'READY',clock_timestamp()-interval '2 hours',CASE WHEN $15 THEN clock_timestamp()-interval '1 second' ELSE clock_timestamp()+interval '1 hour' END)`,
      [
        id,
        options.owner ?? actor,
        scope,
        scope === "COMMUNITY" ? language : group,
        scope === "COMMUNITY" ? language : null,
        scope === "STUDY_GROUP" ? group : null,
        generation,
        scope === "COMMUNITY" ? (options.postType ?? "DISCUSSION") : null,
        scope === "COMMUNITY" ? (options.visibility ?? "PRIVATE") : null,
        randomUUID(),
        "a".repeat(64),
        format,
        format === "TEXT" ? "text/plain" : "video/mp4",
        format === "TEXT" ? "synthetic.txt" : "synthetic.mp4",
        Boolean(options.expired),
      ],
    );
    return id;
  }
  async function post(
    c: SqlClient,
    id: string,
    options: { author?: string; postType?: string; visibility?: string } = {},
  ) {
    await c.query(
      "INSERT INTO community_posts(id,author_user_id,target_language_id,post_type,content,visibility) VALUES($1,$2,$3,$4,'Synthetic binding post',$5)",
      [
        id,
        options.author ?? actor,
        language,
        options.postType ?? "DISCUSSION",
        options.visibility ?? "PRIVATE",
      ],
    );
  }
  it("binds caller order atomically while preventing later rebind even after removal", async () => {
    const ids = [await ready(), await ready()].sort().reverse(),
      parent = randomUUID();
    await transaction(db.pool, async (c) => {
      await bindNewParent(c, actor, ids, async (tx) => {
        await post(tx, parent);
        return {
          parent: { kind: "COMMUNITY", postId: parent },
          result: undefined,
        };
      });
    });
    expect(
      (
        await db.pool.query(
          "SELECT attachment_id,position FROM attachment_bindings WHERE community_post_id=$1 ORDER BY position",
          [parent],
        )
      ).rows,
    ).toEqual(
      ids.map((attachment_id, position) => ({ attachment_id, position })),
    );
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM attachments WHERE id=ANY($1::uuid[]) AND first_bound_at IS NOT NULL",
          [ids],
        )
      ).rows[0].n,
    ).toBe(2);
    await db.pool.query(
      "UPDATE attachment_bindings SET removed_at=clock_timestamp() WHERE attachment_id=$1",
      [ids[0]],
    );
    const next = randomUUID();
    await expect(
      transaction(db.pool, async (c) => {
        await bindNewParent(c, actor, [ids[0]], async (tx) => {
          await post(tx, next);
          return {
            parent: { kind: "COMMUNITY", postId: next },
            result: undefined,
          };
        });
      }),
    ).rejects.toThrow();
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM community_posts WHERE id=$1",
          [next],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it.each([
    "owner",
    "scope",
    "expired",
    "postType",
    "visibility",
    "state",
    "duplicates",
    "count",
    "videos",
  ] as const)(
    "rolls back the new parent and all bindings for invalid %s",
    async (reason) => {
      let ids = [
        await ready(
          reason === "owner"
            ? { owner: other }
            : reason === "scope"
              ? { scope: "STUDY_GROUP" }
              : reason === "expired"
                ? { expired: true }
                : reason === "postType"
                  ? { postType: "QUESTION" }
                  : reason === "visibility"
                    ? { visibility: "PUBLIC" }
                    : {},
        ),
      ];
      if (reason === "state")
        await db.pool.query(
          "UPDATE attachments SET state='DELETED',deleted_at=clock_timestamp(),version=version+1 WHERE id=$1",
          [ids[0]],
        );
      if (reason === "duplicates") ids = [ids[0], ids[0]];
      if (reason === "count")
        ids = await Promise.all(Array.from({ length: 5 }, () => ready()));
      if (reason === "videos")
        ids = [
          await ready({ format: "VIDEO" }),
          await ready({ format: "VIDEO" }),
        ];
      const parent = randomUUID();
      await expect(
        transaction(db.pool, async (c) => {
          await bindNewParent(c, actor, ids, async (tx) => {
            await post(tx, parent);
            return {
              parent: { kind: "COMMUNITY", postId: parent },
              result: undefined,
            };
          });
        }),
      ).rejects.toThrow();
      expect(
        (
          await db.pool.query(
            "SELECT count(*)::int n FROM community_posts WHERE id=$1",
            [parent],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT count(*)::int n FROM attachment_bindings WHERE attachment_id=ANY($1::uuid[])",
            [ids],
          )
        ).rows[0].n,
      ).toBe(0);
    },
  );
  it("requires original parent authorship and a currently verified uploader", async () => {
    const id = await ready(),
      parent = randomUUID();
    await expect(
      transaction(db.pool, async (c) => {
        await bindNewParent(c, actor, [id], async (tx) => {
          await post(tx, parent, { author: other, visibility: "PUBLIC" });
          return {
            parent: { kind: "COMMUNITY", postId: parent },
            result: undefined,
          };
        });
      }),
    ).rejects.toThrow();
    await db.pool.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
      actor,
    ]);
    await expect(
      transaction(db.pool, async (c) => {
        await bindNewParent(c, actor, [id], async (tx) => {
          await post(tx, parent);
          return {
            parent: { kind: "COMMUNITY", postId: parent },
            result: undefined,
          };
        });
      }),
    ).rejects.toThrow();
  });
  it("rejects a READY group draft from a former membership generation and rolls back its new text", async () => {
    const id = await ready({ scope: "STUDY_GROUP" }),
      text = randomUUID();
    await db.pool.query(
      "UPDATE study_group_memberships SET generation=$3 WHERE group_id=$1 AND user_id=$2",
      [group, actor, randomUUID()],
    );
    await expect(
      transaction(db.pool, async (c) => {
        await bindNewParent(c, actor, [id], async (tx) => {
          await tx.query(
            "INSERT INTO study_group_texts(id,group_id,author_user_id,body) VALUES($1,$2,$3,'Synthetic binding text')",
            [text, group, actor],
          );
          return {
            parent: { kind: "STUDY_GROUP", groupId: group, textId: text },
            result: undefined,
          };
        });
      }),
    ).rejects.toThrow();
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM study_group_texts WHERE id=$1",
          [text],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it("preserves caller-owned existing parent authorization for an unverified group author with no attachments", async () => {
    await db.pool.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
      actor,
    ]);
    const text = randomUUID();
    const result = await transaction(db.pool, (c) =>
      bindNewParent(c, actor, [], async (tx) => {
        await tx.query(
          "INSERT INTO study_group_texts(id,group_id,author_user_id,body) VALUES($1,$2,$3,'Synthetic legacy text')",
          [text, group, actor],
        );
        const { authorizeBoundParent } =
          await import("../../src/attachments/authorization/attachment-authorization");
        await authorizeBoundParent(tx, actor, {
          kind: "STUDY_GROUP",
          groupId: group,
          textId: text,
        });
        return {
          parent: { kind: "STUDY_GROUP", groupId: group, textId: text },
          result: { textId: text },
        };
      }),
    );
    expect(result.result).toEqual({ textId: text });
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM attachment_bindings WHERE group_text_id=$1",
          [text],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it("binds a valid group attachment to its exact new text under the current membership generation", async () => {
    const id = await ready({ scope: "STUDY_GROUP" }),
      text = randomUUID();
    await transaction(db.pool, (c) =>
      bindNewParent(c, actor, [id], async (tx) => {
        await tx.query(
          "INSERT INTO study_group_texts(id,group_id,author_user_id,body) VALUES($1,$2,$3,'Synthetic attachment text')",
          [text, group, actor],
        );
        return {
          parent: { kind: "STUDY_GROUP", groupId: group, textId: text },
          result: { textId: text },
        };
      }),
    );
    expect(
      (
        await db.pool.query(
          "SELECT attachment_id,group_text_id,position FROM attachment_bindings WHERE attachment_id=$1",
          [id],
        )
      ).rows,
    ).toEqual([{ attachment_id: id, group_text_id: text, position: 0 }]);
  });
  function actualPost(ids: string[], formats: ('TEXT' | 'IMAGE' | 'VIDEO')[] = ['TEXT'], visibility: 'PUBLIC' | 'PRIVATE' = 'PRIVATE') {
    return new PostgresCommunityRepository(db.pool).createPost({ authorUserId: actor, targetLanguageCode: 'en', postType: 'DISCUSSION', content: 'Actual Community create transaction', cefrLevel: null, topic: null, visibility, createdAt: new Date(), attachmentIds: ids, permittedAttachmentFormats: formats });
  }
  it('actual Community create binds ordered IDs and projects only current public safe fields', async () => {
    const ids = [await ready({visibility:'PUBLIC'}), await ready({visibility:'PUBLIC'})].sort().reverse();
    const created = await actualPost(ids, ['TEXT'], 'PUBLIC'), repository = new PostgresCommunityRepository(db.pool);
    const projected = await repository.listPostAttachments(created.id, null, ['TEXT']);
    expect(projected).toEqual(ids.map(id => ({id, format:'TEXT', caption:'', alt:''})));
    expect(JSON.stringify(projected)).not.toMatch(/filename|expiresAt|locator|sha256|uploader|scope/);
    expect(await repository.listPostAttachments(created.id, other, ['TEXT'])).toEqual(projected);
    expect(await repository.listPostAttachments(created.id, null, ['IMAGE'])).toEqual([]);
    await db.pool.query("UPDATE community_posts SET moderation_state='HIDDEN' WHERE id=$1", [created.id]);
    expect(await repository.listPostAttachments(created.id, null, ['TEXT'])).toEqual([]);
  });
  it('actual create preserves the four-attachment bound and rejects a fifth before parent mutation', async () => {
    const ids=[];for(let n=0;n<4;n++)ids.push(await ready());
    const created=await actualPost(ids), repository=new PostgresCommunityRepository(db.pool);
    expect((await repository.listPostAttachments(created.id,actor,['TEXT'])).map(row=>row.id)).toEqual(ids);
    await expect(actualPost([...ids,randomUUID()])).rejects.toMatchObject({code:'ATTACHMENT_BINDING_CONFLICT'});
    expect((await db.pool.query('SELECT id FROM community_posts')).rowCount).toBe(1);
  });
  it('actual Community create private binding does not leak to anonymous or another actor', async () => {
    const id=await ready(), created=await actualPost([id]), repository=new PostgresCommunityRepository(db.pool);
    expect((await repository.listPostAttachments(created.id, actor, ['TEXT'])).map(row=>row.id)).toEqual([id]);
    expect(await repository.listPostAttachments(created.id, null, ['TEXT'])).toEqual([]);
    expect(await repository.listPostAttachments(created.id, other, ['TEXT'])).toEqual([]);
  });
  it('actual Community binding failure rolls back inserted parent and every earlier binding', async () => {
    const own=await ready(), foreign=await ready({owner:other});
    await expect(actualPost([own,foreign])).rejects.toMatchObject({code:'ATTACHMENT_UNAVAILABLE'});
    expect((await db.pool.query('SELECT id FROM community_posts')).rowCount).toBe(0);
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings')).rowCount).toBe(0);
    expect((await db.pool.query('SELECT first_bound_at FROM attachments WHERE id=$1',[own])).rows[0].first_bound_at).toBeNull();
  });
  it('format capability denial rolls back both parent and completed binding mutations', async () => {
    const id=await ready();await expect(actualPost([id],['IMAGE'])).rejects.toMatchObject({code:'ATTACHMENT_UNAVAILABLE'});
    expect((await db.pool.query('SELECT id FROM community_posts')).rowCount).toBe(0);
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings')).rowCount).toBe(0);
    expect((await db.pool.query('SELECT first_bound_at FROM attachments WHERE id=$1',[id])).rows[0].first_bound_at).toBeNull();
  });


  const specializedInput = () => ({authorUserId:actor,targetLanguageCode:'en',content:'Synthetic question',parentContent:'Synthetic context',originalText:'I has a book.',correctionIntent:'GRAMMAR' as const,context:'Synthetic context',cefrLevel:null,topic:null,visibility:'PRIVATE' as const,createdAt:new Date(),permittedAttachmentFormats:['TEXT'] as const});
  for (const kind of ['QUESTION','CORRECTION_REQUEST'] as const) {
    it('atomically binds ordered attachments for '+kind+' without changing canonical text', async () => {
      const ids=[await ready({postType:kind}),await ready({postType:kind})], repo=new PostgresCorrectionsRepository(db.pool), input={...specializedInput(),attachmentIds:ids};
      const created=kind==='QUESTION'?await repo.createQuestion(input):await repo.createCorrectionRequest(input);
      const result='post' in created?created.post:created;
      const bindings=await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE community_post_id=$1 ORDER BY position',[result.id]);
      expect(bindings.rows.map(row=>row.attachment_id)).toEqual(ids);
      expect(result.content).toBe(kind==='QUESTION'?input.content:input.parentContent);
      if('correction' in created) expect(created.correction.originalText).toBe(input.originalText);
    });
  }
  it('rolls back the specialized parent and binding when correction extension insertion fails', async () => {
    const id=await ready({postType:'CORRECTION_REQUEST'}), repo=new PostgresCorrectionsRepository(db.pool);
    await expect(repo.createCorrectionRequest({...specializedInput(),attachmentIds:[id],originalText:null as unknown as string})).rejects.toThrow();
    expect((await db.pool.query('SELECT id FROM community_posts WHERE author_user_id=$1',[actor])).rowCount).toBe(0);
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE attachment_id=$1',[id])).rowCount).toBe(0);
    expect((await db.pool.query('SELECT first_bound_at FROM attachments WHERE id=$1',[id])).rows[0].first_bound_at).toBeNull();
  });
  it('rolls back a specialized question when a format capability denies its bound file', async () => {
    const id=await ready({postType:'QUESTION'}), repo=new PostgresCorrectionsRepository(db.pool);
    await expect(repo.createQuestion({...specializedInput(),attachmentIds:[id],permittedAttachmentFormats:[]})).rejects.toThrow();
    expect((await db.pool.query('SELECT id FROM community_posts WHERE author_user_id=$1',[actor])).rowCount).toBe(0);
    expect((await db.pool.query('SELECT first_bound_at FROM attachments WHERE id=$1',[id])).rows[0].first_bound_at).toBeNull();
  });

  async function editablePost(ids: string[], formats: ('TEXT'|'VIDEO')[] = ['TEXT']) {
    const repo=new PostgresCommunityRepository(db.pool);
    const created=await repo.createPost({authorUserId:actor,targetLanguageCode:'en',postType:'DISCUSSION',content:'Original synthetic body',cefrLevel:null,topic:null,visibility:'PRIVATE',createdAt:new Date(),attachmentIds:ids,permittedAttachmentFormats:formats});
    return {repo,created};
  }
  const editClock=()=>({updatedAt:new Date(),editedAt:new Date(),attachmentActorId:actor,permittedAttachmentFormats:['TEXT'] as const});
  it('reorders four retained files atomically without changing their first-binding identity', async () => {
    const ids=await Promise.all([0,1,2,3].map(()=>ready())),{repo,created}=await editablePost(ids);
    const before=(await db.pool.query('SELECT id,first_bound_at FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows;
    await repo.updatePost(created.id,{...editClock(),attachmentIds:[...ids].reverse()});
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE community_post_id=$1 AND removed_at IS NULL ORDER BY position',[created.id])).rows.map(row=>row.attachment_id)).toEqual([...ids].reverse());
    expect((await db.pool.query('SELECT id,first_bound_at FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows).toEqual(before);
  });
  it('retains, adds and tombstones removed files in the same authorized parent edit', async () => {
    const ids=[await ready(),await ready()],newId=await ready(),{repo,created}=await editablePost(ids);
    await repo.updatePost(created.id,{...editClock(),attachmentIds:[newId,ids[0]],content:'Edited synthetic body'});
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE community_post_id=$1 AND removed_at IS NULL ORDER BY position',[created.id])).rows.map(row=>row.attachment_id)).toEqual([newId,ids[0]]);
    expect((await db.pool.query('SELECT state FROM attachments WHERE id=$1',[ids[1]])).rows[0].state).toBe('DELETED');
    expect((await db.pool.query('SELECT removed_at FROM attachment_bindings WHERE attachment_id=$1',[ids[1]])).rows[0].removed_at).not.toBeNull();
    await expect(repo.updatePost(created.id,{...editClock(),attachmentIds:[ids[1]],content:'Must roll back'})).rejects.toThrow();
    expect((await repo.findPostById(created.id))!.content).toBe('Edited synthetic body');
  });
  it('preserves omitted attachment IDs and applies fresh parent visibility to retained files', async () => {
    const ids=[await ready()],{repo,created}=await editablePost(ids);
    expect(await repo.listPostAttachments(created.id,null,['TEXT'])).toEqual([]);
    await repo.updatePost(created.id,{...editClock(),visibility:'PUBLIC'});
    expect((await repo.listPostAttachments(created.id,null,['TEXT'])).map(row=>row.id)).toEqual(ids);
    expect((await db.pool.query('SELECT community_visibility FROM attachments WHERE id=$1',[ids[0]])).rows[0].community_visibility).toBe('PRIVATE');
  });
  it('rejects an unauthorized editor and rolls back a post-type change that invalidates retained media', async () => {
    const id=await ready({format:'VIDEO'}),{repo,created}=await editablePost([id],['VIDEO']);
    await expect(repo.updatePost(created.id,{...editClock(),attachmentActorId:other,content:'Unauthorized'})).rejects.toThrow();
    await expect(repo.updatePost(created.id,{...editClock(),permittedAttachmentFormats:['VIDEO'],postType:'QUESTION',content:'Invalid media type'})).rejects.toThrow();
    expect((await repo.findPostById(created.id))!).toMatchObject({postType:'DISCUSSION',content:'Original synthetic body'});
    expect((await db.pool.query('SELECT state FROM attachments WHERE id=$1',[id])).rows[0].state).toBe('READY');
  });
  it('defers only Community position uniqueness and still rejects duplicates at commit', async () => {
    const ids=[await ready(),await ready()],{created}=await editablePost(ids);
    await expect(transaction(db.pool,async c=>{await c.query('SET CONSTRAINTS phase30_community_live_attachment_position DEFERRED');await c.query('UPDATE attachment_bindings SET position=0 WHERE community_post_id=$1',[created.id]);})).rejects.toThrow();
    expect((await db.pool.query('SELECT position FROM attachment_bindings WHERE community_post_id=$1 ORDER BY position',[created.id])).rows.map(row=>row.position)).toEqual([0,1]);
  });
  it('commits safe retained metadata, parent text and order in one transaction without rebinding',async()=>{
    const ids=[await ready(),await ready()],{repo,created}=await editablePost(ids);
    const original=(await db.pool.query('SELECT id,first_bound_at,init_fingerprint FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows;
    await repo.updatePost(created.id,{...editClock(),content:'Metadata and body together',attachmentIds:[...ids].reverse(),attachmentMetadata:[{id:ids[0],expectedMetadataVersion:0,caption:'  Safe caption  ',alt:'  Description  '}]});
    expect((await repo.findPostById(created.id))!.content).toBe('Metadata and body together');
    expect((await db.pool.query('SELECT caption,alt,metadata_version FROM attachments WHERE id=$1',[ids[0]])).rows[0]).toEqual({caption:'Safe caption',alt:'Description',metadata_version:'1'});
    expect((await db.pool.query('SELECT id,first_bound_at,init_fingerprint FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows).toEqual(original);
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE community_post_id=$1 AND removed_at IS NULL ORDER BY position',[created.id])).rows.map(row=>row.attachment_id)).toEqual([...ids].reverse());
  });
  it('stale or foreign metadata rolls back all captions, parent edits and reordered bindings',async()=>{
    const ids=(await Promise.all([ready(),ready()])).sort(),foreign=await ready({owner:other}),{repo,created}=await editablePost(ids);
    const original=(await db.pool.query('SELECT id,caption,alt,metadata_version,state FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows;
    await expect(repo.updatePost(created.id,{...editClock(),content:'Must roll back',attachmentIds:[...ids].reverse(),attachmentMetadata:ids.map((id,index)=>({id,expectedMetadataVersion:index===0?0:99,caption:'Must roll back',alt:''}))})).rejects.toThrow();
    await expect(repo.updatePost(created.id,{...editClock(),content:'Foreign must roll back',attachmentMetadata:[{id:foreign,expectedMetadataVersion:0,caption:'Forbidden',alt:''}]})).rejects.toThrow();
    expect((await repo.findPostById(created.id))!.content).toBe('Original synthetic body');
    expect((await db.pool.query('SELECT id,caption,alt,metadata_version,state FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[ids])).rows).toEqual(original);
    expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE community_post_id=$1 AND removed_at IS NULL ORDER BY position',[created.id])).rows.map(row=>row.attachment_id)).toEqual(ids);
  });

  async function deletionFixture(count=2) {
    const ids=[] as string[];for(let i=0;i<count;i++){ids.push(await ready());await transaction(db.pool,c=>new AttachmentQuotaLedger().changeReservation(c,actor,65541,1));}
    const {repo,created}=await editablePost(ids),objects=[] as string[];
    for(const id of ids)for(const variant of ['source','normalized']){const objectId=randomUUID();objects.push(objectId);await db.pool.query("INSERT INTO attachment_objects(id,attachment_id,attempt_id,variant,sha256,byte_count,content_type,status,put_claim,put_claimed_at,put_settled_at,put_uncertain,etag) VALUES($1,$2,$3,$4,$5,5,'application/octet-stream','WRITTEN',$6,clock_timestamp(),clock_timestamp(),false,'synthetic-etag')",[objectId,id,randomUUID(),variant,'b'.repeat(64),randomUUID()]);}
    return {ids,objects,repo,created};
  }
  const retainedCounters=async()=> (await db.pool.query('SELECT kind,subject,action,window_start,used FROM attachment_quota_counters ORDER BY kind,subject,action,window_start')).rows;
  it('owner parent deletion atomically tombstones all files, retains quota/TTL/audit and queues exact objects only once',async()=>{
    const f=await deletionFixture(4),before=(await db.pool.query('SELECT id,expires_at,first_bound_at,reserved_bytes FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[f.ids])).rows,counters=await retainedCounters();
    await f.repo.softDeletePost(f.created.id,actor,new Date());
    expect((await f.repo.findPostById(f.created.id))!.moderationState).toBe('DELETED');
    expect((await db.pool.query('SELECT state,physical_cleanup_at FROM attachments WHERE id=ANY($1::uuid[])',[f.ids])).rows.every(r=>r.state==='DELETED'&&r.physical_cleanup_at===null)).toBe(true);
    expect((await db.pool.query('SELECT removed_at FROM attachment_bindings WHERE community_post_id=$1',[f.created.id])).rows.every(r=>r.removed_at!==null)).toBe(true);
    expect((await db.pool.query('SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=ANY($1::uuid[]) AND completed_at IS NULL ORDER BY object_id',[f.ids])).rows.map(r=>r.object_id)).toEqual([...f.objects].sort());
    expect((await db.pool.query('SELECT id,expires_at,first_bound_at,reserved_bytes FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[f.ids])).rows).toEqual(before);expect(await retainedCounters()).toEqual(counters);
    const jobs=(await db.pool.query('SELECT id,object_id,created_at FROM attachment_cleanup_jobs WHERE attachment_id=ANY($1::uuid[]) ORDER BY id',[f.ids])).rows;
    await f.repo.softDeletePost(f.created.id,actor,new Date());expect((await db.pool.query('SELECT id,object_id,created_at FROM attachment_cleanup_jobs WHERE attachment_id=ANY($1::uuid[]) ORDER BY id',[f.ids])).rows).toEqual(jobs);
    await expect(transaction(db.pool,c=>authorizeBoundParent(c,actor,{kind:'COMMUNITY',postId:f.created.id}))).rejects.toThrow();expect(await f.repo.listPostAttachments(f.created.id,actor,['TEXT'])).toEqual([]);
  });
  it('admin removal of hidden parent uses the same lifecycle without uploader impersonation and leaves other parents intact',async()=>{
    const f=await deletionFixture(),otherId=await ready(),otherPost=await editablePost([otherId]);await f.repo.setPostModerationState(f.created.id,'HIDDEN',new Date());await f.repo.softDeletePost(f.created.id,other,new Date());
    expect((await f.repo.findPostById(f.created.id))!).toMatchObject({moderationState:'DELETED',deletedByUserId:other});expect((await db.pool.query('SELECT state FROM attachments WHERE id=ANY($1::uuid[])',[f.ids])).rows.every(r=>r.state==='DELETED')).toBe(true);
    expect((await db.pool.query('SELECT state FROM attachments WHERE id=$1',[otherId])).rows[0].state).toBe('READY');expect((await otherPost.repo.findPostById(otherPost.created.id))!.moderationState).toBe('ACTIVE');
  });
  it('any cleanup job allocation failure rolls parent, every file/binding/object and quota back together',async()=>{
    const f=await deletionFixture(),counters=await retainedCounters();const before=(await db.pool.query('SELECT id,state,version FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[f.ids])).rows;
    await db.pool.query("CREATE FUNCTION phase30_test_delete_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic cleanup allocation failure'; END $$");await db.pool.query('CREATE TRIGGER phase30_test_delete_failure BEFORE INSERT ON attachment_cleanup_jobs FOR EACH ROW EXECUTE FUNCTION phase30_test_delete_failure()');
    try{await expect(f.repo.softDeletePost(f.created.id,actor,new Date())).rejects.toThrow('synthetic cleanup allocation failure');}finally{await db.pool.query('DROP TRIGGER phase30_test_delete_failure ON attachment_cleanup_jobs');await db.pool.query('DROP FUNCTION phase30_test_delete_failure()');}
    expect((await f.repo.findPostById(f.created.id))!.moderationState).toBe('ACTIVE');expect((await db.pool.query('SELECT id,state,version FROM attachments WHERE id=ANY($1::uuid[]) ORDER BY id',[f.ids])).rows).toEqual(before);expect((await db.pool.query('SELECT removed_at FROM attachment_bindings WHERE community_post_id=$1',[f.created.id])).rows.every(r=>r.removed_at===null)).toBe(true);expect((await db.pool.query('SELECT status FROM attachment_objects WHERE id=ANY($1::uuid[])',[f.objects])).rows.every(r=>r.status==='WRITTEN')).toBe(true);expect((await db.pool.query('SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=ANY($1::uuid[])',[f.ids])).rowCount).toBe(0);expect(await retainedCounters()).toEqual(counters);
  });
  it('repairs only the exact already-deleted legacy parent without restoring it or bypassing public owner deletion',async()=>{
    const f=await deletionFixture(),retained=await deletionFixture(1);await db.pool.query("UPDATE community_posts SET moderation_state='DELETED',deleted_at=clock_timestamp(),deleted_by_user_id=$2 WHERE id=$1",[f.created.id,actor]);
    await expect(transaction(db.pool,c=>new AttachmentLifecycleLedger().deleteOwned(c,actor,f.ids[0]))).rejects.toThrow();await transaction(db.pool,c=>new AttachmentLifecycleLedger().retireCommunityParent(c,f.created.id));
    expect((await f.repo.findPostById(f.created.id))!.moderationState).toBe('DELETED');expect((await db.pool.query('SELECT state FROM attachments WHERE id=ANY($1::uuid[])',[f.ids])).rows.every(r=>r.state==='DELETED')).toBe(true);expect((await db.pool.query('SELECT state FROM attachments WHERE id=ANY($1::uuid[])',[retained.ids])).rows[0].state).toBe('READY');
  });
  it('serializes parent deletion with a concurrent attachment edit/bind without a live file under a deleted parent',async()=>{
    const f=await deletionFixture(1),addition=await ready();const result=await Promise.allSettled([f.repo.updatePost(f.created.id,{...editClock(),attachmentIds:[f.ids[0],addition],content:'Concurrent edit'}),f.repo.softDeletePost(f.created.id,actor,new Date())]);expect(result[1].status).toBe('fulfilled');
    expect((await f.repo.findPostById(f.created.id))!.moderationState).toBe('DELETED');expect((await db.pool.query('SELECT attachment_id FROM attachment_bindings WHERE community_post_id=$1 AND removed_at IS NULL',[f.created.id])).rowCount).toBe(0);expect((await db.pool.query('SELECT state FROM attachments WHERE id=$1',[f.ids[0]])).rows[0].state).toBe('DELETED');const extra=(await db.pool.query('SELECT state,first_bound_at FROM attachments WHERE id=$1',[addition])).rows[0];expect(extra.first_bound_at?extra.state==='DELETED':extra.state==='READY').toBe(true);
  });
  it('permits a previously admitted read to settle then denies every fresh authorization after committed deletion',async()=>{
    const f=await deletionFixture(1),client=await db.pool.connect();try{await client.query('BEGIN');await authorizeBoundParent(client,actor,{kind:'COMMUNITY',postId:f.created.id});const deletion=f.repo.softDeletePost(f.created.id,actor,new Date());await client.query('COMMIT');await deletion;}finally{client.release();}
    await expect(transaction(db.pool,c=>authorizeBoundParent(c,actor,{kind:'COMMUNITY',postId:f.created.id}))).rejects.toThrow();await expect(transaction(db.pool,c=>authorizeBoundParent(c,null,{kind:'COMMUNITY',postId:f.created.id}))).rejects.toThrow();
  });

});
