import type { Response } from "express";
import { PutObjectCommand, HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";

/** Original IMAGE assertions preserved against shared media HTTP/SQL setup. */
describe("native controlled IMAGE source and two original derivative observations",()=>{
  const {db,table,fixture,upload,finalizeUrl,finalizeCall}=createControlledMediaHttpSqlFixture("IMAGE");
  it("native HTTP publishes both actual IMAGE derivatives and STATUS observes historical READY without a new worker, PUT or job", async () => {
    const f = await fixture(false, { statusAttempts: 1 });
    try {
      await upload(f);
      const ready = await finalizeCall(f).expect(200);
      expect(ready.body.data.state).toBe("READY");
      const rows = (
        await db.pool.query(
          "SELECT id,variant,status FROM attachment_objects WHERE attachment_id=$1 ORDER BY variant",
          [f.attachmentId],
        )
      ).rows;
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            id: f.normalized.objectId,
            variant: "normalized",
            status: "WRITTEN",
          },
          { id: f.thumbnail.objectId, variant: "thumbnail", status: "WRITTEN" },
        ]),
      );
      const beforeCalls = f.send.mock.calls.length,
        beforeJobs = (await f.state()).jobs;
      const status = await finalizeCall(f).expect(200);
      expect(status.body.data.state).toBe("READY");
      expect(status.body.data.format).toBe("IMAGE");
      expect(f.send.mock.calls.length).toBe(beforeCalls);
      expect((await f.state()).jobs).toEqual(beforeJobs);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(3);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof HeadObjectCommand),
      ).toHaveLength(4);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(1);
      expect((await f.finalizations.retryRetirements()).remaining).toBe(0);
    } finally {
      await f.close();
    }
  }, 120000);
  it("native HTTP rejects original IMAGE context at the cold ordinary runtime without reading or processing source", async () => {
    const f = await fixture(true);
    try {
      await upload(f);
      const count = f.send.mock.calls.length;
      await finalizeCall(f).expect(503);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(f.send.mock.calls.length).toBe(count);
      expect((await f.state()).jobs).toEqual([]);
    } finally {
      await f.close();
    }
  }, 90000);
  it("native IMAGE STATUS rechecks current session before binding and dispatches no provider request", async () => {
    const f = await fixture(false, { statusAttempts: 1 });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      const count = f.send.mock.calls.length;
      await f.sessions.logout(f.credentials.sessionId, {
        append: () => {},
      } as unknown as Response);
      await finalizeCall(f).expect(401);
      expect(f.send.mock.calls.length).toBe(count);
      expect(f.issue).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  }, 120000);
  it("native completed IMAGE upload replay survives paired READY and exact proof-owned source cleanup without another SDK call", async () => {
    const f = await fixture(false, { replayAttempts: 1, statusAttempts: 1 });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      await f.cleanupSource();
      const calls = f.send.mock.calls.length,
        jobs = (await f.state()).jobs;
      const replay = await upload(f);
      expect(replay.body.data.state).toBe("READY");
      expect(f.send.mock.calls.length).toBe(calls);
      expect((await f.state()).jobs).toEqual(jobs);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(
        (
          await db.pool.query(
            "SELECT status FROM attachment_objects WHERE id=$1",
            [f.source.objectId],
          )
        ).rows[0].status,
      ).toBe("DELETED");
    } finally {
      await f.close();
    }
  }, 120000);
  it("native IMAGE STATUS reports busy PENDING while the original source HEAD is blocked and allocates no second producer", async () => {
    let enter!: () => void, release!: () => void;
    const started = new Promise<void>((r) => (enter = r)),
      pending = new Promise<void>((r) => (release = r));
    let blocked = false;
    const f = await fixture(false, {
      statusAttempts: 1,
      beforeSend: async (command) => {
        if (!blocked && command instanceof HeadObjectCommand) {
          blocked = true;
          enter();
          await pending;
        }
      },
    });
    try {
      await upload(f);
      const original = finalizeCall(f).then((r) => r);
      await started;
      const calls = f.send.mock.calls.length;
      const status = await finalizeCall(f).expect(200);
      expect(status.body.data.state).toBe("PENDING");
      expect(f.send.mock.calls.length).toBe(calls);
      expect(f.issue).toHaveBeenCalledTimes(1);
      release();
      expect((await original).body.data.state).toBe("READY");
    } finally {
      release();
      await f.close();
    }
  }, 120000);
  it("native IMAGE STATUS reports historical REJECTED after original moderation without any derivative PUT or additional job", async () => {
    const f = await fixture(false, {
      statusAttempts: 1,
      moderation: { review: async () => "REJECT" },
    });
    try {
      await upload(f);
      await finalizeCall(f).expect(503);
      const deadline = performance.now() + 30000;
      while (performance.now() < deadline) {
        if (!(await f.finalizations.retryRetirements()).remaining) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect((await f.finalizations.retryRetirements()).remaining).toBe(0);
      const calls = f.send.mock.calls.length,
        jobs = (await f.state()).jobs;
      const status = await finalizeCall(f).expect(200);
      expect(status.body.data.state).toBe("REJECTED");
      expect(f.send.mock.calls.length).toBe(calls);
      expect((await f.state()).jobs).toEqual(jobs);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 120000);
  it("native IMAGE rechecks the original session between successful source HEAD and GET without spawning or publishing", async () => {
    let revoke!: () => Promise<void>,
      done = false;
    const f = await fixture(false, {
      beforeSend: async (command) => {
        if (!done && command instanceof HeadObjectCommand) {
          done = true;
          await revoke();
        }
      },
    });
    try {
      revoke = () =>
        f.sessions.logout(f.credentials.sessionId, {
          append: () => {},
        } as unknown as Response);
      await upload(f);
      await finalizeCall(f).expect(401);
      expect(done).toBe(true);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(0);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(1);
      const deadline = performance.now() + 30000;
      while (performance.now() < deadline) {
        if (!(await f.finalizations.retryRetirements()).remaining) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect((await f.finalizations.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT state,lease_owner FROM attachments WHERE id=$1",
            [f.attachmentId],
          )
        ).rows[0],
      ).toEqual({ state: "REJECTED", lease_owner: null });
    } finally {
      await f.close();
    }
  }, 120000);
});
