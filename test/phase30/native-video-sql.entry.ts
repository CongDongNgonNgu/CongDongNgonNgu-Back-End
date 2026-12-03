import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createControlledMediaSqlHarness } from "./controlled-media-finalize.fixture";
import { stageNativeSqlProcessor } from "./native-video-sql-startup.fixture";
import { createNativeGateTrace } from "./native-video-gate-trace.fixture";
import {
  runWithCleanupDebt,
  inspectFixtureCleanupDebt,
} from "./fixture-cleanup-debt";
import * as observations from "../../src/attachments/storage/processing-quiescence-proof";
import * as resources from "../../src/attachments/video-processing/video-resource-observation";

async function main() {
  const mode = process.argv[2];
  assert.ok(mode === "positive" || mode === "revoked");
  assert.equal(process.platform, "linux");
  assert.equal(process.getuid?.(), 0);
  assert.equal(process.pid, 1);
  const target = new URL(process.env.PHASE22_TEST_DATABASE_URL ?? "");
  assert.equal(
    target.href,
    "postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci",
  );
  const harness = createControlledMediaSqlHarness("VIDEO"),
    trace = createNativeGateTrace(),
    peaks = { samples: 0, selfPeakBytes: 0, rootPeakBytes: 0 };
  const actualScope = observations.createVideoProcessingObservationScope,
    actualResources = resources.strictNativeResourceObservation;
  let unlocked = 0,
    forward = 0,
    revoked = false;
  const armed = new WeakSet<object>();
  let f: Awaited<ReturnType<typeof harness.pipeline>> | undefined;
  // Test-only export observers retain the actual factory/parser and never supply grants or receipts.
  (resources as any).strictNativeResourceObservation = (
    raw: unknown,
    allowZero?: boolean,
  ) => {
    const original = actualResources(raw, allowZero);
    peaks.samples++;
    peaks.selfPeakBytes = Math.max(peaks.selfPeakBytes, original.selfPeakBytes);
    peaks.rootPeakBytes = Math.max(peaks.rootPeakBytes, original.rootPeakBytes);
    return original;
  };
  (observations as any).createVideoProcessingObservationScope = (
    options: observations.VideoProcessingObservationOptions,
  ) =>
    actualScope({
      ...options,
      admitNative: async (gate) => {
        const limit = await trace.wrap(options.admitNative)(gate);
        if (mode === "positive") {
          const c = await harness.db.pool.connect();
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
                `SELECT run_id FROM ${harness.table(name)} WHERE run_id=$1 FOR UPDATE NOWAIT`,
                [f!.p.runId],
              );
            await c.query(
              "SELECT id FROM attachments WHERE id=$1 FOR UPDATE NOWAIT",
              [f!.id],
            );
            await c.query(
              "SELECT singleton FROM attachment_processing_lease WHERE singleton FOR UPDATE NOWAIT",
            );
            unlocked++;
          } finally {
            await c.query("ROLLBACK");
            c.release();
          }
        }
        return limit;
      },
    });
  try {
    await harness.open();
    harness.reset();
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
    assert.equal(
      createHash("sha256").update(input).digest("hex"),
      fixture.sha256,
    );
    f = await harness.pipeline({
      videoInput: input,
      videoProcessor: async () => stageNativeSqlProcessor(),
    });
    f.setSqlHook(async (c, sql, values) => {
      if (
        sql.startsWith(
          "SELECT init_fingerprint,lease_owner,lease_expires_at>clock_timestamp() AS lease_valid",
        ) &&
        ++forward === 11 &&
        mode === "revoked"
      )
        armed.add(c);
      const result = await c.query(sql, values);
      if (sql === "COMMIT" && armed.delete(c)) {
        assert.deepEqual(
          (
            await harness.db.pool.query(
              `UPDATE ${harness.table("runs")} SET state='CLOSED' WHERE run_id=$1 RETURNING state`,
              [f!.p.runId],
            )
          ).rows,
          [{ state: "CLOSED" }],
        );
        revoked = true;
      }
      return result;
    });
    await runWithCleanupDebt(
      async () => {
        assert.equal(f!.video, undefined);
        const request = {
          actorId: f!.actor,
          attachmentId: f!.id,
          signal: f!.signal.signal,
          reauthorize: async () => {},
        };
        if (mode === "positive") {
          assert.equal(
            (await f!.service.finalize(request, f!.context)).state,
            "READY",
          );
          assert.equal(trace.entries.length, 22);
          assert.equal(unlocked, 22);
          assert.deepEqual(
            trace.entries.map((e) => e.state),
            Array(22).fill("SUCCEEDED"),
          );
          assert.equal(forward, 30);
          assert.deepEqual(
            trace.entries.slice(0, 2).map((e) => e.gate.phase),
            ["WORKER_BROKER", "WORKER"],
          );
          for (let sequence = 0; sequence < 10; sequence++) {
            const [a, b] = trace.entries
              .slice(2 + sequence * 2, 4 + sequence * 2)
              .map((e) => e.gate);
            assert.equal(a.phase, "NATIVE_BROKER");
            assert.equal(b.phase, "NATIVE_COMMAND");
            assert.equal(a.ticket, b.ticket);
            assert.equal(a.request, b.request);
            assert.equal(a.request!.sequence, sequence);
          }
          const objects = (
            await harness.db.pool.query(
              "SELECT id,variant,status,put_claim,put_supervision_id FROM attachment_objects WHERE attachment_id=$1",
              [f!.id],
            )
          ).rows;
          assert.equal(objects.length, 3);
          for (const variant of ["normalized", "thumbnail"]) {
            const expected = (f!.p.internalCleanup! as any[]).find(
                (e) => e.kind === variant.toUpperCase(),
              ),
              actual = objects.find((o) => o.variant === variant);
            assert.ok(actual);
            assert.equal(actual.id, expected.objectId);
            assert.equal(actual.status, "WRITTEN");
            assert.equal(actual.put_claim, expected.claimId);
            assert.equal(actual.put_supervision_id, expected.supervisionId);
          }
          assert.equal(f!.calls.filter((c) => c.method === "PUT").length, 3);
          assert.equal(f!.calls.filter((c) => c.method === "GET").length, 1);
          assert.equal(f!.calls.filter((c) => c.method === "HEAD").length, 4);
        } else {
          await assert.rejects(f!.service.finalize(request, f!.context));
          assert.equal(revoked, true);
          assert.equal(forward, 11);
          assert.equal(trace.entries.length, 10);
          assert.deepEqual(
            trace.entries.map((e) => e.state),
            [...Array(9).fill("SUCCEEDED"), "REJECTED"],
          );
          assert.equal(trace.entries[9].gate.phase, "NATIVE_COMMAND");
          assert.equal(trace.entries[9].gate.request!.kind, "SOURCE_PROBE");
          assert.equal(f!.calls.filter((c) => c.method === "PUT").length, 1);
        }
        const end = performance.now() + 15000;
        while (
          (await f!.manager.retryRetirements()).remaining &&
          performance.now() < end
        )
          await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal((await f!.manager.retryRetirements()).remaining, 0);
        assert.deepEqual(
          (
            await harness.db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
          { owner: null, attachment_id: null },
        );
        if (mode === "revoked") {
          assert.equal(
            (
              await harness.db.pool.query(
                "SELECT state FROM attachments WHERE id=$1",
                [f!.id],
              )
            ).rows[0].state,
            "REJECTED",
          );
          const source = (f!.p.internalCleanup! as any[]).find(
            (e) => e.kind === "SOURCE",
          );
          assert.deepEqual(
            (
              await harness.db.pool.query(
                "SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
                [f!.id],
              )
            ).rows,
            [{ object_id: source.objectId }],
          );
        }
      },
      async () => {
        await f!.close();
      },
    );
    await harness.close();
    console.log(
      JSON.stringify({
        mode,
        originalGates: trace.entries.length,
        closed: true,
        provider: "FAKE_SDK_ONLY",
        peaks,
      }),
    );
  } catch (original) {
    console.error(
      JSON.stringify({
        mode,
        error:
          original instanceof Error && /^[A-Z_]{1,80}$/.test(original.message)
            ? original.message
            : "NATIVE_SQL_PROOF_FAILED",
        cleanupDebt: inspectFixtureCleanupDebt(original).map((e) =>
          e instanceof Error && /^[A-Z_]{1,80}$/.test(e.message)
            ? e.message
            : "CLEANUP_UNKNOWN",
        ),
        originalGates: trace.entries.length,
        peaks,
        hostRssBytes: process.memoryUsage().rss,
        hostPeakKiB: process.resourceUsage().maxRSS,
        containmentOnly: true,
      }),
    );
    // Fail the isolated case. Retained originals/schema debt are not claimed closed by namespace teardown.
    process.exit(1);
  } finally {
    (observations as any).createVideoProcessingObservationScope = actualScope;
    (resources as any).strictNativeResourceObservation = actualResources;
  }
}
void main().catch(() => {
  console.error("NATIVE_SQL_ENTRY_FAILED");
  process.exitCode = 1;
});
