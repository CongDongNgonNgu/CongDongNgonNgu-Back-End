import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";
/** Actual owned PostgreSQL + native Nest/session/controller/source upload.
 * Process/operator identity and SDK transport are explicit fixture models. No clean
 * deployment, live private R2, native processing/headroom or history acceptance. */
describe("original early shutdown run close and unfinalized source retirement", () => {
  const { db, table, fixture, upload, finalizeCall } =
    createControlledMediaHttpSqlFixture("IMAGE");
  it("durably closes the same original run before expiry and retires PENDING source using its planned job", async () => {
    const f = await fixture(false, {
      diagnosticAuthority: { mode: "ORIGINAL" },
      statusAttempts: 1,
    });
    try {
      await f.initiate().expect(201);
      await upload(f);
      const run = async () =>
        (
          await db.pool.query(
            "SELECT r.state,r.boot_id,r.counters,r.recovery_debt,r.expires_at>clock_timestamp() AS before_expiry,c.state AS control_state,c.consumed_at FROM " +
              table("runs") +
              " r JOIN " +
              table("activation_controls") +
              " c USING(run_id) WHERE r.run_id=$1",
            [f.runId],
          )
        ).rows[0];
      const before = await run();
      expect(before).toMatchObject({
        state: "ACTIVE",
        before_expiry: true,
        control_state: "CONSUMED",
        boot_id: f.boot!.identity()!.bootId,
      });
      const copy = Object.create(
        Object.getPrototypeOf(f.boot),
        Object.getOwnPropertyDescriptors(f.boot!),
      );
      await expect(
        Promise.resolve().then(() => f.boot!.closeRunForShutdown.call(copy)),
      ).rejects.toThrow();
      await expect(f.boot!.closeRunForShutdown()).rejects.toThrow();
      expect(await f.retireUnfinalized()).toEqual({ remaining: 1 });
      expect((await f.state()).jobs).toEqual([]);
      expect((await run()).state).toBe("ACTIVE");
      f.boot!.stop();
      const first = f.boot!.closeRunForShutdown();
      expect(f.boot!.closeRunForShutdown()).toBe(first);
      await first;
      const after = await run();
      expect(after).toEqual({ ...before, state: "CLOSED" });
      expect(await f.retireUnfinalized()).toEqual({ remaining: 0 });
      expect((await f.state()).jobs).toEqual([{ id: f.job }]);
      const attachment = (
        await db.pool.query(
          "SELECT state,pending_slot_held,upload_slot_held,lease_owner FROM attachments WHERE id=$1",
          [f.attachmentId],
        )
      ).rows[0];
      expect(attachment).toEqual({
        state: "DELETED",
        pending_slot_held: false,
        upload_slot_held: false,
        lease_owner: null,
      });
      const entry = (
        await db.pool.query(
          "SELECT retirement_purpose,proof_kind,state FROM " +
            table("internal_cleanup_entries") +
            " WHERE run_id=$1 AND attachment_id=$2 AND kind='SOURCE'",
          [f.runId, f.attachmentId],
        )
      ).rows[0];
      expect(entry).toEqual({
        retirement_purpose: "SOURCE_UNFINALIZED_RETIREMENT",
        proof_kind: "SETTLED",
        state: "BOUND",
      });
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(1);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(0);
      expect(f.issue).not.toHaveBeenCalled();
      await f.cleanupSource();
      expect(
        (
          await db.pool.query(
            "SELECT status FROM attachment_objects WHERE id=$1",
            [f.source.objectId],
          )
        ).rows,
      ).toEqual([{ status: "DELETED" }]);
      const job = (
        await db.pool.query(
          "SELECT id,completed_at,lease_owner FROM attachment_cleanup_jobs WHERE id=$1",
          [f.job],
        )
      ).rows[0];
      expect(job.id).toBe(f.job);
      expect(job.completed_at).toBeInstanceOf(Date);
      expect(job.lease_owner).toBeNull();
      expect(f.objects.size).toBe(0);
      expect((await run()).counters).toEqual(before.counters);
      expect(f.capabilities).toEqual({
        enabled: false,
        image: false,
        video: false,
        text: false,
      });
    } finally {
      await f.close();
    }
  }, 180000);

  it("valid original run with no dispatched upload retires no sources after exact close", async () => {
    const f = await fixture(false, {
      diagnosticAuthority: { mode: "ORIGINAL" },
      statusAttempts: 1,
    });
    try {
      expect(
        (
          await db.pool.query("SELECT id FROM attachments WHERE id=$1", [
            f.attachmentId,
          ])
        ).rowCount,
      ).toBe(0);
      f.boot!.stop();
      await f.boot!.closeRunForShutdown();
      expect(await f.retireUnfinalized()).toEqual({ remaining: 0 });
      expect((await f.state()).jobs).toEqual([]);
      expect(f.send).not.toHaveBeenCalled();
      expect(f.issue).not.toHaveBeenCalled();
      expect(
        (
          await db.pool.query(
            "SELECT state FROM " + table("runs") + " WHERE run_id=$1",
            [f.runId],
          )
        ).rows,
      ).toEqual([{ state: "CLOSED" }]);
    } finally {
      await f.close();
    }
  }, 180000);
  it("retains READY replay history and reports transferred source separately from unfinalized custody", async () => {
    const f = await fixture(false, {
      diagnosticAuthority: { mode: "ORIGINAL" },
      statusAttempts: 1,
      replayAttempts: 1,
    });
    try {
      await f.initiate().expect(201);
      await upload(f);
      expect((await finalizeCall(f).expect(200)).body.data.state).toBe("READY");
      await f.cleanupSource();
      const calls = f.send.mock.calls.length;
      expect((await upload(f)).body.data.state).toBe("READY");
      expect(f.send.mock.calls).toHaveLength(calls);
      expect(f.issue).toHaveBeenCalledTimes(1);
      f.boot!.stop();
      await f.boot!.closeRunForShutdown();
      expect(await f.retireUnfinalized()).toEqual({ remaining: 0 });
      expect(
        (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.attachmentId,
          ])
        ).rows,
      ).toEqual([{ state: "READY" }]);
      expect(
        (
          await db.pool.query(
            "SELECT status FROM attachment_objects WHERE id=$1",
            [f.source.objectId],
          )
        ).rows,
      ).toEqual([{ status: "DELETED" }]);
      // The fixed finalization owner is joined independently; scoped source0 is not quiet.
      expect(
        (await f.finalizeService.retryControlledRetirements()).remaining,
      ).toBe(0);
      expect(f.objects.size).toBe(2);
      expect(f.capabilities).toEqual({
        enabled: false,
        image: false,
        video: false,
        text: false,
      });
    } finally {
      await f.close();
    }
  }, 180000);

  it("closing one original run cannot close or retire another active original run", async () => {
    const a = await fixture(false, {
      diagnosticAuthority: { mode: "ORIGINAL" },
      statusAttempts: 1,
    });
    let b: Awaited<ReturnType<typeof fixture>> | undefined;
    try {
      await a.initiate().expect(201);
      await upload(a);
      b = await fixture(false, {
        diagnosticAuthority: { mode: "ORIGINAL" },
        statusAttempts: 1,
      });
      const readRun = async (id: string) =>
        (
          await db.pool.query(
            "SELECT r.state,r.boot_id,r.counters,r.recovery_debt,c.state AS control_state,c.consumed_at FROM " +
              table("runs") +
              " r JOIN " +
              table("activation_controls") +
              " c USING(run_id) WHERE r.run_id=$1",
            [id],
          )
        ).rows[0];
      const originalB = await readRun(b.runId);
      expect(originalB.state).toBe("ACTIVE");
      expect(a.runId).not.toBe(b.runId);
      a.boot!.stop();
      await a.boot!.closeRunForShutdown();
      expect(await a.retireUnfinalized()).toEqual({ remaining: 0 });
      expect((await readRun(a.runId)).state).toBe("CLOSED");
      expect(await readRun(b.runId)).toEqual(originalB);
      expect(
        (
          await db.pool.query("SELECT id FROM attachments WHERE id=$1", [
            b.attachmentId,
          ])
        ).rowCount,
      ).toBe(0);
      expect(b.send).not.toHaveBeenCalled();
      await a.cleanupSource();
      expect((await a.state()).jobs).toEqual([{ id: a.job }]);
      expect(await readRun(b.runId)).toEqual(originalB);
      b.boot!.stop();
      await b.boot!.closeRunForShutdown();
      expect(await b.retireUnfinalized()).toEqual({ remaining: 0 });
      expect((await b.state()).jobs).toEqual([]);
      expect((await readRun(a.runId)).state).toBe("CLOSED");
      expect(a.issue).not.toHaveBeenCalled();
      expect(b.issue).not.toHaveBeenCalled();
    } finally {
      // Synthetic process descriptors are nested snapshots: restore the newer one first.
      try {
        if (b) await b.close();
      } finally {
        await a.close();
      }
    }
  }, 180000);
});
