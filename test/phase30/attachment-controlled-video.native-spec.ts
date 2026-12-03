import { runWithCleanupDebt } from "./fixture-cleanup-debt";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createControlledMediaSqlFixture } from "./controlled-media-finalize.fixture";
import { createNativeGateTrace } from "./native-video-gate-trace.fixture";
import * as resources from "../../src/attachments/video-processing/video-resource-observation";
import * as observations from "../../src/attachments/storage/processing-quiescence-proof";
import { stageNativeSqlProcessor } from "./native-video-sql-startup.fixture";

// Explicit CI-only entry: genuine native/worker/resource originals + ownedPG; SDK transport remains fake.
// Never registered in the generic SQL or unit suite, and never silently skipped on unsupported hosts.
describe("owned PostgreSQL18 plus actual pinned controlled VIDEO native pipeline", () => {
  beforeAll(() => {
    if (
      process.platform !== "linux" ||
      process.getuid?.() !== 0 ||
      process.pid !== 1
    )
      throw Error("NATIVE_SQL_OWNED_NAMESPACE_REQUIRED");
    const target = new URL(process.env.PHASE22_TEST_DATABASE_URL ?? "");
    if (
      target.protocol !== "postgresql:" ||
      target.hostname !== "localhost" ||
      target.port !== "5432" ||
      target.username !== "postgres" ||
      target.password ||
      target.pathname !== "/congdongngonngu_phase22_ci" ||
      target.search ||
      target.hash
    )
      throw Error("NATIVE_SQL_LOOPBACK_ONLY");
  });
  const { db, table, pipeline } = createControlledMediaSqlFixture("VIDEO");
  // Trace-only wrapper: genuine factory, exact original callback/result; no admission or closure fabricated.
  const createScope = observations.createVideoProcessingObservationScope;
  const parseResources = resources.strictNativeResourceObservation;
  function traceGates(after?: () => Promise<void>) {
    const trace = createNativeGateTrace();
    const peaks = { samples: 0, selfPeakBytes: 0, rootPeakBytes: 0 };
    const resourceSpy = jest
      .spyOn(resources, "strictNativeResourceObservation")
      .mockImplementation((raw, allowZero) => {
        const original = parseResources(raw, allowZero);
        peaks.samples++;
        peaks.selfPeakBytes = Math.max(
          peaks.selfPeakBytes,
          original.selfPeakBytes,
        );
        peaks.rootPeakBytes = Math.max(
          peaks.rootPeakBytes,
          original.rootPeakBytes,
        );
        return original;
      });
    const spy = jest
      .spyOn(observations, "createVideoProcessingObservationScope")
      .mockImplementation((options) =>
        createScope({
          ...options,
          admitNative: async (gate) => {
            const value = await trace.wrap(options.admitNative)(gate);
            await after?.();
            return value;
          },
        }),
      );
    return {
      get gates() {
        return trace.entries.map((entry) => entry.gate);
      },
      entries: trace.entries,
      diagnostic: () => ({
        observedOriginalPeaks: peaks,
        hostRssBytes: process.memoryUsage().rss,
        hostPeakKiB: process.resourceUsage().maxRSS,
      }),
      restore: () => {
        spy.mockRestore();
        resourceSpy.mockRestore();
      },
    };
  }
  async function prepare() {
    const fixture = JSON.parse(
        await readFile(
          path.resolve(
            __dirname,
            "../../src/attachments/video-processing/fixtures/sei-fixture.json",
          ),
          "utf8",
        ),
      ),
      input = Buffer.from(fixture.base64, "base64");
    expect(createHash("sha256").update(input).digest("hex")).toBe(
      fixture.sha256,
    );
    let staged!: Awaited<ReturnType<typeof stageNativeSqlProcessor>>;
    const f = await pipeline({
      videoInput: input,
      videoProcessor: async () => {
        staged = await stageNativeSqlProcessor();
        return staged;
      },
    });
    return { f, staged };
  }
  const request = (f: Awaited<ReturnType<typeof prepare>>["f"]) => ({
    actorId: f.actor,
    attachmentId: f.id,
    signal: f.signal.signal,
    reauthorize: async () => {},
  });
  async function retired(f: Awaited<ReturnType<typeof prepare>>["f"]) {
    const end = performance.now() + 15000;
    while (
      (await f.manager.retryRetirements()).remaining &&
      performance.now() < end
    )
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect((await f.manager.retryRetirements()).remaining).toBe(0);
  }
  it("runs all22 fresh SQL gates and the actual private ten-command graph before publishing the exact planned MP4/JPEG pair", async () => {
    const { f } = await prepare();
    let unlocked = 0;
    const trace = traceGates(async () => {
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL lock_timeout='300ms'");
        for (const name of [
          "runs",
          "activation_controls",
          "request_attempts",
          "bound_operations",
          "slots",
          "internal_cleanup_entries",
        ])
          await c.query(
            `SELECT run_id FROM ${table(name)} WHERE run_id=$1 FOR UPDATE NOWAIT`,
            [f.p.runId],
          );
        await c.query(
          "SELECT id FROM attachments WHERE id=$1 FOR UPDATE NOWAIT",
          [f.id],
        );
        await c.query(
          "SELECT singleton FROM attachment_processing_lease WHERE singleton FOR UPDATE NOWAIT",
        );
        unlocked++;
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    });
    let forward = 0;
    f.setSqlHook(async (c, sql, values) => {
      if (
        sql.startsWith(
          "SELECT init_fingerprint,lease_owner,lease_expires_at>clock_timestamp() AS lease_valid",
        )
      )
        forward++;
      return c.query(sql, values);
    });
    await runWithCleanupDebt(
      async () => {
        expect(f.video).toBeUndefined(); // real startup branch, no createSqlVideoProcessor/WholeJob mock
        expect((await f.service.finalize(request(f), f.context)).state).toBe(
          "READY",
        );
        // two initial observed reads +22 actual worker/native gates +moderation +two PUTs +three publication HEADs
        expect(trace.gates).toHaveLength(22);
        expect(unlocked).toBe(22);
        expect(trace.entries.map((entry) => entry.state)).toEqual(
          Array(22).fill("SUCCEEDED"),
        );
        expect(trace.gates.slice(0, 2).map((g) => g.phase)).toEqual([
          "WORKER_BROKER",
          "WORKER",
        ]);
        for (let sequence = 0; sequence < 10; sequence++) {
          const [broker, command] = trace.gates.slice(
            2 + sequence * 2,
            4 + sequence * 2,
          );
          expect(broker.phase).toBe("NATIVE_BROKER");
          expect(command.phase).toBe("NATIVE_COMMAND");
          expect(broker.ticket).toBe(command.ticket);
          expect(broker.request).toBe(command.request);
          expect(broker.request!.sequence).toBe(sequence);
        }
        expect(forward).toBe(30);
        expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(3);
        expect(f.calls.filter((c) => c.method === "GET")).toHaveLength(1);
        expect(f.calls.filter((c) => c.method === "HEAD")).toHaveLength(4);
        const objects = (
          await db.pool.query(
            "SELECT id,variant,status,put_claim,put_supervision_id FROM attachment_objects WHERE attachment_id=$1",
            [f.id],
          )
        ).rows;
        expect(objects).toHaveLength(3);
        for (const variant of ["normalized", "thumbnail"]) {
          const expected = (f.p.internalCleanup! as any[]).find(
            (e) => e.kind === variant.toUpperCase(),
          );
          expect(objects.find((o) => o.variant === variant)).toMatchObject({
            id: expected.objectId,
            status: "WRITTEN",
            put_claim: expected.claimId,
            put_supervision_id: expected.supervisionId,
          });
        }
        await retired(f);
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
      },
      async () => {
        trace.restore();
        await f.close();
      },
    ).catch((error) => {
      console.error(
        "NATIVE_SQL_BOUNDED_RESOURCE_DIAGNOSTIC=" +
          JSON.stringify(trace.diagnostic()),
      );
      throw error;
    });
  }, 90000);
  it("commits run revocation after the actual SOURCE_PROBE broker gate and denies its command before derivative PUT, then retires genuine originals", async () => {
    const { f } = await prepare();
    const trace = traceGates();
    let forward = 0,
      revoked = false;
    const revokeAfterCommit = new WeakSet<object>();
    f.setSqlHook(async (c, sql, values) => {
      if (
        sql.startsWith(
          "SELECT init_fingerprint,lease_owner,lease_expires_at>clock_timestamp() AS lease_valid",
        ) &&
        ++forward === 11
      )
        revokeAfterCommit.add(c);
      const result = await c.query(sql, values);
      if (sql === "COMMIT" && revokeAfterCommit.delete(c)) {
        expect(
          (
            await db.pool.query(
              `UPDATE ${table("runs")} SET state='CLOSED' WHERE run_id=$1 RETURNING state`,
              [f.p.runId],
            )
          ).rows,
        ).toEqual([{ state: "CLOSED" }]);
        revoked = true;
      }
      return result;
    });
    await runWithCleanupDebt(
      async () => {
        await expect(
          f.service.finalize(request(f), f.context),
        ).rejects.toThrow();
        expect(trace.gates).toHaveLength(10);
        expect(trace.entries.map((entry) => entry.state)).toEqual([
          ...Array(9).fill("SUCCEEDED"),
          "REJECTED",
        ]);
        expect(trace.gates[9]).toMatchObject({
          phase: "NATIVE_COMMAND",
          request: { kind: "SOURCE_PROBE", sequence: 3 },
        });
        expect(revoked).toBe(true);
        expect(forward).toBe(11);
        expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
        await retired(f);
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
        expect(
          (
            await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
              f.id,
            ])
          ).rows[0].state,
        ).toBe("REJECTED");
        const expected = (f.p.internalCleanup! as any[]).find(
          (e) => e.kind === "SOURCE",
        );
        expect(
          (
            await db.pool.query(
              "SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
              [f.id],
            )
          ).rows,
        ).toEqual([{ object_id: expected.objectId }]);
      },
      async () => {
        trace.restore();
        await f.close();
      },
    ).catch((error) => {
      console.error(
        "NATIVE_SQL_BOUNDED_RESOURCE_DIAGNOSTIC=" +
          JSON.stringify(trace.diagnostic()),
      );
      throw error;
    });
  }, 90000);
});
