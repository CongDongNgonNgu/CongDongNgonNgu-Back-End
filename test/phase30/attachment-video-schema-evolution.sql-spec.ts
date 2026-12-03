import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { OwnedSchemaFixtures } from "./owned-schema-fixture";
import { SqlHarness } from "../phase22/sql-harness";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
import {
  evolveOwnedTestVideoSchema,
  legacyImageLedgerDdl,
} from "../../src/attachments/test-admission/video-schema-evolution";
import { ActivationControlRepository } from "../../src/attachments/test-admission/activation-control";
import {
  RunLedger,
  type PreparedRun,
} from "../../src/attachments/test-admission/run-ledger";
import { validatePinnedDeclarations } from "../../src/attachments/test-admission/pinned-declarations";
import { lowerPinnedRequestPlan } from "../../src/attachments/test-admission/request-plan-lowering";
import { createPinnedPlanOptions } from "./pinned-plan-fixture";
import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
import { createControlledVideoPlanRoot } from "./pinned-video-plan-fixture";
/** Fresh owned diagnostic schemas only; no deployed history/backdating claim. */
describe("owned TEST compatible schema evolution", () => {
  const db = new SqlHarness();
  beforeAll(async () => db.open(), 180000);
  const owned = new OwnedSchemaFixtures({ query: (sql) => db.pool.query(sql) });
  afterAll(async () => {
    const errors: unknown[] = [];
    const debt = owned.debt();
    if (debt.length)
      errors.push(Error("OWNED_SCHEMA_CLEANUP_DEBT " + JSON.stringify(debt)));
    try {
      await db.close();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length)
      throw new AggregateError(errors, "OWNED_SCHEMA_SUITE_CLEANUP_FAILED");
  });
  async function setup(fault?: {
    firstDdl: true;
    observed: {
      schema?: string;
      created?: boolean;
      ddlCalls?: number;
      poolEnded?: boolean;
      ddlError?: unknown;
    };
  }) {
    const schema = "phase30_evolution_" + randomUUID().replace(/-/g, "");
    const url = new URL(db.scopedUrl);
    url.searchParams.set("options", "-c search_path=" + schema + ",public");
    const handle = await owned.setup(
      schema,
      () => {
        const pool = new Pool({ connectionString: url.toString(), max: 4 });
        if (fault) {
          fault.observed.schema = schema;
          fault.observed.created = true;
          const originalEnd = pool.end.bind(pool);
          pool.end = async () => {
            await originalEnd();
            fault.observed.poolEnded = true;
          };
        }
        return pool;
      },
      async (pool) => {
        if (fault) {
          fault.observed.ddlCalls = (fault.observed.ddlCalls ?? 0) + 1;
          try {
            await pool.query(
              'CREATE TABLE "' + schema + '".fixture_install_fault (',
            );
          } catch (error) {
            fault.observed.ddlError = error;
            throw error;
          }
          throw Error("FIXTURE_FAULT_NOT_REACHED");
        }
        await pool.query(
          legacyImageLedgerDdl().split("phase30_test_execution").join(schema),
        );
        await pool.query(
          ACTIVATION_CONTROL_DDL.split("phase30_test_execution").join(schema),
        );
      },
    );
    const pool = handle.pool;
    const diagnostic = {
      connect: async () => {
        const c = await pool.connect();
        return {
          query: (sql: string, v?: unknown[]) =>
            c.query(sql.split("phase30_test_execution").join(schema), v),
          release: () => c.release(),
        };
      },
    } as unknown as Pool;
    const refs: string[] = [],
      options = {
        schema,
        database: url.pathname.slice(1),
        optIn: "OWNED_TEST_VIDEO_EVOLUTION",
      };
    const tracked = {
      options: pool.options,
      connect: async () => {
        const c = await pool.connect();
        return {
          query: (sql: string, v?: unknown[]) => {
            const m = /^CREATE SCHEMA "(phase30_ref_[a-f0-9]{32})"$/.exec(sql);
            if (m) refs.push(m[1]);
            return c.query(sql, v);
          },
          release: () => c.release(),
        };
      },
    } as unknown as Pool;
    const history = async () => {
      const out: Record<string, unknown> = {};
      for (const table of [
        "runs",
        "slots",
        "request_candidates",
        "request_attempts",
        "bound_operations",
        "operation_edges",
        "operation_slots",
        "internal_cleanup_entries",
        "activation_controls",
      ])
        out[table] = (
          await pool.query(
            "SELECT coalesce(jsonb_agg(v ORDER BY v::text),'[]'::jsonb) AS data FROM (SELECT to_jsonb(t) AS v FROM \"" +
              schema +
              '"."' +
              table +
              '" t) rows',
          )
        ).rows[0].data;
      return out;
    };
    const refsGone = async () => {
      expect(refs.length).toBeGreaterThan(0);
      expect(
        (
          await pool.query(
            "SELECT nspname FROM pg_namespace WHERE nspname=ANY($1)",
            [refs],
          )
        ).rows,
      ).toEqual([]);
    };
    return {
      handle,
      schema,
      pool,
      tracked,
      options,
      history,
      refsGone,
      ledger: new RunLedger(diagnostic),
      controls: new ActivationControlRepository(diagnostic),
    };
  }
  type Fixture = Awaited<ReturnType<typeof setup>>;
  async function fixture(work: (f: Fixture) => Promise<void>) {
    const f = await setup();
    let primary: unknown;
    let failed = false;
    try {
      await work(f);
    } catch (error) {
      failed = true;
      primary = error;
    }
    try {
      await owned.cleanup(f.handle);
    } catch (cleanup) {
      throw new AggregateError(
        failed ? [primary, cleanup] : [cleanup],
        "OWNED_SCHEMA_WORK_AND_CLEANUP_FAILED " + f.schema,
      );
    }
    if (failed) throw primary;
  }
  async function plan(f: Fixture, video = false) {
    let r = (
      video ? createControlledVideoPlanRoot : createControlledImagePlanRoot
    )(true);
    const ids = new Map<string, string>();
    r = JSON.parse(
      JSON.stringify(r, (_k, v) => {
        if (
          typeof v === "string" &&
          /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
            v,
          )
        ) {
          if (!ids.has(v)) ids.set(v, randomUUID());
          return ids.get(v);
        }
        return v;
      }),
    );
    const now = (
      await f.pool.query("SELECT clock_timestamp() AS t")
    ).rows[0].t.getTime();
    r.envelope.notBefore = new Date(now - 1000).toISOString();
    r.envelope.expiresAt = new Date(now + 300000).toISOString();
    const options = createPinnedPlanOptions(r);
    options.nowMs = now;
    options.receipt.observedAt = new Date(now).toISOString();
    return lowerPinnedRequestPlan(validatePinnedDeclarations(options)!)
      .prepared;
  }
  async function activeBound(f: Fixture, p: PreparedRun) {
    const t = {
      runId: p.runId,
      activationId: p.activationId,
      manifestSha256: p.manifestSha256,
      sourceSha: p.sourceSha,
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev",
      deploymentId: "dep-synthetic-evolution",
      bootId: randomUUID(),
      notBefore: p.notBefore,
      expiresAt: p.expiresAt,
    };
    await f.controls.arm(t);
    await f.controls.storeReceipt(t, {
      service: t.service,
      branch: t.branch,
      sha: t.sourceSha,
      manifestSha256: t.manifestSha256,
      deploymentId: t.deploymentId,
      bootId: t.bootId,
      observedAt: (
        await f.pool.query("SELECT clock_timestamp() AS t")
      ).rows[0].t.toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    });
    const a = await f.ledger.activateControlled(t),
      op = p.bindings!.operations.find(
        (o) => o.finalizationMode === "PRODUCER",
      )!,
      edge = p.bindings!.edges.find((e) => e.operationKey === op.key)!,
      attempt = p.requests!.attempts.find((r) => r.key === edge.attemptKey)!;
    await f.ledger.bindMatchedPolicy(
      await f.ledger.reserveRequest(a, attempt.candidateKey),
      { policyKey: op.policyKey!, instanceKeys: [op.key] },
    );
  }
  it(
    "preserves AVAILABLE/BOUND/CLOSED/debt and every natural timestamp, then repeats as current no-op",
    () =>
      fixture(async (f) => {
        const p = await plan(f);
        await f.ledger.prepare(p);
        await activeBound(f, p);
        await f.pool.query(
          'UPDATE "' + f.schema + "\".runs SET state='CLOSED' WHERE run_id=$1",
          [p.runId],
        );
        await f.ledger.prepare(await plan(f));
        const before = await f.history();
        expect(
          (before.runs as any[]).some(
            (r) => r.state === "CLOSED" && r.recovery_debt,
          ),
        ).toBe(true);
        expect((before.slots as any[]).some((r) => r.state === "BURNED")).toBe(
          true,
        );
        await expect(f.ledger.prepare(await plan(f, true))).rejects.toThrow();
        expect(await f.history()).toEqual(before);
        expect(await evolveOwnedTestVideoSchema(f.tracked, f.options)).toBe(
          "UPGRADED",
        );
        expect(await f.history()).toEqual(before);
        await f.refsGone();
        expect(await evolveOwnedTestVideoSchema(f.tracked, f.options)).toBe(
          "ALREADY_CURRENT",
        );
        expect(await f.history()).toEqual(before);
        await f.ledger.prepare(await plan(f));
        const video = await plan(f, true);
        await f.ledger.prepare(video);
        await activeBound(f, video);
        await f.refsGone();
      }),
    180000,
  );
  it.each([
    "constraint",
    "extra-table",
    "extra-function",
    "schema-acl",
    "body-literal",
    "partial",
  ] as const)(
    "rejects catalog drift %s and rolls back exact-owned references",
    (mode) =>
      fixture(async (f) => {
        if (mode === "constraint")
          await f.pool.query(
            'ALTER TABLE "' +
              f.schema +
              '".bound_operations ADD CONSTRAINT drift CHECK(processing_attempts>=0)',
          );
        if (mode === "extra-table")
          await f.pool.query(
            'CREATE TABLE "' + f.schema + '".unexpected(x int)',
          );
        if (mode === "extra-function")
          await f.pool.query(
            'CREATE FUNCTION "' +
              f.schema +
              '".unexpected() RETURNS int LANGUAGE sql AS $$SELECT 1$$',
          );
        if (mode === "schema-acl")
          await f.pool.query(
            'GRANT USAGE ON SCHEMA "' + f.schema + '" TO PUBLIC',
          );
        if (mode === "body-literal") {
          const original = (
            await f.pool.query(
              "SELECT pg_get_functiondef($1::regprocedure) AS s",
              ['"' + f.schema + '".guard_slot()'],
            )
          ).rows[0].s;
          await f.pool.query(
            original.replace(
              "RAISE EXCEPTION 'TEST_ADMISSION_LEDGER'",
              "RAISE EXCEPTION '" + f.schema + ".TEST_ADMISSION_LEDGER'",
            ),
          );
        }
        if (mode === "partial") {
          const rows = (
            await f.pool.query(
              "SELECT conname FROM pg_constraint WHERE conrelid=$1::regclass AND pg_get_constraintdef(oid) LIKE '%finalization_format%IMAGE%' AND pg_get_constraintdef(oid) NOT LIKE '%slot_count%' AND pg_get_constraintdef(oid) NOT LIKE '%finalization_mode%'",
              ['"' + f.schema + '".bound_operations'],
            )
          ).rows;
          expect(rows).toHaveLength(1);
          await f.pool.query(
            'ALTER TABLE "' +
              f.schema +
              '".bound_operations DROP CONSTRAINT "' +
              rows[0].conname.replace(/"/g, '""') +
              '"',
          );
        }
        const before = await f.history();
        await expect(
          evolveOwnedTestVideoSchema(f.tracked, f.options),
        ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
        expect(await f.history()).toEqual(before);
        await f.refsGone();
      }),
    180000,
  );
  it(
    "rolls back after late ALTER failure, leaving original catalog retryable",
    () =>
      fixture(async (f) => {
        let injected = false;
        const failing = {
          options: f.pool.options,
          connect: async () => {
            const c = await f.pool.connect();
            return {
              query: (sql: string, v?: unknown[]) => {
                if (sql.includes("RENAME CONSTRAINT") && !injected) {
                  injected = true;
                  return Promise.reject(Error("OWNED_FIXTURE_FAILURE"));
                }
                return c.query(sql, v);
              },
              release: () => c.release(),
            };
          },
        } as unknown as Pool;
        const before = await f.history();
        await expect(
          evolveOwnedTestVideoSchema(failing, f.options),
        ).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await f.history()).toEqual(before);
        expect(await evolveOwnedTestVideoSchema(f.tracked, f.options)).toBe(
          "UPGRADED",
        );
        await f.refsGone();
      }),
    180000,
  );
  it(
    "fails closed on a busy original run table without killing another backend",
    () =>
      fixture(async (f) => {
        const owner = await f.pool.connect();
        try {
          await owner.query("BEGIN");
          await owner.query(
            'LOCK TABLE "' + f.schema + '".runs IN ROW EXCLUSIVE MODE',
          );
          await expect(
            evolveOwnedTestVideoSchema(f.tracked, f.options),
          ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
          expect((await owner.query("SELECT 1 AS live")).rows[0].live).toBe(1);
        } finally {
          await owner.query("ROLLBACK");
          owner.release();
        }
        expect(await evolveOwnedTestVideoSchema(f.tracked, f.options)).toBe(
          "UPGRADED",
        );
        await f.refsGone();
      }),
    180000,
  );
  it(
    "treats lost actual COMMIT acknowledgment as unknown and re-inspects exact current state",
    () =>
      fixture(async (f) => {
        const before = await f.history();
        let lost = false;
        const uncertain = {
          options: f.pool.options,
          connect: async () => {
            const c = await f.pool.connect();
            return {
              query: async (sql: string, v?: unknown[]) => {
                const r = await c.query(sql, v);
                if (sql === "COMMIT" && !lost) {
                  lost = true;
                  throw Error("OWNED_LOST_ACK");
                }
                return r;
              },
              release: () => c.release(),
            };
          },
        } as unknown as Pool;
        await expect(
          evolveOwnedTestVideoSchema(uncertain, f.options),
        ).rejects.toThrow("TEST_ADMISSION_SCHEMA_EVOLUTION");
        expect(lost).toBe(true);
        expect(await f.history()).toEqual(before);
        expect(await evolveOwnedTestVideoSchema(f.tracked, f.options)).toBe(
          "ALREADY_CURRENT",
        );
        await f.refsGone();
      }),
    180000,
  );
  it(
    "preserves legacy NULL-format TEXT five-role admission before and after evolution",
    () =>
      fixture(async (f) => {
        const textPlan = async () => {
          const p = await plan(f),
            entries = p.internalCleanup as any[],
            thumb = entries.find((e) => e.kind === "THUMBNAIL"),
            removed = new Set([
              thumb.objectId,
              thumb.claimId,
              thumb.supervisionId,
            ]);
          p.slots = p.slots.filter(
            (s) => !removed.has(s.id) && s.key !== thumb.jobSlotKey,
          );
          const retained = new Set(p.slots.map((s) => s.key));
          for (const o of p.bindings!.operations) {
            delete o.finalizationFormat;
            o.slotKeys = o.slotKeys.filter((k) => retained.has(k));
          }
          p.internalCleanup = entries
            .filter((e) => e !== thumb)
            .map((e) =>
              e.kind === "NORMALIZED" ? { ...e, format: "TEXT" } : e,
            );
          return p;
        };
        // Raw canonical legacy TEXT data contract; not a TEXT native/provider proof.
        const old = await textPlan();
        await f.ledger.prepare(old);
        await activeBound(f, old);
        expect(await evolveOwnedTestVideoSchema(f.tracked, f.options)).toBe(
          "UPGRADED",
        );
        const current = await textPlan();
        await f.ledger.prepare(current);
        await activeBound(f, current);
        await f.refsGone();
      }),
    180000,
  );
  it(
    "enforces linked VIDEO source3MiB in the evolved guard below JS using a valid cap control",
    () =>
      fixture(async (f) => {
        await evolveOwnedTestVideoSchema(f.tracked, f.options);
        for (const size of [3145728, 3145729]) {
          const p = await plan(f, true),
            source = (p.internalCleanup as any[]).find(
              (e) => e.kind === "SOURCE",
            );
          let reached = false,
            code: string | undefined;
          const raw = {
            connect: async () => {
              const c = await f.pool.connect();
              return {
                query: async (sql: string, values?: unknown[]) => {
                  const v = values ? [...values] : undefined;
                  if (
                    v &&
                    sql.startsWith(
                      "INSERT INTO phase30_test_execution.request_candidates",
                    ) &&
                    v[2] === "PUT" &&
                    String(v[3]).endsWith("/content")
                  )
                    v[5] = size;
                  if (
                    v &&
                    sql.startsWith(
                      "INSERT INTO phase30_test_execution.bound_operations(",
                    ) &&
                    v[1] === source.creatorOperationKey
                  )
                    v[3] = size;
                  if (
                    v &&
                    sql.startsWith(
                      "INSERT INTO phase30_test_execution.internal_cleanup_entries",
                    ) &&
                    v[2] === "SOURCE"
                  ) {
                    v[12] = size;
                    reached = true;
                  }
                  try {
                    return await c.query(
                      sql.split("phase30_test_execution").join(f.schema),
                      v,
                    );
                  } catch (e) {
                    code = (e as any).code;
                    throw e;
                  }
                },
                release: () => c.release(),
              };
            },
          } as unknown as Pool;
          const action = new RunLedger(raw).prepare(p);
          if (size === 3145728) await expect(action).resolves.toBeUndefined();
          else {
            await expect(action).rejects.toThrow();
            expect(code).toBe("P0001");
          }
          expect(reached).toBe(true);
        }
      }),
    180000,
  );
  it("cleans only the failing setup original pool/schema after actual first DDL rejects", async () => {
    const neighbor = await setup();
    try {
      const observed: {
        schema?: string;
        created?: boolean;
        ddlCalls?: number;
        poolEnded?: boolean;
        ddlError?: unknown;
      } = {};
      const original = await setup({ firstDdl: true, observed }).catch(
        (error) => error,
      );
      expect(original).toBe(observed.ddlError);
      expect(original).toMatchObject({ code: "42601" });
      expect(observed.created).toBe(true);
      expect(observed.ddlCalls).toBe(1);
      expect(observed.poolEnded).toBe(true);
      expect(observed.schema).toMatch(/^phase30_evolution_[a-f0-9]{32}$/);
      expect(observed.schema).not.toBe(neighbor.schema);
      expect(
        (
          await db.pool.query(
            "SELECT nspname FROM pg_namespace WHERE nspname=$1",
            [observed.schema],
          )
        ).rows,
      ).toEqual([]);
      expect((await neighbor.pool.query("SELECT 1 AS live")).rows[0].live).toBe(
        1,
      );
      expect(
        (
          await db.pool.query(
            "SELECT nspname FROM pg_namespace WHERE nspname=$1",
            [neighbor.schema],
          )
        ).rows,
      ).toHaveLength(1);
      expect(owned.debt().map((e) => (e as { schema: string }).schema)).toEqual(
        [neighbor.schema],
      );
    } finally {
      await owned.cleanup(neighbor.handle);
    }
    expect(owned.debt()).toEqual([]);
  }, 180000);
});
