import { PutObjectCommand } from "@aws-sdk/client-s3";
import { createControlledMediaSqlFixture } from "./controlled-media-finalize.fixture";
describe("controlled IMAGE original native / paired SQL finalization", () => {
  const { db, table, pipeline, sqlTrace, sqlFailures } =
    createControlledMediaSqlFixture("IMAGE");
  it("runs actual compiled IMAGE worker, five observed reads and two original PUTs to paired READY with only the source ORPHAN job", async () => {
    const f = await pipeline();
    try {
      const status = await f.service.finalize(
        {
          actorId: f.actor,
          attachmentId: f.id,
          signal: f.signal.signal,
          reauthorize: async () => {},
        },
        f.context,
      );
      expect(status.state).toBe("READY");
      const objects = (
        await db.pool.query(
          "SELECT id,variant,status,put_claim,put_supervision_id FROM attachment_objects WHERE attachment_id=$1 ORDER BY variant",
          [f.id],
        )
      ).rows;
      expect(objects).toHaveLength(3);
      for (const variant of ["normalized", "thumbnail"]) {
        const entry = (f.p.internalCleanup! as any[]).find(
          (e) => e.kind === variant.toUpperCase(),
        );
        expect(objects.find((o) => o.variant === variant)).toMatchObject({
          id: entry.objectId,
          status: "WRITTEN",
          put_claim: entry.claimId,
          put_supervision_id: entry.supervisionId,
        });
      }
      const source = (f.p.internalCleanup! as any[]).find(
          (e) => e.kind === "SOURCE",
        ),
        slot = f.p.slots.find((s) => s.key === source.jobSlotKey)!;
      expect(
        (
          await db.pool.query(
            "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([
        { id: slot.id, object_id: source.objectId, reason: "ORPHAN" },
      ]);
      expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(3);
      expect(f.calls.filter((c) => c.method === "GET")).toHaveLength(1);
      expect(f.calls.filter((c) => c.method === "HEAD")).toHaveLength(4);
      expect(
        (
          await db.pool.query(
            "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0],
      ).toEqual({ owner: null, attachment_id: null });
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
    } finally {
      await f.close();
    }
  }, 90000);
  it("rejects original native IMAGE after moderation with source-only cleanup and no fabricated derivative jobs", async () => {
    const f = await pipeline({ moderation: { review: async () => "REJECT" } });
    try {
      await expect(
        f.service.finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {},
          },
          f.context,
        ),
      ).rejects.toThrow();
      for (let i = 0; i < 30; i++) {
        if ((await f.manager.retryRetirements()).remaining === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT state,lease_owner FROM attachments WHERE id=$1",
            [f.id],
          )
        ).rows[0],
      ).toMatchObject({ state: "REJECTED", lease_owner: null });
      expect(
        (
          await db.pool.query(
            "SELECT variant FROM attachment_objects WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([{ variant: "source" }]);
      expect(
        (
          await db.pool.query(
            "SELECT object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([
        {
          object_id: (f.p.internalCleanup! as any[]).find(
            (e) => e.kind === "SOURCE",
          ).objectId,
          reason: "REJECTED",
        },
      ]);
      expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 90000);
  it.each(["PROCESSING", "ARTIFACT", "PUBLICATION"] as const)(
    "inspects both actual IMAGE artifact identities after %s COMMIT loses acknowledgement without replacement work",
    async (which) => {
      const f = await pipeline();
      let target = false,
        lost = false;
      try {
        f.setSqlHook(async (c, sql, values) => {
          if (
            !lost &&
            ((which === "PROCESSING" &&
              sql.startsWith(
                "UPDATE attachment_processing_lease SET owner=",
              )) ||
              (which === "ARTIFACT" &&
                sql.includes("UPDATE attachment_objects SET put_claim=")) ||
              (which === "PUBLICATION" &&
                sql.includes("UPDATE attachments SET state='READY'")))
          )
            target = true;
          const result = await c.query(sql, values);
          if (!lost && target && sql === "COMMIT") {
            lost = true;
            throw Error("SYNTHETIC_IMAGE_COMMIT_ACK_LOST");
          }
          return result;
        });
        await expect(
          f.service.finalize(
            {
              actorId: f.actor,
              attachmentId: f.id,
              signal: f.signal.signal,
              reauthorize: async () => {},
            },
            f.context,
          ),
        ).rejects.toThrow();
        expect(lost).toBe(true);
        const retirementDeadline = performance.now() + 30000;
        while (performance.now() < retirementDeadline) {
          if (!(await f.manager.retryRetirements()).remaining) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const remaining = (await f.manager.retryRetirements()).remaining;
        if (remaining)
          throw Error(
            "IMAGE_RETIREMENT_PENDING " +
              JSON.stringify({
                failures: sqlFailures,
                lastStatements: sqlTrace,
              }),
          );
        expect(
          (
            await db.pool.query(
              "SELECT state,lease_owner FROM attachments WHERE id=$1",
              [f.id],
            )
          ).rows[0],
        ).toEqual({
          state: which === "PUBLICATION" ? "READY" : "REJECTED",
          lease_owner: null,
        });
        const entries = f.p.internalCleanup! as any[],
          jobs = (
            await db.pool.query(
              "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
              [f.id],
            )
          ).rows;
        const expected = entries
          .filter((e) => which === "ARTIFACT" || e.kind === "SOURCE")
          .map((e) => ({
            id: f.p.slots.find((s) => s.key === e.jobSlotKey)!.id,
            object_id: e.objectId,
            reason: which === "PUBLICATION" ? "ORPHAN" : "REJECTED",
          }))
          .sort((a, b) => a.object_id.localeCompare(b.object_id));
        expect(jobs).toEqual(expected);
        expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(
          which === "PUBLICATION" ? 3 : 1,
        );
        if (which === "PROCESSING")
          expect(
            f.calls.filter((c) => c.method === "HEAD" || c.method === "GET"),
          ).toHaveLength(0);
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
      } finally {
        await f.close();
      }
    },
    90000,
  );
  it("rolls back both IMAGE objects after the second original supervision binding fails and creates no derivative cleanup jobs", async () => {
    const f = await pipeline();
    let bindings = 0;
    try {
      f.setSqlHook(async (c, sql, values) => {
        if (
          sql.startsWith("UPDATE attachment_objects SET put_supervision_id=") &&
          ++bindings === 2
        )
          throw Error("SYNTHETIC_SECOND_IMAGE_BINDING");
        return c.query(sql, values);
      });
      await expect(
        f.service.finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {},
          },
          f.context,
        ),
      ).rejects.toThrow();
      expect(bindings).toBe(2);
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT variant FROM attachment_objects WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([{ variant: "source" }]);
      expect(
        (
          await db.pool.query(
            "SELECT reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([{ reason: "REJECTED" }]);
      expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 90000);
  it("retains the original IMAGE owner while the second PUT is STARTED, then settles both exact derivative jobs after its actual rejection", async () => {
    const f = await pipeline();
    let release!: () => void, entered!: () => void;
    const pending = new Promise<void>((r) => (release = r)),
      started = new Promise<void>((r) => (entered = r));
    let puts = 0;
    f.setSendHook(async (command) => {
      if (command instanceof PutObjectCommand && ++puts === 2) {
        entered();
        await pending;
        throw Error("SYNTHETIC_SECOND_DERIVATIVE_FAILURE");
      }
    });
    try {
      const outcome = f.service
        .finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {},
          },
          f.context,
        )
        .then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error }),
        );
      await started;
      f.signal.abort();
      const bounded = await Promise.race([
        outcome,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(Error("IMAGE_ABORT_NOT_BOUNDED")),
            5000,
          );
          timer.unref?.();
        }),
      ]);
      expect(bounded.error).toBeDefined();
      expect((await f.manager.retryRetirements()).remaining).toBe(1);
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([]);
      const owner = f.p.slots.find((s) => s.role === "PROCESSING_OWNER")!.id;
      expect(
        (
          await db.pool.query(
            "SELECT owner FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0],
      ).toEqual({ owner });
      release();
      const deadline = performance.now() + 30000;
      while (performance.now() < deadline) {
        if (!(await f.manager.retryRetirements()).remaining) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
            [f.id],
          )
        ).rows.map((o) => o.object_id),
      ).toEqual((f.p.internalCleanup! as any[]).map((e) => e.objectId).sort());
      expect(
        (
          await db.pool.query(
            "SELECT state,lease_owner FROM attachments WHERE id=$1",
            [f.id],
          )
        ).rows[0],
      ).toEqual({ state: "REJECTED", lease_owner: null });
    } finally {
      release();
      await f.close();
    }
  }, 90000);
});

import { defineControlledVideoSqlProofs } from "./controlled-video-finalize.proofs";
defineControlledVideoSqlProofs();
