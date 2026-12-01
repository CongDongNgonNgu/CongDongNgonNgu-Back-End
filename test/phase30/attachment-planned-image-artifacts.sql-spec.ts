import { randomUUID, createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Pool, PoolClient } from "pg";
import { SqlHarness } from "../phase22/sql-harness";
import { transaction } from "../../src/study-groups/study-group.store";
import {
  AttachmentFinalizationLedger,
  type PlannedImageArtifacts,
} from "../../src/attachments/finalization/attachment-finalization-ledger";
import { createProcessorProof } from "../../src/attachments/finalization/processor-proof";
import { AttachmentQuotaLedger } from "../../src/attachments/attachment-quota-ledger";
import {
  AttachmentObjectLedger,
  type AttachmentPutClaim,
} from "../../src/attachments/attachment-object-ledger";
import {
  createPutSupervisionAuthority,
  createPlannedPutSupervisionIdentity,
} from "../../src/attachments/storage/put-supervision-proof";
/** Exact owned random-schema product ledger proof. Actual native/provider processing is NOT claimed. */
describe("atomic prelisted IMAGE derivative preparation", () => {
  const db = new SqlHarness(),
    ledger = new AttachmentFinalizationLedger(),
    objects = new AttachmentObjectLedger();
  let input: Buffer, output: Buffer, actor: string, language: string;
  const tx = <T>(work: (c: PoolClient) => Promise<T>) =>
    transaction(db.pool, work);
  const authorities: ReturnType<typeof createPutSupervisionAuthority>[] = [];
  beforeAll(async () => {
    await db.open();
    if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
      throw Error("unsafe schema");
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
    for (const file of files) await db.migration(file);
    input = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    output = await sharp(input).webp().toBuffer();
  }, 180000);
  afterAll(async () => db.close());
  beforeEach(async () => {
    await db.reset();
    await db.pool.query("TRUNCATE attachment_quota_counters");
    await db.pool.query(
      "INSERT INTO attachment_processing_lease(singleton) VALUES(true) ON CONFLICT(singleton) DO UPDATE SET owner=NULL,attachment_id=NULL,expires_at=NULL",
    );
    actor = randomUUID();
    await db.pool.query(
      "INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic IMAGE','ACTIVE',clock_timestamp())",
      [actor, actor + "@phase30.invalid"],
    );
    language = (
      await db.pool.query(
        "INSERT INTO languages(code,slug,native_name,english_name,vietnamese_name) VALUES('en','english','English','English','English') ON CONFLICT(code) DO UPDATE SET active=true RETURNING id",
      )
    ).rows[0].id;
  });
  afterEach(() => {
    for (const a of authorities.splice(0)) {
      if (a.state === "ISSUED") a.handle.retireUnsent();
      a.handle.release();
    }
  });
  async function fixture() {
    const id = randomUUID(),
      sourceId = randomUUID(),
      sourceAttempt = randomUUID(),
      sourceHash = createHash("sha256").update(input).digest("hex");
    await db.pool.query(
      "INSERT INTO attachments(id,uploader_id,scope,scope_id,language_id,community_post_type,community_visibility,client_upload_id,init_fingerprint,format,declared_mime,expected_bytes,display_filename,reserved_bytes,state,pending_slot_held,expires_at) VALUES($1,$2,'COMMUNITY',$3,$3,'DISCUSSION','PUBLIC',$4,$5,'IMAGE','image/png',$6,'x.png',$7,'PENDING',true,clock_timestamp()+interval '1 hour')",
      [
        id,
        actor,
        language,
        randomUUID(),
        "a".repeat(64),
        input.length,
        input.length + 4194304 + 262144,
      ],
    );
    await db.pool.query(
      "INSERT INTO attachment_objects(id,attachment_id,attempt_id,variant,sha256,byte_count,content_type,status,put_claim,put_supervision_id,put_claimed_at,put_settled_at,etag) VALUES($1,$2,$3,'source',$4,$5,'application/octet-stream','WRITTEN',$6,$7,clock_timestamp(),clock_timestamp(),'\"source\"')",
      [
        sourceId,
        id,
        sourceAttempt,
        sourceHash,
        input.length,
        randomUUID(),
        randomUUID(),
      ],
    );
    await db.pool.query(
      "UPDATE attachments SET source_object_id=$2,version=version+1 WHERE id=$1",
      [id, sourceId],
    );
    await tx((c) =>
      new AttachmentQuotaLedger().changeCapacity(c, actor, { pendingDelta: 1 }),
    );
    const fence = await tx((c) => ledger.claimProcessing(c, actor, id));
    const planned: PlannedImageArtifacts = {
        format: "IMAGE",
        attemptId: randomUUID(),
        artifacts: {
          normalized: { objectId: randomUUID(), claimId: randomUUID() },
          thumbnail: { objectId: randomUUID(), claimId: randomUUID() },
        },
      },
      supervisions = { normalized: randomUUID(), thumbnail: randomUUID() },
      proof = createProcessorProof(
        input,
        { filename: "x.png", mime: "image/png" },
        {
          format: "IMAGE",
          result: {
            normalized: output,
            thumbnail: output,
            width: 2,
            height: 2,
            thumbnailWidth: 2,
            thumbnailHeight: 2,
            peakRssBytes: 1000000,
          },
        },
        "ALLOW",
      );
    let count = 0;
    const bind = async (c: PoolClient, claim: AttachmentPutClaim) => {
      const kind = claim.manifest.locator.kind;
      if (kind !== "normalized" && kind !== "thumbnail")
        throw Error("unplanned");
      const a = createPutSupervisionAuthority(
        claim.manifest.locator,
        () => {},
        createPlannedPutSupervisionIdentity(supervisions[kind]),
      );
      authorities.push(a);
      count++;
      return objects.bindSupervision(c, claim, a.handle);
    };
    const prepare = (c: PoolClient, binder = bind) =>
      ledger.prepareArtifacts(
        c,
        actor,
        fence,
        proof,
        (claim) => binder(c, claim),
        planned,
      );
    const rows = async () =>
      (
        await db.pool.query(
          "SELECT id,variant,attempt_id,put_claim,put_supervision_id,put_uncertain,put_settled_at FROM attachment_objects WHERE attachment_id=$1 AND variant<>'source' ORDER BY variant",
          [id],
        )
      ).rows;
    return {
      id,
      sourceId,
      fence,
      planned,
      supervisions,
      bind,
      prepare,
      rows,
      bound: () => count,
    };
  }
  it("commits both exact objects/claims/supervisions together under the one planned derivative attempt", async () => {
    const f = await fixture();
    const plan = await tx(async (c) => {
      const p = await f.prepare(c);
      expect(await f.rows()).toEqual([]);
      return p;
    });
    expect(plan.claims).toHaveLength(2);
    const rows = await f.rows();
    expect(rows).toHaveLength(2);
    for (const kind of ["normalized", "thumbnail"] as const)
      expect(rows.find((r) => r.variant === kind)).toMatchObject({
        id: f.planned.artifacts[kind].objectId,
        attempt_id: f.planned.attemptId,
        put_claim: f.planned.artifacts[kind].claimId,
        put_supervision_id: f.supervisions[kind],
        put_uncertain: true,
        put_settled_at: null,
      });
    expect(f.bound()).toBe(2);
    expect(authorities.every((a) => a.state === "ISSUED")).toBe(true);
  }, 30000);
  it("rolls both objects and claims back when the second original supervision binding fails", async () => {
    const f = await fixture();
    let n = 0;
    await expect(
      tx((c) =>
        f.prepare(c, async (c, claim) => {
          if (++n === 2) throw Error("second bind denied");
          return f.bind(c, claim);
        }),
      ),
    ).rejects.toThrow("second bind denied");
    expect(n).toBe(2);
    expect(await f.rows()).toEqual([]);
    expect(
      (
        await db.pool.query(
          "SELECT state,lease_owner FROM attachments WHERE id=$1",
          [f.id],
        )
      ).rows,
    ).toEqual([{ state: "PENDING", lease_owner: f.fence.leaseOwner }]);
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM attachment_cleanup_jobs WHERE attachment_id=$1",
          [f.id],
        )
      ).rows[0].n,
    ).toBe(0);
  }, 30000);
  it("retains both committed uncertain claims and original supervision holders when actual COMMIT loses acknowledgement", async () => {
    const f = await fixture();
    let lost = false;
    const pool = {
      connect: async () => {
        const c = await db.pool.connect();
        return {
          query: async (sql: string, values?: unknown[]) => {
            const r = await c.query(sql, values);
            if (sql === "COMMIT" && !lost) {
              lost = true;
              throw Error("actual commit acknowledgement lost");
            }
            return r;
          },
          release: () => c.release(),
        };
      },
    } as unknown as Pool;
    await expect(transaction(pool, (c) => f.prepare(c))).rejects.toThrow(
      "actual commit acknowledgement lost",
    );
    expect(lost).toBe(true);
    expect(
      (await f.rows()).map((r) => [r.put_uncertain, r.put_settled_at]),
    ).toEqual([
      [true, null],
      [true, null],
    ]);
    expect(authorities).toHaveLength(2);
    expect(authorities.every((a) => a.state === "ISSUED" && !a.released)).toBe(
      true,
    );
    expect(
      (
        await db.pool.query(
          "SELECT owner FROM attachment_processing_lease WHERE singleton",
        )
      ).rows[0].owner,
    ).toBe(f.fence.leaseOwner);
  }, 30000);
  it("rolls the complete paired preparation back if the final singleton fence check fails", async () => {
    const f = await fixture();
    let n = 0;
    await expect(
      tx((c) =>
        f.prepare(c, async (c, claim) => {
          const bound = await f.bind(c, claim);
          if (++n === 2)
            await c.query(
              "UPDATE attachment_processing_lease SET owner=$1 WHERE singleton",
              [randomUUID()],
            );
          return bound;
        }),
      ),
    ).rejects.toThrow();
    expect(n).toBe(2);
    expect(await f.rows()).toEqual([]);
    expect(
      (
        await db.pool.query(
          "SELECT owner FROM attachment_processing_lease WHERE singleton",
        )
      ).rows[0].owner,
    ).toBe(f.fence.leaseOwner);
  }, 30000);
});
