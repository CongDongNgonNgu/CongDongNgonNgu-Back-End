import type {SqlClient} from '../../common/sql.port';
import { AttachmentLifecycleLedger } from "./attachment-lifecycle-ledger";
import { PostgresCommunityRepository } from "../../community/postgres-community.repository";
const actor = "11111111-1111-4111-8111-111111111111",
  post = "22222222-2222-4222-8222-222222222222",
  language = "33333333-3333-4333-8333-333333333333",
  admin = "44444444-4444-4444-8444-444444444444",
  ids = [
    "55555555-5555-4555-8555-555555555555",
    "66666666-6666-4666-8666-666666666666",
  ];
function fixture(state = "ACTIVE", foreign = false, failAllocation = false) {
  const statements: string[] = [],
    jobs: string[] = [],
    rows = ids.map((id) => ({
      id,
      uploader_id: actor,
      scope: "COMMUNITY",
      scope_id: language,
      state: "READY",
      first_bound_at: new Date(),
      pending_slot_held: false,
      upload_slot_held: false,
      lease_owner: null,
      reserved_bytes: "65541",
      expires_at: new Date(2000000000000),
    })),
    bindings = ids.map((id) => ({
      attachment_id: id,
      uploader_id: actor,
      scope: "COMMUNITY",
      scope_id: language,
      community_post_id: foreign
        ? "77777777-7777-4777-8777-777777777777"
        : post,
      group_text_id: null,
      direct_message_id: null,
      removed_at: null,
    }));
  const parent = {
    id: post,
    author_user_id: actor,
    target_language_id: language,
    moderation_state: state,
    target_language_code: "en",
    post_type: "DISCUSSION",
    content: "synthetic",
    visibility: "PRIVATE",
    created_at: new Date(),
    updated_at: new Date(),
  };
  const query = jest.fn(async (sql: string, params?: any[]) => {
    statements.push(sql);
    let selected: any[] = [];
    if (
      sql.startsWith(
        "SELECT author_user_id,target_language_id FROM community_posts",
      )
    )
      selected = [parent];
    else if (
      sql.startsWith("SELECT id FROM users") ||
      sql.startsWith("SELECT id FROM languages")
    )
      selected = [{ id: params![0] }];
    else if (
      sql.startsWith(
        "SELECT id,author_user_id,target_language_id,moderation_state FROM community_posts",
      )
    )
      selected = [parent];
    else if (sql.includes("FROM attachment_bindings WHERE community_post_id="))
      selected = bindings.filter((b) => b.removed_at === null);
    else if (sql.includes("FROM attachments WHERE id=ANY")) selected = rows;
    else if (sql.includes("FROM attachment_bindings WHERE attachment_id=ANY"))
      selected = bindings;
    else if (sql.startsWith("UPDATE attachments SET state=")) {
      rows.find((r) => r.id === params![0])!.state = "DELETED";
    } else if (sql.startsWith("UPDATE attachment_bindings SET removed_at")) {
      bindings.find((b) => b.attachment_id === params![0])!.removed_at =
        new Date() as any;
    } else if (sql.startsWith("SELECT state FROM attachments"))
      selected = rows.filter((r) => r.id === params![0]);
    else if (sql.startsWith("SELECT id,status FROM attachment_objects"))
      selected = [{ id: params![0], status: "WRITTEN" }];
    else if (sql.startsWith("INSERT INTO attachment_cleanup_jobs")) {
      if (failAllocation) throw Error("SYNTHETIC_ALLOCATION_FAILURE");
      jobs.push(params![1]);
    } else if (sql.includes("WITH deleted AS")) {
      parent.moderation_state = "DELETED";
      selected = [parent];
    } else if (sql.includes("SELECT p.*, l.code")) selected = [parent];
    return { rows: selected, rowCount: selected.length || 1 };
  });
  const release = jest.fn(),
    client = { query, release },
    pool = {
      query: jest.fn(() => {
        throw Error("OUTSIDE_TRANSACTION");
      }),
      connect: jest.fn(async () => client),
    };
  return { statements, jobs, rows, bindings, parent, client, pool };
}
it.each(["ACTIVE", "HIDDEN", "DELETED"])(
  "retires exactly sorted Community files for %s parent without releasing retention/capacity",
  async (state) => {
    const f = fixture(state),
      expiry = f.rows.map((r) => r.expires_at);
    await (new AttachmentLifecycleLedger() as any).retireCommunityParent(
      f.client,
      post,
    );
    expect(f.rows.every((r) => r.state === "DELETED")).toBe(true);
    expect(f.bindings.every((b) => b.removed_at !== null)).toBe(true);
    expect(f.jobs).toEqual(ids);
    expect(f.rows.map((r) => r.expires_at)).toEqual(expiry);
    expect(f.statements.join(" ")).not.toMatch(
      /DELETE FROM|attachment_quota|physical_cleanup_at=|\bexpires_at=/,
    );
    const all = f.statements.findIndex((s) =>
        s.includes("FROM attachments WHERE id=ANY"),
      ),
      objects = f.statements.findIndex((s) =>
        s.startsWith("SELECT id,status FROM attachment_objects"),
      );
    expect(all).toBeLessThan(objects);
  },
);
it("rejects a foreign-parent binding before any lifecycle mutation", async () => {
  const f = fixture("ACTIVE", true);
  await expect(
    (new AttachmentLifecycleLedger() as any).retireCommunityParent(
      f.client,
      post,
    ),
  ).rejects.toThrow();
  expect(f.jobs).toEqual([]);
  expect(f.rows.every((r) => r.state === "READY")).toBe(true);
});
it("repository deletion uses the same original transaction and canonical lifecycle before marking even admin-hidden parent deleted", async () => {
  const f = fixture("HIDDEN");
  const result = await new PostgresCommunityRepository(
    f.pool as any,
  ).softDeletePost(post, admin, new Date());
  expect(result!.moderationState).toBe("DELETED");
  expect(f.jobs).toEqual(ids);
  expect(f.pool.query).not.toHaveBeenCalled();
  expect(f.statements[0]).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
  expect(f.statements.at(-1)).toBe("COMMIT");
  expect(
    f.statements.findIndex((s) => s.includes("WITH deleted AS")),
  ).toBeGreaterThan(
    f.statements.findIndex((s) =>
      s.startsWith("INSERT INTO attachment_cleanup_jobs"),
    ),
  );
  expect(f.client.release).toHaveBeenCalledTimes(1);
});
it("cleanup allocation failure rejects parent deletion and rolls the whole original transaction back", async () => {
  const f = fixture("ACTIVE", false, true);
  await expect(
    new PostgresCommunityRepository(f.pool as any).softDeletePost(
      post,
      actor,
      new Date(),
    ),
  ).rejects.toThrow("SYNTHETIC_ALLOCATION_FAILURE");
  expect(f.parent.moderation_state).toBe("ACTIVE");
  expect(f.statements.at(-1)).toBe("ROLLBACK");
  expect(f.statements.some((s) => s.includes("WITH deleted AS"))).toBe(false);
  expect(f.client.release).toHaveBeenCalledTimes(1);
});

it("legacy deleted attachment retirement removes only the surviving binding and does not retombstone or renew it", async () => {
  const f = fixture("DELETED");
  f.rows.forEach((r) => (r.state = "DELETED"));
  await new AttachmentLifecycleLedger().retireCommunityParent(f.client as unknown as SqlClient, post);
  expect(f.jobs).toEqual(ids);
  expect(
    f.statements.some((s) => s.startsWith("UPDATE attachments SET state=")),
  ).toBe(false);
  expect(f.bindings.every((b) => b.removed_at !== null)).toBe(true);
});
it("repeated exact retirement is inert after the original binding tombstones", async () => {
  const f = fixture();
  await new AttachmentLifecycleLedger().retireCommunityParent(f.client as unknown as SqlClient, post);
  const jobs = [...f.jobs],
    updates = f.statements.filter((s) => s.startsWith("UPDATE ")).length;
  await new AttachmentLifecycleLedger().retireCommunityParent(f.client as unknown as SqlClient, post);
  expect(f.jobs).toEqual(jobs);
  expect(f.statements.filter((s) => s.startsWith("UPDATE ")).length).toBe(
    updates,
  );
});

it('rejects a cross-language row and binding before any mutation under the wrong domain lock',async()=>{const f=fixture(),foreign='77777777-7777-4777-8777-777777777777';f.rows[0].scope_id=foreign;f.bindings[0].scope_id=foreign;await expect(new AttachmentLifecycleLedger().retireCommunityParent(f.client as unknown as SqlClient,post)).rejects.toThrow();expect(f.jobs).toEqual([]);expect(f.rows.every(r=>r.state==='READY')).toBe(true);});
