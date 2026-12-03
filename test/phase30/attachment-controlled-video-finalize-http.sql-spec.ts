import request from "supertest";
import type { Response } from "express";
import {
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";

/** Real Nest HTTP and owned PostgreSQL; mocked WholeJob and synthetic provider, no native/TEST acceptance. */
describe("controlled VIDEO native HTTP consumer with mocked WholeJob", () => {
  const { db, table, fixture, upload, finalizeUrl, finalizeCall } =
    createControlledMediaHttpSqlFixture("VIDEO");
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  async function drain(f: Fixture) {
    const until = performance.now() + 10000;
    while (
      (await f.finalizations.retryRetirements()).remaining &&
      performance.now() < until
    )
      await new Promise((r) => setTimeout(r, 20));
    expect((await f.finalizations.retryRetirements()).remaining).toBe(0);
  }
  const puts = (f: Fixture) =>
    f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand);

  it("publishes exact VIDEO derivatives after 22 fresh gates, eight burned producer slots and three cleanup declarations; STATUS has zero allocation and processing", async () => {
    let f!: Fixture;
    const unlocked: number[] = [];
    f = await fixture(false, {
      statusAttempts: 1,
      video: {
        afterGate: async (gate) => {
          const c = await db.pool.connect();
          try {
            await c.query("BEGIN");
            await c.query("SET LOCAL lock_timeout='300ms'");
            await c.query(
              `SELECT run_id FROM ${table("runs")} WHERE run_id=$1 FOR UPDATE NOWAIT`,
              [f.runId],
            );
            await c.query(
              "SELECT id FROM attachments WHERE id=$1 FOR UPDATE NOWAIT",
              [f.attachmentId],
            );
            await c.query(
              "SELECT singleton FROM attachment_processing_lease WHERE singleton FOR UPDATE NOWAIT",
            );
            for (const name of [
              "activation_controls",
              "request_attempts",
              "bound_operations",
              "slots",
              "internal_cleanup_entries",
            ])
              await c.query(
                `SELECT run_id FROM ${table(name)} WHERE run_id=$1 FOR UPDATE NOWAIT`,
                [f.runId],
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
      await upload(f);
      const ready = await finalizeCall(f).expect(200);
      expect(ready.body.data).toMatchObject({
        state: "READY",
        format: "VIDEO",
      });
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
      expect(
        (
          await db.pool.query(
            `SELECT slot_count,processing_attempts FROM ${table("bound_operations")} WHERE run_id=$1 AND finalization_mode='PRODUCER'`,
            [f.runId],
          )
        ).rows,
      ).toEqual([{ slot_count: 8, processing_attempts: 1 }]);
      expect(
        (
          await db.pool.query(
            `SELECT s.state FROM ${table("slots")} s JOIN ${table("bound_operations")} b ON b.run_id=s.run_id AND b.operation_key=s.operation_key WHERE b.run_id=$1 AND b.finalization_mode='PRODUCER'`,
            [f.runId],
          )
        ).rows,
      ).toEqual(Array.from({ length: 8 }, () => ({ state: "BURNED" })));
      expect(f.prepared.internalCleanup).toHaveLength(3);
      const objects = (
        await db.pool.query(
          "SELECT id,variant,status FROM attachment_objects WHERE attachment_id=$1",
          [f.attachmentId],
        )
      ).rows;
      expect(objects).toEqual(
        expect.arrayContaining([
          {
            id: f.normalized.objectId,
            variant: "normalized",
            status: "WRITTEN",
          },
          { id: f.thumbnail.objectId, variant: "thumbnail", status: "WRITTEN" },
        ]),
      );
      expect(puts(f)).toHaveLength(3);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof HeadObjectCommand),
      ).toHaveLength(4);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(1);
      const count = f.send.mock.calls.length,
        jobs = (await f.state()).jobs;
      expect((await finalizeCall(f).expect(200)).body.data).toMatchObject({
        state: "READY",
        format: "VIDEO",
      });
      expect(f.send.mock.calls).toHaveLength(count);
      expect(f.video!.gates).toHaveLength(22);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect((await f.state()).jobs).toEqual(jobs);
      expect(
        (
          await db.pool.query(
            `SELECT slot_count,processing_attempts FROM ${table("bound_operations")} WHERE run_id=$1 AND finalization_mode='STATUS_ONLY'`,
            [f.runId],
          )
        ).rows,
      ).toEqual([{ slot_count: 0, processing_attempts: 0 }]);
      await drain(f);
    } finally {
      await f.close();
    }
  }, 120000);

  it.each([0, 1, 2, 3, 20, 21])(
    "rechecks committed run revocation at HTTP producer gate %i before any successor or derivative PUT",
    async (index) => {
      let f!: Fixture;
      f = await fixture(false, {
        video: {
          beforeGate: async (gate) => {
            if (gate.index === index)
              await db.pool.query(
                `UPDATE ${table("runs")} SET state='CLOSED' WHERE run_id=$1`,
                [f.runId],
              );
          },
        },
      });
      try {
        await upload(f);
        expect((await finalizeCall(f)).status).toBeGreaterThanOrEqual(400);
        expect(f.video!.gates).toHaveLength(index + 1);
        expect(puts(f)).toHaveLength(1);
        expect(
          (
            await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
              f.attachmentId,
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

  it("rejects VIDEO at the cold ordinary runtime and starts no controlled job or provider read", async () => {
    const f = await fixture(true);
    try {
      await upload(f);
      const count = f.send.mock.calls.length;
      await finalizeCall(f).expect(503);
      expect(f.send.mock.calls).toHaveLength(count);
      expect(f.video!.gates).toEqual([]);
      expect((await f.state()).jobs).toEqual([]);
    } finally {
      await f.close();
    }
  }, 90000);

  it.each(["token", "query", "header"])(
    "denies %s mismatch before binding a VIDEO producer",
    async (mode) => {
      const f = await fixture();
      try {
        await upload(f);
        const count = f.send.mock.calls.length;
        let call = request(f.app.getHttpServer())
          .post(finalizeUrl(f) + (mode === "query" ? "?unexpected=1" : ""))
          .set(
            "Authorization",
            mode === "token"
              ? "Bearer invalid"
              : "Bearer " + f.credentials.accessToken,
          );
        if (mode === "header")
          call = call
            .set("Content-Type", "application/octet-stream")
            .send("unexpected");
        const response = await call;
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(f.issue).not.toHaveBeenCalled();
        expect(f.video!.gates).toEqual([]);
        expect(f.send.mock.calls).toHaveLength(count);
        expect((await f.state()).jobs).toEqual([]);
      } finally {
        await f.close();
      }
    },
    90000,
  );

  it("rechecks current session for VIDEO STATUS without provider calls or a second job", async () => {
    const f = await fixture(false, { statusAttempts: 1 });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      const count = f.send.mock.calls.length;
      await f.sessions.logout(f.credentials.sessionId, {
        append: () => {},
      } as unknown as Response);
      await finalizeCall(f).expect(401);
      expect(f.send.mock.calls).toHaveLength(count);
      expect(f.video!.gates).toHaveLength(22);
      expect(f.issue).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  }, 120000);

  it("rechecks current domain authorization at the final command gate before derivative publication", async () => {
    let f!: Fixture;
    f = await fixture(false, {
      video: {
        beforeGate: async (gate) => {
          if (gate.index === 21)
            await db.pool.query(
              "UPDATE languages SET active=false WHERE id=$1",
              [f.language],
            );
        },
      },
    });
    try {
      await upload(f);
      expect((await finalizeCall(f)).status).toBeGreaterThanOrEqual(400);
      expect(f.video!.gates).toHaveLength(22);
      expect(puts(f)).toHaveLength(1);
      await drain(f);
    } finally {
      await db.pool.query("UPDATE languages SET active=true WHERE id=$1", [
        f.language,
      ]);
      await f.close();
    }
  }, 90000);

  it("retains original custody after HTTP abort while the second derivative PUT is unknown, then retires only the three declared objects", async () => {
    let enter!: () => void,
      release!: () => void,
      putsSeen = 0;
    const reached = new Promise<void>((r) => (enter = r)),
      pending = new Promise<void>((r) => (release = r));
    const f = await fixture(false, {
      beforeSend: async (command) => {
        if (command instanceof PutObjectCommand && ++putsSeen === 3) {
          enter();
          await pending;
          throw Error("SYNTHETIC_LATE_SECOND_DERIVATIVE_PUT");
        }
      },
    });
    try {
      await upload(f);
      const call = finalizeCall(f),
        outcome = call.then(
          () => undefined,
          () => undefined,
        );
      await reached;
      call.abort();
      await outcome;
      // The server must observe response close before retirement can be inspected.
      const until = performance.now() + 5000;
      while (
        !(await f.finalizations.retryRetirements()).remaining &&
        performance.now() < until
      )
        await new Promise((r) => setTimeout(r, 20));
      expect((await f.finalizations.retryRetirements()).remaining).toBe(1);
      expect((await f.state()).jobs).toEqual([]);
      release();
      await drain(f);
      expect(
        (
          await db.pool.query(
            "SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
            [f.attachmentId],
          )
        ).rows.map((o) => o.object_id),
      ).toEqual(f.prepared.internalCleanup!.map((e) => e.objectId).sort());
      expect(
        (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.attachmentId,
          ])
        ).rows[0].state,
      ).not.toBe("READY");
    } finally {
      release();
      await f.close();
    }
  }, 120000);
});
