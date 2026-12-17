import request from "supertest";
import {
  HeadObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import type { Response } from "express";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";
/** Actual owned PG+Nest/controller/native session/services/original compiled IMAGE worker.
 * Synthetic Jest identity+operator receipt+SDK transport ONLY: not clean deployment boot,
 * actual provider, Nest resource/headroom, restart recovery or seven-day TEST acceptance. */
describe("native diagnostic service authority with all public capabilities false", () => {
  const { db, table, fixture, upload, finalizeCall } =
    createControlledMediaHttpSqlFixture("IMAGE");
  const off = { enabled: false, image: false, video: false, text: false };
  const rejectedUpload = (f: Awaited<ReturnType<typeof fixture>>) =>
    request(f.app.getHttpServer())
      .put(f.url)
      .set("Authorization", "Bearer " + f.credentials.accessToken)
      .set("Content-Type", "image/png")
      .send(f.payload);
  const opt = {
    diagnosticAuthority: { mode: "ORIGINAL" as const },
    statusAttempts: 1,
  };
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  async function reached(entered: Promise<void>, foreground: Promise<unknown>) {
    await Promise.race([
      entered,
      foreground.then(() => {
        throw Error("ORIGINAL_HEAD_NOT_REACHED");
      }),
    ]);
  }
  async function row(f: Awaited<ReturnType<typeof fixture>>) {
    return (
      await db.pool.query(
        "SELECT state,lease_owner,source_object_id,normalized_object_id,thumbnail_object_id,pending_slot_held FROM attachments WHERE id=$1",
        [f.attachmentId],
      )
    ).rows[0];
  }
  async function drained(f: Awaited<ReturnType<typeof fixture>>) {
    const deadline = performance.now() + 30000;
    let last = 1;
    while (performance.now() < deadline) {
      last = (await f.finalizations.retryRetirements()).remaining;
      if (last === 0) return;
      await new Promise<void>((r) => setTimeout(r, 25));
    }
    throw Error("ORIGINAL_RETIREMENT_RETAINED " + last);
  }
  async function initiate(f: Awaited<ReturnType<typeof fixture>>) {
    const r = await f.initiate().expect(201);
    expect(r.body.data.id).toBe(f.attachmentId);
    expect(f.capabilities).toEqual(off);
    expect(f.config.get("attachments")).toEqual(off);
    return r;
  }
  it("uses exact original boot for native INITIATE?UPLOAD?IMAGE READY?STATUS without any true setup flags", async () => {
    const f = await fixture(false, opt);
    try {
      expect(
        await db.pool
          .query("SELECT id FROM attachments WHERE id=$1", [f.attachmentId])
          .then((r) => r.rowCount),
      ).toBe(0);
      expect(f.boot!.state).toBe("ACTIVE");
      const control = (
        await db.pool.query(
          "SELECT r.boot_id,c.boot_id control_boot,c.state FROM " +
            table("runs") +
            " r JOIN " +
            table("activation_controls") +
            " c USING(run_id) WHERE r.run_id=$1",
          [f.runId],
        )
      ).rows[0];
      expect(control).toMatchObject({
        state: "CONSUMED",
        boot_id: f.boot!.identity()!.bootId,
        control_boot: f.boot!.identity()!.bootId,
      });
      await initiate(f);
      await upload(f);
      expect((await row(f)).state).toBe("PENDING");
      const ready = await finalizeCall(f).expect(200);
      expect(ready.body.data.state).toBe("READY");
      expect(await row(f)).toMatchObject({
        source_object_id: f.source.objectId,
        normalized_object_id: f.normalized.objectId,
        thumbnail_object_id: f.thumbnail.objectId,
        lease_owner: null,
        pending_slot_held: false,
      });
      const calls = f.send.mock.calls.length,
        jobs = (await f.state()).jobs;
      const status = await finalizeCall(f).expect(200);
      expect(status.body.data.state).toBe("READY");
      expect(f.send.mock.calls).toHaveLength(calls);
      expect((await f.state()).jobs).toEqual(jobs);
      expect(jobs).toEqual([{ id: f.job }]);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(3);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof HeadObjectCommand),
      ).toHaveLength(4);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(1);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 4,
        ingressBytes: 102400 + f.payload.length,
        processingAttempts: 1,
      });
      const rates = (
        await db.pool.query(
          "SELECT action,sum(used)::int total FROM attachment_quota_counters WHERE kind='ACTOR' AND subject=$1 AND action IN ('initiate','upload_attempt','ingress') GROUP BY action ORDER BY action",
          [f.user.id],
        )
      ).rows;
      expect(rates).toEqual([
        { action: "ingress", total: f.payload.length },
        { action: "initiate", total: 1 },
        { action: "upload_attempt", total: 1 },
      ]);
      expect(f.capabilities).toEqual(off);
    } finally {
      await f.close();
    }
  }, 180000);
  it("a structural copy of original authority denies upload before any SDK call while native initiation remains genuine", async () => {
    const f = await fixture(false, {
      ...opt,
      diagnosticAuthority: { mode: "COPIED" },
    });
    try {
      await initiate(f);
      const calls = f.send.mock.calls.length;
      const result = await rejectedUpload(f).expect(503);
      expect(result.body.success).toBe(false);
      expect(f.send.mock.calls).toHaveLength(calls);
      expect(await row(f)).toMatchObject({
        state: "TEMPORARY",
        lease_owner: null,
        source_object_id: null,
      });
      expect((await f.state()).jobs).toEqual([]);
      expect((await f.state()).counters.authenticatedRequests).toBe(2);
    } finally {
      await f.close();
    }
  }, 120000);
  it("a separately constructed genuine source manager cannot adopt the original bound context", async () => {
    const f = await fixture(false, {
      ...opt,
      diagnosticAuthority: { mode: "FOREIGN_MANAGER" },
    });
    try {
      await initiate(f);
      await rejectedUpload(f).expect(503);
      expect(f.send.mock.calls).toHaveLength(0);
      expect(await row(f)).toMatchObject({
        state: "TEMPORARY",
        source_object_id: null,
        lease_owner: null,
      });
      expect((await f.state()).jobs).toEqual([]);
    } finally {
      await f.close();
    }
  }, 120000);
  it("stop during original HEAD aborts foreground but retains processing ownership until that exact SDK promise settles", async () => {
    const entered = deferred(),
      held = deferred();
    let blocked = false;
    const f = await fixture(false, {
      ...opt,
      beforeSend: async (command) => {
        if (!blocked && command instanceof HeadObjectCommand) {
          blocked = true;
          entered.resolve();
          await held.promise;
        }
      },
    });
    let foreground: Promise<any> | undefined;
    try {
      await initiate(f);
      await upload(f);
      foreground = finalizeCall(f).then((r) => r);
      await reached(entered.promise, foreground);
      f.boot!.stop();
      const response = await foreground;
      expect(response.status).toBe(503);
      expect((await row(f)).lease_owner).not.toBeNull();
      expect((await f.state()).jobs).toEqual([]);
      expect((await f.finalizations.retryRetirements()).remaining).toBe(1);
      held.resolve();
      await drained(f);
      expect((await row(f)).lease_owner).toBeNull();
      expect((await f.state()).jobs).toEqual([{ id: f.job }]);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(1);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(0);
    } finally {
      held.resolve();
      await foreground?.catch(() => {});
      await drained(f);
      await f.close();
    }
  }, 180000);
  it("actual false flag revoked while original HEAD is pending denies the following GET and retains cleanup-only ownership", async () => {
    const entered = deferred(),
      held = deferred();
    let blocked = false;
    const f = await fixture(false, {
      ...opt,
      beforeSend: async (command) => {
        if (!blocked && command instanceof HeadObjectCommand) {
          blocked = true;
          entered.resolve();
          await held.promise;
        }
      },
    });
    let foreground: Promise<any> | undefined;
    try {
      await initiate(f);
      await upload(f);
      foreground = finalizeCall(f).then((r) => r);
      await reached(entered.promise, foreground);
      process.env.ATTACHMENTS_IMAGE_ENABLED = "true";
      held.resolve();
      expect((await foreground).status).toBe(503);
      await drained(f);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(0);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(1);
      expect((await f.state()).jobs).toEqual([{ id: f.job }]);
      expect(f.capabilities).toEqual(off);
    } finally {
      held.resolve();
      await foreground?.catch(() => {});
      await drained(f);
      await f.close();
    }
  }, 180000);
  it("real native session revocation between original HEAD and GET preserves401 and performs no GET/derivative PUT", async () => {
    const entered = deferred(),
      held = deferred();
    let blocked = false;
    const f = await fixture(false, {
      ...opt,
      beforeSend: async (command) => {
        if (!blocked && command instanceof HeadObjectCommand) {
          blocked = true;
          entered.resolve();
          await held.promise;
        }
      },
    });
    let foreground: Promise<any> | undefined;
    try {
      await initiate(f);
      await upload(f);
      foreground = finalizeCall(f).then((r) => r);
      await reached(entered.promise, foreground);
      await f.sessions.logout(f.credentials.sessionId, {
        append: () => {},
      } as unknown as Response);
      held.resolve();
      expect((await foreground).status).toBe(401);
      await drained(f);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(0);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(1);
      expect((await f.state()).jobs).toEqual([{ id: f.job }]);
    } finally {
      held.resolve();
      await foreground?.catch(() => {});
      await drained(f);
      await f.close();
    }
  }, 180000);
});
