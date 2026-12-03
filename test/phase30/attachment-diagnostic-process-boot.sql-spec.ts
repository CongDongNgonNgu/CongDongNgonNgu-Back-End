import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { SqlHarness } from "../phase22/sql-harness";
import { RunLedger } from "../../src/attachments/test-admission/run-ledger";
import { RUN_LEDGER_DDL } from "../../src/attachments/test-admission/run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
import {
  ActivationControlRepository,
  type OperatorReceipt,
} from "../../src/attachments/test-admission/activation-control";
import {
  DiagnosticProcessBoot,
  type DiagnosticBootOptions,
} from "../../src/attachments/test-admission/diagnostic-process-boot";
import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "./pinned-plan-fixture";
/** Owned SQL coordinator/transaction proof ONLY. The Jest loader/platform identity is
 * explicitly replaced with synthetic TEST fixture values. This is NOT proof of clean
 * deployed diagnostic startup, an externally observed receipt or native HTTP composition. */
describe("diagnostic process activation in owned SQL", () => {
  const db = new SqlHarness();
  const boots: DiagnosticProcessBoot[] = [];
  let closeTask: Promise<void> | undefined;
  const closeOriginal = () => (closeTask ??= db.close());
  const keys = [
    "NODE_ENV",
    "RENDER_SERVICE_ID",
    "RENDER_GIT_BRANCH",
    "RENDER_GIT_COMMIT",
    "NODE_OPTIONS",
    "NODE_PATH",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "ATTACHMENTS_ENABLED",
    "ATTACHMENTS_IMAGE_ENABLED",
    "ATTACHMENTS_VIDEO_ENABLED",
    "ATTACHMENTS_TEXT_ENABLED",
  ];
  let saved: Record<string, string | undefined>,
    platform: PropertyDescriptor,
    arch: PropertyDescriptor,
    argv: PropertyDescriptor;
  beforeAll(async () => {
    try {
      await db.open();
      if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
        throw Error("UNOWNED_BOOT_SCHEMA");
      await db.pool.query(
        RUN_LEDGER_DDL.split("phase30_test_execution").join(db.schema),
      );
      await db.pool.query(
        ACTIVATION_CONTROL_DDL.split("phase30_test_execution").join(db.schema),
      );
    } catch (original) {
      try {
        await closeOriginal();
      } catch (cleanup) {
        throw new AggregateError(
          [original, cleanup],
          "BOOT_FIXTURE_SETUP_DEBT",
        );
      }
      throw original;
    }
  }, 180000);
  afterAll(async () => closeOriginal());
  beforeEach(() => {
    const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
    saved = {};
    for (const k of keys) {
      saved[k] = process.env[k];
      const v = (f.env as Record<string, string | undefined>)[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    arch = Object.getOwnPropertyDescriptor(process, "arch")!;
    argv = Object.getOwnPropertyDescriptor(process, "execArgv")!;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    Object.defineProperty(process, "arch", { ...arch, value: "x64" });
    Object.defineProperty(process, "execArgv", { ...argv, value: [] });
  });
  afterEach(() => {
    for (const b of boots.splice(0)) b.stop();
    Object.defineProperty(process, "platform", platform);
    Object.defineProperty(process, "arch", arch);
    Object.defineProperty(process, "execArgv", argv);
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  function scoped(
    hook?: (c: PoolClient, sql: string, values?: unknown[]) => Promise<any>,
  ): Pool {
    return {
      connect: async () => {
        const c = await db.pool.connect();
        return {
          query: (sql: string, values?: unknown[]) => {
            const s = sql.split("phase30_test_execution").join(db.schema);
            return hook ? hook(c, s, values) : c.query(s, values);
          },
          release: () => c.release(),
        };
      },
    } as unknown as Pool;
  }
  async function fixture(
    hook?: (c: PoolClient, sql: string, values?: unknown[]) => Promise<any>,
  ) {
    const now = (await db.pool.query("SELECT clock_timestamp() t")).rows[0]
      .t as Date;
    const root = createControlledImagePlanRoot(true);
    root.envelope.runId = randomUUID();
    root.envelope.activationId = randomUUID();
    root.envelope.notBefore = new Date(now.getTime() - 1000).toISOString();
    root.envelope.expiresAt = new Date(now.getTime() + 90000).toISOString();
    const f = createPinnedPlanOptions(root),
      manifest = f.manifest,
      activation = {
        ...f.activation,
        expectedManifestSha256: createHash("sha256")
          .update(manifest)
          .digest("hex"),
      },
      pool = scoped(hook);
    const options: DiagnosticBootOptions = {
      pool,
      manifest,
      activation,
      config: f.config,
    };
    const boot = new DiagnosticProcessBoot(options);
    boots.push(boot);
    return {
      boot,
      options,
      controls: new ActivationControlRepository(scoped()),
    };
  }
  async function store(
    f: Awaited<ReturnType<typeof fixture>>,
    otherBoot?: string,
  ) {
    const tuple = {
      ...f.boot.identity()!,
      ...(otherBoot ? { bootId: otherBoot } : {}),
    };
    await f.controls.arm(tuple);
    const observed = (await db.pool.query("SELECT clock_timestamp() t")).rows[0]
      .t as Date;
    const r: OperatorReceipt = {
      service: tuple.service,
      branch: tuple.branch,
      sha: tuple.sourceSha,
      manifestSha256: tuple.manifestSha256,
      deploymentId: tuple.deploymentId,
      bootId: tuple.bootId,
      observedAt: observed.toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    };
    await f.controls.storeReceipt(tuple, r);
    return tuple;
  }
  async function states(runId: string) {
    return (
      await db.pool.query(
        'SELECT r.state run_state,c.state control_state,c.boot_id control_boot,r.boot_id run_boot,r.counters FROM "' +
          db.schema +
          '".runs r JOIN "' +
          db.schema +
          '".activation_controls c USING(run_id) WHERE r.run_id=$1',
        [runId],
      )
    ).rows[0];
  }
  it("prepares, externally arms/stores and atomically activates the exact original boot", async () => {
    const f = await fixture();
    await f.boot.start();
    const tuple = await store(f);
    const cap = await f.boot.activate();
    expect(cap).not.toBeNull();
    const c = f.boot.claimComposition(cap!);
    expect(c.ledger.requireControlled(c.active)).toBe(c.active);
    expect(c.active.bootId).toBe(tuple.bootId);
    expect(await states(tuple.runId)).toMatchObject({
      run_state: "ACTIVE",
      control_state: "CONSUMED",
      control_boot: tuple.bootId,
      run_boot: tuple.bootId,
    });
    expect(() => f.boot.claimComposition({ ...cap! })).toThrow();
  }, 90000);
  it("a foreign boot receipt stays unconsumed and restart cannot adopt prepared history", async () => {
    const f = await fixture();
    await f.boot.start();
    const tuple = await store(f, randomUUID());
    expect(await f.boot.activate()).toBeNull();
    expect(await states(tuple.runId)).toMatchObject({
      run_state: "PREPARED",
      control_state: "RECEIPT_STORED",
      control_boot: tuple.bootId,
      run_boot: null,
    });
    const restarted = new DiagnosticProcessBoot(f.options);
    boots.push(restarted);
    expect(restarted.identity()!.bootId).not.toBe(f.boot.identity()!.bootId);
    await expect(restarted.start()).rejects.toThrow("TEST_DIAGNOSTIC_BOOT");
    expect(restarted.state).toBe("DEBT");
    expect(await states(tuple.runId)).toMatchObject({
      run_state: "PREPARED",
      control_state: "RECEIPT_STORED",
    });
  }, 90000);
  it("lost actual activation COMMIT ACK retains durable CONSUMED/ACTIVE without capability or retry", async () => {
    let activation = false,
      lost = false;
    const f = await fixture(async (c, sql, v) => {
      if (sql.includes("SET state='CONSUMED'")) activation = true;
      const result = await c.query(sql, v);
      if (sql === "COMMIT" && activation && !lost) {
        lost = true;
        throw Error("OWNED_ACTIVATION_ACK_LOST");
      }
      return result;
    });
    await f.boot.start();
    const t = await store(f);
    await expect(f.boot.activate()).rejects.toThrow("TEST_DIAGNOSTIC_BOOT");
    expect(lost).toBe(true);
    expect(f.boot.state).toBe("DEBT");
    expect(await states(t.runId)).toMatchObject({
      run_state: "ACTIVE",
      control_state: "CONSUMED",
      run_boot: t.bootId,
    });
    await expect(f.boot.activate()).rejects.toThrow();
    expect(() => f.boot.claimComposition({} as never)).toThrow();
  }, 90000);
  it("stop after actual activation COMMIT before ACK delivery never publishes a composition", async () => {
    let activation = false,
      stopped = false;
    let original: DiagnosticProcessBoot;
    let releaseACK!: () => void, committed!: () => void;
    const heldACK = new Promise<void>((resolve) => {
      releaseACK = resolve;
    });
    const actualCOMMIT = new Promise<void>((resolve) => {
      committed = resolve;
    });
    const activateOriginal = RunLedger.prototype.activateControlled;
    let originalTask: ReturnType<RunLedger["activateControlled"]> | undefined;
    // Observe the exact original Promise. No fabricated handle/ACK/settlement.
    const observation = jest
      .spyOn(RunLedger.prototype, "activateControlled")
      .mockImplementation(function (this: RunLedger, input: unknown) {
        originalTask = activateOriginal.call(this, input);
        return originalTask;
      });
    try {
      const f = await fixture(async (c, sql, v) => {
        if (sql.includes("SET state='CONSUMED'")) activation = true;
        const result = await c.query(sql, v);
        if (sql === "COMMIT" && activation && !stopped) {
          stopped = true;
          original.stop();
          committed();
          await heldACK;
        }
        return result;
      });
      original = f.boot;
      await original.start();
      const t = await store(f);
      const foreground = original.activate();
      // If activation fails before the real COMMIT barrier, surface that error.
      await Promise.race([
        actualCOMMIT,
        foreground.then(
          () => {
            throw Error("ACTIVATION_BARRIER_NOT_REACHED");
          },
          (error) => {
            if (!stopped) throw error;
            return actualCOMMIT;
          },
        ),
      ]);
      await expect(foreground).rejects.toThrow("TEST_DIAGNOSTIC_BOOT");
      expect(stopped).toBe(true);
      expect(original.state).toBe("STOPPING");
      expect(await states(t.runId)).toMatchObject({
        run_state: "ACTIVE",
        control_state: "CONSUMED",
      });
      expect(() => original.claimComposition({} as never)).toThrow();
      expect(originalTask).toBeDefined();
      releaseACK();
      await originalTask;
      expect(original.state).toBe("STOPPED");
      expect(() => original.claimComposition({} as never)).toThrow();
    } finally {
      releaseACK();
      await originalTask?.catch(() => undefined);
      observation.mockRestore();
    }
  }, 90000);
});
