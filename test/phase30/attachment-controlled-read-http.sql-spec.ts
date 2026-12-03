import request from "supertest";
import { HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";

/** Actual Nest/controller/domain/owned PostgreSQL; provider transport is synthetic. */
describe("original controlled derivative read transfer fences", () => {
  const { db, table, fixture, upload, finalizeCall } =
    createControlledMediaHttpSqlFixture("IMAGE");
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const read = (
    f: Fixture,
    method: "GET" | "HEAD",
    variant: "normalized" | "thumbnail",
    range?: string,
  ) => {
    const path =
      "/api/v1/attachments/" +
      f.attachmentId +
      (variant === "normalized" ? "/content" : "/preview");
    const call =
      method === "HEAD"
        ? request(f.app.getHttpServer()).head(path)
        : request(f.app.getHttpServer()).get(path);
    call.set("Authorization", "Bearer " + f.credentials.accessToken);
    if (range) call.set("Range", range);
    return call;
  };
  async function ready(f: Fixture) {
    await upload(f);
    await finalizeCall(f).expect(200);
    await f.bindReadParent();
  }
  it.each([
    ["GET", "normalized", undefined],
    ["HEAD", "normalized", undefined],
    ["GET", "normalized", "bytes=0-0"],
    ["GET", "thumbnail", undefined],
  ] as const)(
    "observes %s %s range=%s against exact committed full cap and releases SQL before provider I/O",
    async (method, variant, range) => {
      let f!: Fixture,
        reading = false;
      f = await fixture(false, {
        controlledRead: { method, variant, range },
        beforeSend: async (command) => {
          if (
            !reading ||
            !(
              command instanceof HeadObjectCommand ||
              command instanceof GetObjectCommand
            )
          )
            return;
          const c = await db.pool.connect();
          try {
            await c.query("BEGIN");
            await c.query("SET LOCAL lock_timeout='300ms'");
            for (const name of [
              "runs",
              "activation_controls",
              "request_attempts",
              "bound_operations",
            ])
              await c.query(
                `SELECT run_id FROM ${table(name)} WHERE run_id=$1 FOR UPDATE NOWAIT`,
                [f.runId],
              );
            await c.query(
              "SELECT id FROM attachments WHERE id=$1 FOR UPDATE NOWAIT",
              [f.attachmentId],
            );
          } finally {
            await c.query("ROLLBACK");
            c.release();
          }
        },
      });
      try {
        await ready(f);
        reading = true;
        const before = f.send.mock.calls.length;
        const response = await read(f, method, variant, range).expect(
          range ? 206 : 200,
        );
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        const expected = f.objects.get(
          (
            f.send.mock.calls
              .slice(before)
              .find(
                ([c]) => c instanceof HeadObjectCommand,
              )![0] as HeadObjectCommand
          ).input.Key!,
        )!.bytes;
        expect(Number(response.headers["content-length"])).toBe(
          range ? 1 : expected.length,
        );
        expect(
          f.send.mock.calls
            .slice(before)
            .map(([c]) => (c as object).constructor.name),
        ).toEqual(
          method === "HEAD"
            ? ["HeadObjectCommand"]
            : ["HeadObjectCommand", "GetObjectCommand"],
        );
        const rows = (
          await db.pool.query(
            `SELECT slot_count,processing_attempts,egress_bytes FROM ${table("bound_operations")} WHERE run_id=$1 AND policy_key='controlled-read' AND state='BOUND'`,
            [f.runId],
          )
        ).rows;
        expect(rows).toEqual([
          {
            slot_count: 0,
            processing_attempts: 0,
            egress_bytes: String(variant === "thumbnail" ? 262144 : 4194304),
          },
        ]);
        expect(f.readManager!.pendingTransfers).toBe(0);
      } finally {
        await f.close();
      }
    },
    150000,
  );

  it.each(["before-head", "before-get", "before-headers"])(
    "freshly rejects committed run revocation at %s before later output",
    async (boundary) => {
      let f!: Fixture,
        reading = false;
      f = await fixture(false, {
        controlledRead: { method: "GET", variant: "normalized" },
        beforeSend: async (command) => {
          if (
            reading &&
            ((boundary === "before-get" &&
              command instanceof HeadObjectCommand) ||
              (boundary === "before-headers" &&
                command instanceof GetObjectCommand))
          )
            await db.pool.query(
              `UPDATE ${table("runs")} SET state='CLOSED' WHERE run_id=$1`,
              [f.runId],
            );
        },
      });
      try {
        await ready(f);
        reading = true;
        if (boundary === "before-head")
          await db.pool.query(
            `UPDATE ${table("runs")} SET state='CLOSED' WHERE run_id=$1`,
            [f.runId],
          );
        const count = f.send.mock.calls.length,
          response = await read(f, "GET", "normalized").expect(503);
        expect(response.headers["content-disposition"]).toBeUndefined();
        expect(
          f.send.mock.calls
            .slice(count)
            .filter(([c]) => c instanceof GetObjectCommand),
        ).toHaveLength(boundary === "before-headers" ? 1 : 0);
        expect(f.readManager!.pendingTransfers).toBe(0);
      } finally {
        await f.close();
      }
    },
    150000,
  );

  it("retains a pending original provider HEAD after HTTP abort, denies reuse, and joins its late result", async () => {
    let f!: Fixture,
      reading = false,
      enter!: () => void,
      release!: () => void;
    const reached = new Promise<void>((r) => (enter = r)),
      pending = new Promise<void>((r) => (release = r));
    f = await fixture(false, {
      controlledRead: { method: "GET", variant: "normalized", attempts: 1 },
      beforeSend: async (command) => {
        if (reading && command instanceof HeadObjectCommand) {
          enter();
          await pending;
        }
      },
    });
    try {
      await ready(f);
      reading = true;
      const call = read(f, "GET", "normalized"),
        result = call.then(
          () => undefined,
          () => undefined,
        );
      await reached;
      call.abort();
      await result;
      expect(f.readManager!.pendingTransfers).toBe(1);
      await read(f, "GET", "normalized").expect(503);
      release();
      const until = performance.now() + 5000;
      while (f.readManager!.pendingTransfers && performance.now() < until)
        await new Promise((r) => setTimeout(r, 20));
      expect(f.readManager!.pendingTransfers).toBe(0);
    } finally {
      release();
      await f.close();
    }
  }, 150000);

  it("fails controlled METADATA explicitly closed before ordinary projection or provider calls", async () => {
    const f = await fixture(false, {
      controlledRead: { method: "HEAD", variant: "normalized" },
    });
    try {
      await ready(f);
      const count = f.send.mock.calls.length;
      await request(f.app.getHttpServer())
        .get("/api/v1/attachments/" + f.attachmentId)
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .expect(503);
      expect(f.send.mock.calls).toHaveLength(count);
    } finally {
      await f.close();
    }
  }, 150000);
});
