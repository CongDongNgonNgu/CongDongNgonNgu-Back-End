import request from "supertest";
import type { Response } from "express";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";
import { METADATA_PROJECTION_BYTES } from "../../src/attachments/test-admission/controlled-metadata-projection";
/** Actual Nest/auth/domain/owned PostgreSQL; no actual provider operation is needed for draft metadata. */
describe("original controlled METADATA HTTP projection", () => {
  const { db, table, fixture, upload, finalizeCall } =
    createControlledMediaHttpSqlFixture("IMAGE");
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const metadata = (f: Fixture) =>
    request(f.app.getHttpServer())
      .get("/api/v1/attachments/" + f.attachmentId)
      .set("Authorization", "Bearer " + f.credentials.accessToken);
  it("projects an own unbound draft with exact JSON bytes and only one authenticated request, no slots/processing/egress/provider", async () => {
    const f = await fixture(false, { controlledMetadata: { attempts: 1 } });
    try {
      const caption = '"\\😀'.repeat(125),
        alt = "😀".repeat(300);
      await db.pool.query(
        "UPDATE attachments SET caption=$2,alt=$3,metadata_version=metadata_version+1 WHERE id=$1",
        [f.attachmentId, caption, alt],
      );
      const response = await metadata(f).expect(200);
      expect(response.body).toMatchObject({
        success: true,
        message: "OK",
        data: {
          id: f.attachmentId,
          state: "TEMPORARY",
          format: "IMAGE",
          caption,
          alt,
          metadataVersion: 1,
        },
      });
      expect(response.text).toBe(JSON.stringify(response.body));
      expect(Number(response.headers["content-length"])).toBe(
        Buffer.byteLength(response.text, "utf8"),
      );
      expect(Number(response.headers["content-length"])).toBeLessThanOrEqual(
        METADATA_PROJECTION_BYTES,
      );
      expect(f.send).not.toHaveBeenCalled();
      expect(f.issue).not.toHaveBeenCalled();
      expect(f.readManager!.pendingTransfers).toBe(0);
      const operation = (
        await db.pool.query(
          `SELECT slot_count,processing_attempts,ingress_bytes,egress_bytes FROM ${table("bound_operations")} WHERE run_id=$1 AND policy_key='controlled-metadata'`,
          [f.runId],
        )
      ).rows;
      expect(operation).toEqual([
        {
          slot_count: 0,
          processing_attempts: 0,
          ingress_bytes: "0",
          egress_bytes: "0",
        },
      ]);
      const state = await f.state();
      expect(state.counters).toMatchObject({
        authenticatedRequests: 1,
        processingAttempts: 0,
        authenticatedEgressBytes: 0,
        anonymousEgressBytes: 0,
      });
      expect(state.slots.every((s) => s.state === "AVAILABLE")).toBe(true);
      expect(state.jobs).toEqual([]);
      await metadata(f).expect(503);
      expect(f.send).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  }, 90000);
  it("uses the current bound parent for READY metadata without further provider or processor work", async () => {
    const f = await fixture(false, { controlledMetadata: { attempts: 2 } });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      await f.bindReadParent();
      const calls = f.send.mock.calls.length;
      expect((await metadata(f).expect(200)).body.data).toMatchObject({
        id: f.attachmentId,
        state: "READY",
        format: "IMAGE",
      });
      expect(f.send.mock.calls).toHaveLength(calls);
      expect(f.issue).toHaveBeenCalledTimes(1);
      await db.pool.query("UPDATE languages SET active=false WHERE id=$1", [
        f.language,
      ]);
      await metadata(f).expect(404);
      expect(f.send.mock.calls).toHaveLength(calls);
    } finally {
      await db.pool.query("UPDATE languages SET active=true WHERE id=$1", [
        f.language,
      ]);
      await f.close();
    }
  }, 150000);
  it("reauthenticates the original session before projection and starts no provider work", async () => {
    const f = await fixture(false, { controlledMetadata: { attempts: 1 } });
    try {
      await f.sessions.logout(f.credentials.sessionId, {
        append: () => {},
      } as unknown as Response);
      await metadata(f).expect(401);
      expect(f.send).not.toHaveBeenCalled();
      expect(f.issue).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  }, 90000);
  it.each(["run", "projection"])(
    "rejects committed %s change after original projection and before headers",
    async (mode) => {
      let f!: Fixture,
        changed = false;
      f = await fixture(false, {
        controlledMetadata: { attempts: 1 },
        send: async (c, sql, values) => {
          const result = await c.query(sql, values);
          if (
            f &&
            !changed &&
            sql.startsWith(
              "SELECT * FROM attachments WHERE id=$1 AND uploader_id=$2 AND first_bound_at IS NULL",
            )
          ) {
            changed = true;
            if (mode === "run")
              await c.query(
                `UPDATE ${table("runs")} SET state='CLOSED' WHERE run_id=$1`,
                [f.runId],
              );
            else
              await c.query(
                "UPDATE attachments SET caption='Changed after original SELECT',metadata_version=metadata_version+1 WHERE id=$1",
                [f.attachmentId],
              );
          }
          return result;
        },
      });
      try {
        const response = await metadata(f).expect(503);
        expect(changed).toBe(true);
        expect(response.body.data).toBeUndefined();
        expect(f.send).not.toHaveBeenCalled();
        expect(f.readManager!.pendingTransfers).toBe(0);
      } finally {
        await f.close();
      }
    },
    90000,
  );
  it("retains original pending projection work after HTTP cancellation until actual SQL callback settlement", async () => {
    let f!: Fixture,
      hold = true,
      enter!: () => void,
      release!: () => void;
    const entered = new Promise<void>((r) => (enter = r)),
      pending = new Promise<void>((r) => (release = r));
    f = await fixture(false, {
      controlledMetadata: { attempts: 1 },
      send: async (c, sql, values) => {
        const result = await c.query(sql, values);
        if (
          f &&
          hold &&
          sql.startsWith(
            "SELECT * FROM attachments WHERE id=$1 AND uploader_id=$2 AND first_bound_at IS NULL",
          )
        ) {
          hold = false;
          enter();
          await pending;
        }
        return result;
      },
    });
    try {
      const call = metadata(f),
        outcome = call.then(
          () => undefined,
          () => undefined,
        );
      await entered;
      call.abort();
      await outcome;
      expect(f.readManager!.pendingTransfers).toBe(1);
      expect(f.send).not.toHaveBeenCalled();
      release();
      const until = performance.now() + 5000;
      while (f.readManager!.pendingTransfers && performance.now() < until)
        await new Promise((r) => setTimeout(r, 20));
      expect(f.readManager!.pendingTransfers).toBe(0);
    } finally {
      release();
      await f.close();
    }
  }, 90000);
});
