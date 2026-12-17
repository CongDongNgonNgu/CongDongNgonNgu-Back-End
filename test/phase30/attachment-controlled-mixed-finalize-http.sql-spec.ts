import request from "supertest";
import {
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import { createControlledMediaHttpSqlFixture } from "./controlled-media-finalize-http.fixture";

/** Actual Nest/owned PostgreSQL; VIDEO WholeJob and provider transport remain mocked. */
describe("same-run TEXT/IMAGE/VIDEO controlled producer selection", () => {
  const { db, table, fixture } = createControlledMediaHttpSqlFixture("MIXED");
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  type Family = Fixture["families"][number];
  const content = (f: Fixture, family: Family) =>
    request(f.app.getHttpServer())
      .put("/api/v1/attachments/" + family.attachmentId + "/content")
      .set("Authorization", "Bearer " + f.credentials.accessToken)
      .set("Content-Type", family.body.mime)
      .send(family.payload);
  const finalize = (f: Fixture, family: Family) =>
    request(f.app.getHttpServer())
      .post("/api/v1/attachments/" + family.attachmentId + "/finalize")
      .set("Authorization", "Bearer " + f.credentials.accessToken);
  async function drain(f: Fixture) {
    const until = performance.now() + 10000;
    while (
      (await f.finalizeService.retryControlledRetirements()).remaining &&
      performance.now() < until
    )
      await new Promise((r) => setTimeout(r, 20));
    expect(
      (await f.finalizeService.retryControlledRetirements()).remaining,
    ).toBe(0);
  }
  it.each(["TEXT", "IMAGE", "VIDEO"] as const)(
    "keeps three producers plus exactly one %s STATUS in one tuple and rejects exhausted replay without new allocation",
    async (statusFormat) => {
      const f = await fixture(false, { mixedStatus: statusFormat });
      const selected = jest.spyOn(f.selector!, "issue");
      try {
        expect(f.families.map((x) => x.format)).toEqual([
          "TEXT",
          "IMAGE",
          "VIDEO",
        ]);
        for (const family of f.families) await content(f, family).expect(200);
        for (const family of f.families) {
          const ready = await finalize(f, family).expect(200);
          expect(ready.body.data).toMatchObject({
            state: "READY",
            format: family.format,
          });
        }
        expect(selected).toHaveBeenCalledTimes(3);
        expect(f.video!.gates).toHaveLength(22);
        const ops = (
          await db.pool.query(
            `SELECT finalization_format,slot_count,processing_attempts,finalization_mode FROM ${table("bound_operations")} WHERE run_id=$1 AND (finalization_mode IS NOT NULL OR processing_attempts=1) ORDER BY slot_count`,
            [f.runId],
          )
        ).rows;
        expect(ops).toEqual(
          expect.arrayContaining([
            {
              finalization_format: null,
              slot_count: 5,
              processing_attempts: 1,
              finalization_mode: statusFormat === "TEXT" ? "PRODUCER" : null,
            },
            {
              finalization_format: "IMAGE",
              slot_count: 8,
              processing_attempts: 1,
              finalization_mode: "PRODUCER",
            },
            {
              finalization_format: "VIDEO",
              slot_count: 8,
              processing_attempts: 1,
              finalization_mode: "PRODUCER",
            },
            {
              finalization_format:
                statusFormat === "TEXT" ? null : statusFormat,
              slot_count: 0,
              processing_attempts: 0,
              finalization_mode: "STATUS_ONLY",
            },
          ]),
        );
        expect(f.prepared.internalCleanup).toHaveLength(8);
        const ids = f.families.map((x) => x.attachmentId),
          objects = (
            await db.pool.query(
              "SELECT id,variant,status FROM attachment_objects WHERE attachment_id=ANY($1::uuid[])",
              [ids],
            )
          ).rows;
        expect(objects).toHaveLength(8);
        for (const object of f.declarations.objectIdentities)
          expect(objects).toContainEqual({
            id: object.objectId,
            variant: object.variant,
            status: "WRITTEN",
          });
        expect(
          f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
        ).toHaveLength(8);
        expect(
          f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
        ).toHaveLength(3);
        expect(
          f.send.mock.calls.filter(([c]) => c instanceof HeadObjectCommand),
        ).toHaveLength(11);
        const coarseMaximum = new Map<string, number>();
        for (const edge of f.prepared.bindings!.edges) {
          const op = f.prepared.bindings!.operations.find(o => o.key === edge.operationKey)!;
          coarseMaximum.set(edge.attemptKey, Math.max(coarseMaximum.get(edge.attemptKey) ?? 0, op.processingAttempts));
        }
        expect([...coarseMaximum.values()].reduce((sum, n) => sum + n, 0)).toBe(4);
        // Four is the conservative preparation bound; the selected STATUS burns zero.
        const processingBeforeStatus = (await db.pool.query(
          `SELECT counters FROM ${table("runs")} WHERE run_id=$1`, [f.runId],
        )).rows[0].counters.processingAttempts;
        expect(processingBeforeStatus).toBe(3);
        const family = f.families.find((x) => x.format === statusFormat)!,
          calls = f.send.mock.calls.length;
        const before = (
          await db.pool.query(
            `SELECT slot_key,id,state FROM ${table("slots")} WHERE run_id=$1 ORDER BY slot_key`,
            [f.runId],
          )
        ).rows;
        expect((await finalize(f, family).expect(200)).body.data).toMatchObject(
          { state: "READY", format: statusFormat },
        );
        expect(selected).toHaveBeenCalledTimes(3); // STATUS bypasses the producer selector entirely.
        expect(f.video!.gates).toHaveLength(22);
        expect(f.send.mock.calls).toHaveLength(calls);
        await finalize(f, family).expect(503); // Original coarse plan is exhausted, never renewed.
        expect(selected).toHaveBeenCalledTimes(3);
        expect(f.send.mock.calls).toHaveLength(calls);
        expect(
          (
            await db.pool.query(
              `SELECT slot_key,id,state FROM ${table("slots")} WHERE run_id=$1 ORDER BY slot_key`,
              [f.runId],
            )
          ).rows,
        ).toEqual(before);
        expect(
          (
            await db.pool.query(
              `SELECT counters FROM ${table("runs")} WHERE run_id=$1`,
              [f.runId],
            )
          ).rows[0].counters.processingAttempts,
        ).toBe(processingBeforeStatus);
        await drain(f);
      } finally {
        await f.close();
      }
    },
    180000,
  );

  it("holds the shared singleton through an aborted VIDEO original gate and refuses a simultaneous TEXT producer until actual retirement", async () => {
    let reached!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => (reached = r)),
      pending = new Promise<void>((r) => (release = r));
    const f = await fixture(false, {
      video: {
        beforeGate: async (gate) => {
          if (gate.index === 1) {
            reached();
            await pending;
          }
        },
      },
    });
    const video = f.families.find((x) => x.format === "VIDEO")!,
      text = f.families.find((x) => x.format === "TEXT")!;
    try {
      for (const family of f.families) await content(f, family).expect(200);
      const call = finalize(f, video),
        outcome = call.then(
          () => undefined,
          () => undefined,
        );
      await entered;
      const owner = (
        await db.pool.query(
          "SELECT owner FROM attachment_processing_lease WHERE singleton",
        )
      ).rows[0].owner;
      expect(owner).toBe(f.processingOwner);
      await finalize(f, text).expect(409);
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof PutObjectCommand),
      ).toHaveLength(3);
      call.abort();
      await outcome;
      const until = performance.now() + 5000;
      while (
        !(await f.finalizeService.retryControlledRetirements()).remaining &&
        performance.now() < until
      )
        await new Promise((r) => setTimeout(r, 20));
      expect(
        (await f.finalizeService.retryControlledRetirements()).remaining,
      ).toBe(1);
      expect(
        (
          await db.pool.query(
            "SELECT owner FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0].owner,
      ).toBe(owner);
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=ANY($1::uuid[])",
            [f.families.map((x) => x.attachmentId)],
          )
        ).rows,
      ).toEqual([]);
      release();
      await drain(f);
      expect(
        (
          await db.pool.query(
            "SELECT owner FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0].owner,
      ).toBeNull();
      const jobs = (
        await db.pool.query(
          "SELECT id,object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
          [video.attachmentId],
        )
      ).rows;
      expect(jobs).toEqual([{ id: f.job, object_id: f.source.objectId }]);
      const image = f.families.find((x) => x.format === "IMAGE")!;
      expect((await finalize(f, image).expect(200)).body.data.state).toBe(
        "READY",
      );
      await drain(f);
    } finally {
      release();
      await f.close();
    }
  }, 180000);
});
