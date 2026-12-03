import { PutObjectCommand } from "@aws-sdk/client-s3";
import { SessionFailure } from "../../src/auth/session/session.service";
import { createControlledMediaSqlFixture } from "./controlled-media-finalize.fixture";

/** Actual owned PostgreSQL + consumer/adapter; WholeJob/resource boundary is explicitly mocked. */
export function defineControlledVideoSqlProofs() {
  describe("controlled VIDEO SQL consumer (module-mocked WholeJob, no native acceptance)", () => {
    const { db, table, pipeline } = createControlledMediaSqlFixture("VIDEO");
    type Fixture = Awaited<ReturnType<typeof pipeline>>;
    const revokedRuns = new Set<string>();
    const request = (
      f: Fixture,
      reauthorize: () => Promise<void> = async () => {},
    ) => ({
      actorId: f.actor,
      attachmentId: f.id,
      signal: f.signal.signal,
      reauthorize,
    });
    async function drain(f: Fixture) {
      const end = performance.now() + 10000;
      while (
        (await f.manager.retryRetirements()).remaining &&
        performance.now() < end
      )
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
    }
    async function noCleanup(f: Fixture) {
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([]);
    }
    it("publishes only the two exact planned objects after 22 fresh gates, releases row locks before callbacks return, and reads status without slots or processing", async () => {
      let f!: Fixture;
      const unlocked: number[] = [];
      f = await pipeline({
        status: true,
        video: {
          afterGate: async (gate) => {
            const c = await db.pool.connect();
            try {
              await c.query("BEGIN");
              await c.query("SET LOCAL lock_timeout='300ms'");
              await c.query(
                `SELECT run_id FROM ${table("runs")} WHERE run_id=$1 FOR UPDATE NOWAIT`,
                [f.p.runId],
              );
              await c.query(
                `SELECT run_id FROM ${table("activation_controls")} WHERE run_id=$1 FOR UPDATE NOWAIT`,
                [f.p.runId],
              );
              await c.query(
                "SELECT id FROM attachments WHERE id=$1 FOR UPDATE NOWAIT",
                [f.id],
              );
              await c.query(
                "SELECT singleton FROM attachment_processing_lease WHERE singleton FOR UPDATE NOWAIT",
              );
              for (const name of [
                "request_attempts",
                "bound_operations",
                "slots",
                "internal_cleanup_entries",
              ])
                await c.query(
                  `SELECT run_id FROM ${table(name)} WHERE run_id=$1 FOR UPDATE NOWAIT`,
                  [f.p.runId],
                );
              unlocked.push(gate.index);
            } finally {
              await c.query("ROLLBACK");
              c.release();
            }
          },
        },
      });
      try {
        const ordinary = jest.fn(() => {
          throw Error("ORDINARY_VIDEO_FORBIDDEN");
        });
        Object.defineProperty(f.processor, "process", { value: ordinary });
        expect((await f.service.finalize(request(f), f.context)).state).toBe(
          "READY",
        );
        expect(ordinary).not.toHaveBeenCalled();
        expect(unlocked).toEqual(Array.from({ length: 22 }, (_, i) => i));
        expect(f.video!.gates.map((g) => g.phase)).toEqual([
          "WORKER_BROKER",
          "WORKER",
          ...Array.from({ length: 10 }, () => [
            "NATIVE_BROKER",
            "NATIVE_COMMAND",
          ]).flat(),
        ]);
        for (let sequence = 0; sequence < 10; sequence++) {
          const [broker, command] = f.video!.gates.slice(
            2 + sequence * 2,
            4 + sequence * 2,
          );
          expect(broker.ticket).toBe(command.ticket);
          expect(broker.request).toBe(command.request);
          expect(broker.request).toMatchObject({
            sequence,
            nonce: "a".repeat(64),
          });
        }
        const objects = (
          await db.pool.query(
            "SELECT id,variant,status,put_claim,put_supervision_id FROM attachment_objects WHERE attachment_id=$1",
            [f.id],
          )
        ).rows;
        expect(objects).toHaveLength(3);
        for (const variant of ["normalized", "thumbnail"]) {
          const planned = (f.p.internalCleanup! as any[]).find(
            (e) => e.kind === variant.toUpperCase(),
          );
          expect(objects.find((o) => o.variant === variant)).toMatchObject({
            id: planned.objectId,
            status: "WRITTEN",
            put_claim: planned.claimId,
            put_supervision_id: planned.supervisionId,
          });
        }
        expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(3);
        expect(f.calls.filter((c) => c.method === "GET")).toHaveLength(1);
        expect(f.calls.filter((c) => c.method === "HEAD")).toHaveLength(4);
        const producer = (
          await db.pool.query(
            `SELECT slot_count,processing_attempts FROM ${table("bound_operations")} WHERE run_id=$1 AND finalization_mode='PRODUCER'`,
            [f.p.runId],
          )
        ).rows;
        expect(producer).toEqual([{ slot_count: 8, processing_attempts: 1 }]);
        const before = f.calls.length;
        const status = f.status!.issue(
          await f.bindFinalizer(),
          { actorId: f.actor, sessionId: f.sessionId },
          f.signal.signal,
        );
        expect((await f.service.finalize(request(f), status)).state).toBe(
          "READY",
        );
        expect(f.calls).toHaveLength(before);
        expect(f.video!.gates).toHaveLength(22);
        expect(
          (
            await db.pool.query(
              `SELECT slot_count,processing_attempts FROM ${table("bound_operations")} WHERE run_id=$1 AND finalization_mode='STATUS_ONLY'`,
              [f.p.runId],
            )
          ).rows,
        ).toEqual([{ slot_count: 0, processing_attempts: 0 }]);
        const source = (f.p.internalCleanup! as any[]).find(
          (e) => e.kind === "SOURCE",
        );
        expect(
          (
            await db.pool.query(
              "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
              [f.id],
            )
          ).rows,
        ).toEqual([
          {
            id: f.p.slots.find((s) => s.key === source.jobSlotKey)!.id,
            object_id: source.objectId,
            reason: "ORPHAN",
          },
        ]);
        await drain(f);
      } finally {
        await f.close();
      }
    }, 90000);

    it.each(Array.from({ length: 22 }, (_, i) => i))(
      "rejects a committed run revocation at original gate %i before any successor or derivative PUT",
      async (index) => {
        let f!: Fixture;
        f = await pipeline({
          video: {
            beforeGate: async (gate) => {
              if (gate.index === index) {
                expect(revokedRuns.has(f.p.runId)).toBe(false);
                revokedRuns.add(f.p.runId);
                expect(
                  (
                    await db.pool.query(
                      `UPDATE ${table("runs")} SET state='CLOSED' WHERE run_id=$1 RETURNING state`,
                      [f.p.runId],
                    )
                  ).rows,
                ).toEqual([{ state: "CLOSED" }]);
              }
            },
          },
        });
        try {
          await expect(
            f.service.finalize(request(f), f.context),
          ).rejects.toThrow();
          expect(f.video!.gates).toHaveLength(index + 1);
          expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
          expect(
            (
              await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
                f.id,
              ])
            ).rows[0].state,
          ).not.toBe("READY");
          await drain(f);
        } finally {
          await f.close();
        }
      },
      90000,
    );

    it.each([0, 1, 2, 3, 20, 21])(
      "reauthorizes the actor/session at original gate %i and rejects its revocation",
      async (index) => {
        let revoked = false;
        const f = await pipeline({
          video: {
            beforeGate: async (gate) => {
              if (gate.index === index) revoked = true;
            },
          },
        });
        try {
          await expect(
            f.service.finalize(
              request(f, async () => {
                if (revoked) throw new SessionFailure("AUTH_SESSION_EXPIRED");
              }),
              f.context,
            ),
          ).rejects.toThrow();
          expect(f.video!.gates).toHaveLength(index + 1);
          expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
          await drain(f);
        } finally {
          await f.close();
        }
      },
      90000,
    );

    it("retains processing ownership after foreground abort until original job closure is actually observed", async () => {
      let entered!: () => void;
      const reached = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const f = await pipeline({
        video: {
          holdOriginal: true,
          afterGate: async (gate) => {
            if (gate.index === 21) entered();
          },
        },
      });
      try {
        const outcome = f.service.finalize(request(f), f.context).then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error }),
        );
        await reached;
        f.signal.abort();
        expect((await outcome).error).toBeDefined();
        expect((await f.manager.retryRetirements()).remaining).toBe(1);
        await noCleanup(f);
        const owner = f.p.slots.find((s) => s.role === "PROCESSING_OWNER")!.id;
        expect(
          (
            await db.pool.query(
              "SELECT owner FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner });
        f.video!.releaseOriginal();
        await drain(f);
        expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
      } finally {
        f.video!.releaseOriginal();
        await f.close();
      }
    }, 90000);

    it("retains exact derivative claims while the second original provider PUT is pending, then creates only the three prelisted cleanup jobs", async () => {
      const f = await pipeline();
      let release!: () => void,
        entered!: () => void,
        puts = 0;
      const pending = new Promise<void>((resolve) => {
          release = resolve;
        }),
        reached = new Promise<void>((resolve) => {
          entered = resolve;
        });
      f.setSendHook(async (command) => {
        if (command instanceof PutObjectCommand && ++puts === 2) {
          entered();
          await pending;
          throw Error("SYNTHETIC_SECOND_DERIVATIVE_FAILURE");
        }
      });
      try {
        const outcome = f.service.finalize(request(f), f.context).then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error }),
        );
        await reached;
        f.signal.abort();
        expect((await outcome).error).toBeDefined();
        expect((await f.manager.retryRetirements()).remaining).toBe(1);
        await noCleanup(f);
        release();
        await drain(f);
        expect(
          (
            await db.pool.query(
              "SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
              [f.id],
            )
          ).rows.map((o) => o.object_id),
        ).toEqual(
          (f.p.internalCleanup! as any[]).map((e) => e.objectId).sort(),
        );
      } finally {
        release();
        await f.close();
      }
    }, 90000);
  });
}
