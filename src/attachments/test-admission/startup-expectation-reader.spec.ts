/** Synthetic actual-process descriptors and pg driver callbacks only. Public dummy URL is never contacted. */
const crypto: typeof import("node:crypto") = require("node:crypto");
const driver = {
  pools: [] as any[],
  clients: [] as any[],
  connectHook: undefined as undefined | (() => void),
  endHook: undefined as undefined | (() => void),
};
jest.mock("pg", () => {
  class Client extends require("node:events").EventEmitter {
    connect(cb: any) {
      (this as any).connected = cb;
    }
    query(text: any, values: any, cb: any) {
      (this as any).queries ??= [];
      (this as any).queries.push({ text, values, cb });
    }
  }
  class Pool extends require("node:events").EventEmitter {
    config: any;
    pending: any[] = [];
    endCallback: any;
    constructor(config: any) {
      super();
      this.config = config;
      driver.pools.push(this);
    }
    connect(cb: any) {
      const c = new this.config.Client();
      driver.clients.push(c);
      this.pending.push({ client: c, cb });
      c.connect(() => {});
      driver.connectHook?.();
    }
    end(cb: any) {
      this.endCallback = cb;
      driver.endHook?.();
    }
  }
  return { Pool, Client };
});
import {
  createDiagnosticStartupExpectation,
  STARTUP_EXPECTATION_SELECT,
} from "./startup-expectation-reader";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
const create = createDiagnosticStartupExpectation as any;
const keys = [
  "NODE_ENV",
  "PHASE30_TEST_RUNTIME",
  "PHASE30_TEST_ARTIFACT_SHA",
  "INVOCATION_ID",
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
  "DATABASE_URL",
  "NODE_TLS_REJECT_UNAUTHORIZED",
];
let saved: Record<string, string | undefined>,
  platform: PropertyDescriptor,
  arch: PropertyDescriptor,
  argv: PropertyDescriptor,
  now: number;
const originals: any[] = [];
function input() {
  const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
  return {
    activation: {
      expectedSourceSha: f.activation.expectedSourceSha,
      expectedManifestSha256: f.activation.expectedManifestSha256,
    },
    manifest: f.manifest,
    config: f.config,
  };
}
function owner(options: any = input()) {
  const o = create(options);
  if (o) originals.push(o);
  return o;
}
async function until(check: () => boolean) {
  for (let n = 0; n < 35; n++) {
    if (check()) return;
    await Promise.resolve();
  }
  throw Error("ORIGINAL_NOT_REACHED");
}
function deliver(index = 0) {
  const p = driver.pools.at(-1),
    e = p.pending[index];
  e.client.release = jest.fn();
  e.cb(undefined, e.client, e.client.release);
  return e.client;
}
async function query(raw: any, n: number, rows: any[] = []) {
  await until(() => raw.queries?.length > n);
  raw.queries[n].cb(undefined, { rows, rowCount: rows.length });
}
function row(o: any, patch: any = {}) {
  const i = o.identity();
  return {
    ...i,
    expectedDeploymentId: "dep-independent-observation",
    processorResourcesSha256: "d".repeat(64),
    observedAt: new Date(now).toISOString(),
    ...patch,
  };
}
function selected(o: any, patch: any = {}) {
  return { entry: row(o, patch), observed_at: new Date(now), ...{} };
}
async function tx(o: any, rows: any[]) {
  const task = o.read(),
    raw = deliver();
  await query(raw, 0);
  await query(raw, 1);
  await query(raw, 2);
  await query(raw, 3, rows);
  await query(raw, 4);
  return { task, raw };
}
beforeEach(() => {
  driver.connectHook = undefined;
  driver.endHook = undefined;
  driver.pools.length = 0;
  driver.clients.length = 0;
  const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
  now = f.nowMs!;
  saved = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    const v = (f.env as Record<string, string | undefined>)[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  process.env.DATABASE_URL =
    "postgresql://fixture:public-dummy@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
  platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  argv = Object.getOwnPropertyDescriptor(process, "execArgv")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  Object.defineProperty(process, "arch", { ...arch, value: "x64" });
  Object.defineProperty(process, "execArgv", { ...argv, value: [] });
  jest.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  for (const o of originals.splice(0)) o.stop();
  jest.restoreAllMocks();
  Object.defineProperty(process, "platform", platform);
  Object.defineProperty(process, "arch", arch);
  Object.defineProperty(process, "execArgv", argv);
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
it("absent activation reads no other input and creates no UUID or Pool", () => {
  const hook = jest.fn(),
    uuid = jest.spyOn(crypto, "randomUUID");
  expect(
    create(
      Object.defineProperty({}, "manifest", { get: hook, enumerable: true }),
    ),
  ).toBeNull();
  expect(hook).not.toHaveBeenCalled();
  expect(uuid).not.toHaveBeenCalled();
  expect(driver.pools).toHaveLength(0);
});
it("creates one original frozen waiting identity only after cold success without connecting", () => {
  const options = input(),
    uuid = jest.spyOn(crypto, "randomUUID"),
    o = owner(options);
  expect(uuid).toHaveBeenCalledTimes(1);
  expect(o.identity().waitingNonce).toMatch(/^[a-f0-9-]{36}$/);
  expect(Object.isFrozen(o.identity())).toBe(true);
  expect(driver.pools).toHaveLength(1);
  expect(driver.pools[0].pending).toHaveLength(0);
  expect(o.identity()).not.toHaveProperty("bootId");
  expect(o.identity()).not.toHaveProperty("expectedDeploymentId");
});
it.each([
  "env",
  "platform",
  "argv",
  "nowMs",
  "nonce",
  "pool",
  "factory",
  "receipt",
])("rejects injected %s before UUID/Pool", (key) => {
  const options = { ...input(), [key]: "forged" },
    uuid = jest.spyOn(crypto, "randomUUID");
  expect(() => owner(options)).toThrow("TEST_STARTUP_EXPECTATION");
  expect(uuid).not.toHaveBeenCalled();
  expect(driver.pools).toHaveLength(0);
});
it.each(["length", "valueOf", "getter", "proxy", "hash", "flags", "target"])(
  "rejects invalid cold %s before creating any Pool",
  (kind) => {
    const options = input(),
      hook = jest.fn(() => {
        throw Error("HOOK");
      });
    if (kind === "length")
      Object.defineProperty(options.manifest, "length", { get: hook });
    if (kind === "valueOf")
      Object.defineProperty(options.manifest, "valueOf", { value: hook });
    if (kind === "getter")
      Object.defineProperty(options, "config", { get: hook, enumerable: true });
    if (kind === "hash") options.manifest[0] = 0;
    if (kind === "flags") process.env.ATTACHMENTS_ENABLED = "true";
    if (kind === "target")
      process.env.DATABASE_URL = "postgresql://postgres@foreign.invalid/neondb";
    expect(() =>
      owner(kind === "proxy" ? new Proxy(options, { get: hook }) : options),
    ).toThrow("TEST_STARTUP_EXPECTATION");
    expect(hook).not.toHaveBeenCalled();
    expect(driver.pools).toHaveLength(0);
  },
);
it("uses fixed exact SELECT and returns one original inert delivery only after original COMMIT", async () => {
  const o = owner(),
    { task, raw } = await tx(o, [selected(o)]),
    token = await task;
  expect(raw.queries[0].text).toBe("BEGIN READ ONLY");
  expect(raw.queries[3].text).toBe(STARTUP_EXPECTATION_SELECT);
  expect(raw.queries[3].values).toContain(o.identity().waitingNonce);
  expect(raw.queries[4].text).toBe("COMMIT");
  expect(raw.release).toHaveBeenCalledTimes(1);
  expect(() => o.claimDelivery({ ...token })).toThrow();
  expect(o.claimDelivery(token)).toMatchObject({
    ...row(o),
    expectedDeploymentId: "dep-independent-observation",
  });
  expect(() => o.claimDelivery(token)).toThrow();
  await expect(o.read()).rejects.toThrow();
});
it("absence permits a later read without changing nonce or renewing original window", async () => {
  const o = owner(),
    identity = o.identity(),
    a = await tx(o, []);
  expect(await a.task).toBeNull();
  expect(o.identity()).toBe(identity);
  const b = o.read();
  expect(driver.pools[0].pending).toHaveLength(2);
  o.stop();
  void b.catch(() => {});
});
it.each([
  "waitingNonce",
  "sourceSha",
  "manifestSha256",
  "runId",
  "service",
  "branch",
  "expectedDeploymentId",
  "stale",
  "future",
  "extra",
])(
  "rejects foreign/stale expectation %s and never yields a grant",
  async (kind) => {
    const o = owner(),
      patch: any =
        kind === "stale"
          ? { observedAt: new Date(now - 300001).toISOString() }
          : kind === "future"
            ? { observedAt: new Date(now + 1).toISOString() }
            : kind === "extra"
              ? { extra: true }
              : { [kind]: "foreign" },
      task = o.read(),
      raw = deliver();
    void task.catch(() => {});
    await query(raw, 0);
    await query(raw, 1);
    await query(raw, 2);
    await query(raw, 3, [selected(o, patch)]);
    await until(() => raw.queries.length === 5);
    expect(raw.queries[4].text).toBe("ROLLBACK");
    await query(raw, 4);
    await expect(task).rejects.toThrow("TEST_STARTUP_EXPECTATION");
    expect(() => o.claimDelivery({})).toThrow();
  },
);

it("rejects unsafe actual TLS before nonce or Pool", () => {
  const options = input();
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const uuid = jest.spyOn(crypto, "randomUUID");
  expect(() => owner(options)).toThrow("TEST_STARTUP_EXPECTATION");
  expect(uuid).not.toHaveBeenCalled();
  expect(driver.pools).toHaveLength(0);
});
it("new process reader cannot consume an original delivery and has a distinct original nonce", async () => {
  const a = owner();
  const task = a.read(),
    raw = deliver();
  await query(raw, 0);
  await query(raw, 1);
  await query(raw, 2);
  await query(raw, 3, [selected(a)]);
  await query(raw, 4);
  const token = await task,
    b = owner();
  expect(a.identity().waitingNonce).not.toBe(b.identity().waitingNonce);
  expect(() => b.claimDelivery(token)).toThrow();
  expect(a.claimDelivery(token)).toEqual(row(a));
});
it.each(["flags", "expiry"])(
  "claim rechecks actual %s after acknowledged delivery",
  async (kind) => {
    const o = owner(),
      a = await tx(o, [selected(o)]),
      token = await a.task;
    if (kind === "flags") process.env.ATTACHMENTS_IMAGE_ENABLED = "true";
    else now = Date.parse(o.identity().expiresAt);
    expect(() => o.claimDelivery(token)).toThrow();
    expect(o.snapshot().state).toBe("STOPPED");
  },
);
it("rejects overlapping reads while original connect is pending; stop does not fabricate closure", async () => {
  const o = owner(),
    pending = o.read();
  void pending.catch(() => {});
  await expect(o.read()).rejects.toThrow();
  o.stop();
  await expect(pending).rejects.toThrow();
  expect(o.snapshot()).toMatchObject({
    state: "STOPPING",
    pendingOriginalTasks: 1,
  });
  const final = o.finishResourcePhase();
  let closed = false;
  void final.then(() => (closed = true));
  expect(driver.pools[0].endCallback).toBeUndefined();
  const raw = deliver();
  await until(() => raw.release.mock.calls.length === 1);
  expect(raw.queries).toBeUndefined();
  await until(() => !!driver.pools[0].endCallback);
  driver.pools[0].endCallback();
  await Promise.resolve();
  expect(closed).toBe(false);
  raw.emit("end");
  await final;
  expect(closed).toBe(true);
  expect(o.snapshot()).toMatchObject({
    state: "STOPPED",
    pendingOriginalTasks: 0,
  });
});
it("stopping during original BEGIN retains query and sends only cleanup ROLLBACK after its ACK", async () => {
  const o = owner(),
    pending = o.read(),
    raw = deliver();
  void pending.catch(() => {});
  await until(() => raw.queries?.length === 1);
  o.stop();
  await expect(pending).rejects.toThrow();
  expect(raw.release).not.toHaveBeenCalled();
  await query(raw, 0);
  await until(() => raw.queries.length === 2);
  expect(raw.queries[1].text).toBe("ROLLBACK");
  await query(raw, 1);
  await until(() => raw.release.mock.calls.length === 1);
  await until(() => o.snapshot().pendingOriginalTasks === 0);
});
it("stop after COMMIT sent rejects foreground but retains the original ACK and cannot mint late delivery", async () => {
  const o = owner(),
    pending = o.read(),
    raw = deliver();
  void pending.catch(() => {});
  await query(raw, 0);
  await query(raw, 1);
  await query(raw, 2);
  await query(raw, 3, [selected(o)]);
  await until(() => raw.queries.length === 5);
  o.stop();
  await expect(pending).rejects.toThrow();
  expect(raw.release).not.toHaveBeenCalled();
  expect(o.snapshot()).toMatchObject({
    state: "STOPPING",
    pendingOriginalTasks: 1,
  });
  await query(raw, 4);
  await until(() => raw.release.mock.calls.length === 1);
  expect(() => o.claimDelivery({})).toThrow();
  await until(() => o.snapshot().pendingOriginalTasks === 0);
});
it("unknown COMMIT retains debt and never allows a second read or delivery", async () => {
  const o = owner(),
    pending = o.read(),
    raw = deliver();
  void pending.catch(() => {});
  await query(raw, 0);
  await query(raw, 1);
  await query(raw, 2);
  await query(raw, 3, [selected(o)]);
  await until(() => raw.queries.length === 5);
  raw.queries[4].cb(Error("ACK_UNKNOWN"));
  await until(() => raw.queries.length === 6);
  expect(raw.queries[5].text).toBe("ROLLBACK");
  await query(raw, 5);
  await expect(pending).rejects.toThrow();
  expect(o.snapshot().state).toBe("DEBT");
  await expect(o.read()).rejects.toThrow();
  expect(raw.release).toHaveBeenCalledTimes(1);
});
it.each(["duplicate", "serverExpired", "tableMissing"])(
  "rejects %s without delivery",
  async (kind) => {
    const o = owner(),
      pending = o.read(),
      raw = deliver();
    void pending.catch(() => {});
    await query(raw, 0);
    await query(raw, 1);
    await query(raw, 2);
    await until(() => raw.queries.length === 4);
    if (kind === "tableMissing") raw.queries[3].cb(Error("42P01"));
    else
      await query(
        raw,
        3,
        kind === "duplicate"
          ? [selected(o), selected(o)]
          : [{ ...selected(o), observed_at: new Date(o.identity().expiresAt) }],
      );
    await until(() => raw.queries.length === 5);
    expect(raw.queries[4].text).toBe("ROLLBACK");
    await query(raw, 4);
    await expect(pending).rejects.toThrow();
    expect(() => o.claimDelivery({})).toThrow();
  },
);

it.each(["dep-UPPER", "dep-under_score", "dep-" + "a".repeat(81)])(
  "uses original Boot deployment grammar: rejects %s",
  async (expectedDeploymentId) => {
    const o = owner(),
      pending = o.read(),
      raw = deliver();
    void pending.catch(() => {});
    await query(raw, 0);
    await query(raw, 1);
    await query(raw, 2);
    await query(raw, 3, [selected(o, { expectedDeploymentId })]);
    await until(() => raw.queries.length === 5);
    expect(raw.queries[4].text).toBe("ROLLBACK");
    await query(raw, 4);
    await expect(pending).rejects.toThrow();
  },
);
it("registers original reader before a driver can reenter finalization at connect dispatch", async () => {
  const o = owner();
  let seen = 0,
    final: Promise<any> | undefined;
  driver.connectHook = () => {
    seen = o.snapshot().pendingOriginalTasks;
    final = o.finishResourcePhase();
    void final!.catch(() => {});
  };
  const pending = o.read();
  void pending.catch(() => {});
  expect(seen).toBe(1);
  expect(driver.pools[0].endCallback).toBeUndefined();
  const raw = deliver();
  await until(() => raw.release.mock.calls.length === 1);
  await until(() => !!driver.pools[0].endCallback);
  driver.pools[0].endCallback();
  raw.emit("end");
  await final;
  await expect(pending).rejects.toThrow();
});
it("monotonic expiry denies claim even if wall clock stays within the original window", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    o = owner(),
    a = await tx(o, [selected(o)]),
    token = await a.task;
  mono += 600001;
  expect(() => o.claimDelivery(token)).toThrow();
  clock.mockRestore();
});

it("Render startup cannot select the component-owned localhost CI transport", () => {
  const options = input();
  process.env.DATABASE_URL =
    "postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci";
  const uuid = jest.spyOn(crypto, "randomUUID");
  expect(() => owner(options)).toThrow("TEST_STARTUP_EXPECTATION");
  expect(uuid).not.toHaveBeenCalled();
  expect(driver.pools).toHaveLength(0);
});
it("waiting identity retains the reviewed fixed schema version", () => {
  expect(owner().identity().schema).toBe(1);
});
it.each(["COMMIT", "claim"])(
  "cannot hand off observation aged past five minutes during %s",
  async (stage) => {
    let mono = 100;
    const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
      o = owner(),
      pending = o.read(),
      raw = deliver();
    void pending.catch(() => {});
    await query(raw, 0);
    await query(raw, 1);
    await query(raw, 2);
    await query(raw, 3, [
      selected(o, { observedAt: new Date(now - 299000).toISOString() }),
    ]);
    await until(() => raw.queries.length === 5);
    if (stage === "COMMIT") mono = 1101;
    await query(raw, 4);
    if (stage === "COMMIT") await expect(pending).rejects.toThrow();
    else {
      const token = await pending;
      mono = 1101;
      expect(() => o.claimDelivery(token)).toThrow();
    }
    expect(o.snapshot().state).toBe("STOPPED");
    clock.mockRestore();
  },
);
it.each(["BEGIN", "SELECT"])(
  "cannot reuse same original PG owner after %s driver failure",
  async (stage) => {
    const o = owner(),
      pending = o.read(),
      raw = deliver();
    void pending.catch(() => {});
    if (stage === "BEGIN") {
      await until(() => raw.queries?.length === 1);
      raw.queries[0].cb(Error("CONNECTION_OR_TIMEOUT"));
    } else {
      await query(raw, 0);
      await query(raw, 1);
      await query(raw, 2);
      await until(() => raw.queries.length === 4);
      raw.queries[3].cb(Error("42P01"));
      await query(raw, 4);
    }
    await expect(pending).rejects.toThrow();
    expect(o.snapshot().pg.state).toBe("DEBT");
    const count = driver.pools[0].pending.length,
      retry = o.read();
    void retry.catch(() => {});
    expect(driver.pools[0].pending).toHaveLength(count);
    await expect(retry).rejects.toThrow();
    expect(o.snapshot().state).toBe("DEBT");
  },
);
it("cannot claim an acknowledged delivery after its original PG resource reports error", async () => {
  const o = owner(),
    a = await tx(o, [selected(o)]),
    token = await a.task;
  a.raw.emit("error", Error("ORIGINAL_RESOURCE_ERROR"));
  expect(o.snapshot().pg.state).toBe("DEBT");
  expect(() => o.claimDelivery(token)).toThrow("TEST_STARTUP_EXPECTATION");
  expect(o.snapshot().state).toBe("DEBT");
  expect(driver.pools).toHaveLength(1);
});
import { DiagnosticProcessBoot } from "./diagnostic-process-boot";
import { RunLedger } from "./run-ledger";
import { ActivationControlRepository } from "./activation-control";
function readyBoot(b: DiagnosticProcessBoot) {
  const t = b.identity()!;
  return {
    tuple: t,
    runState: "PREPARED",
    state: "RECEIPT_STORED",
    armedAt: new Date(now - 1000).toISOString(),
    receiptStoredAt: new Date(now).toISOString(),
    consumedAt: null,
    receipt: {
      service: t.service,
      branch: t.branch,
      sha: t.sourceSha,
      manifestSha256: t.manifestSha256,
      deploymentId: t.deploymentId,
      bootId: t.bootId,
      observedAt: new Date(now).toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    },
  };
}
async function tokenOwner() {
  const o = owner(),
    a = await tx(o, [selected(o)]);
  return { o, token: await a.task, raw: a.raw };
}
it("claimBoot consumes only the same original delivery and never constructs a second Pool", async () => {
  const { o, token } = await tokenOwner(),
    foreign = owner();
  expect(() => foreign.claimBoot(token)).toThrow();
  expect(() => o.claimBoot({ ...token })).toThrow();
  const pools = driver.pools.length,
    pair = o.claimBoot(token);
  expect(pair.boot).toBeInstanceOf(DiagnosticProcessBoot);
  const { schema: _schema, waitingNonce: _nonce, ...bootTuple } = o.identity();
  expect(pair.boot.identity()).toMatchObject({
    ...bootTuple,
    deploymentId: row(o).expectedDeploymentId,
  });
  expect(pair.boot.identity().bootId).not.toBe(o.identity().waitingNonce);
  expect(pair.boot.identity()).not.toHaveProperty("waitingNonce");
  expect(Object.isFrozen(pair)).toBe(true);
  expect(Object.keys(pair.binding)).toHaveLength(0);
  expect(pair).not.toHaveProperty("sql");
  expect(driver.pools).toHaveLength(pools);
  expect(() => o.claimBoot(token)).toThrow();
  expect(() => o.claimDelivery(token)).toThrow();
  o.stop();
  expect(pair.boot.state).toBe("STOPPED");
});
it("Boot prepare uses the same owner SQL and finalization waits for its original connect/rollback", async () => {
  const { o, token, raw: first } = await tokenOwner(),
    pair = o.claimBoot(token),
    pending = pair.boot.start();
  void pending.catch(() => {});
  expect(driver.pools).toHaveLength(1);
  expect(driver.pools[0].pending).toHaveLength(2);
  const final = o.finishResourcePhase();
  void final.catch(() => {});
  await expect(pending).rejects.toThrow();
  expect(driver.pools[0].endCallback).toBeUndefined();
  const raw = deliver(1);
  await until(() => raw.queries?.length === 1);
  await query(raw, 0);
  await until(() => raw.queries.length === 2);
  expect(raw.queries[1].text).toBe("SET LOCAL statement_timeout='3000ms'");
  raw.queries[1].cb(Error("PREPARE_FAILED"));
  await query(raw, 2);
  await until(() => raw.release.mock.calls.length === 1);
  await until(() => !!driver.pools[0].endCallback);
  driver.pools[0].endCallback();
  first.emit("end");
  raw.emit("end");
  await expect(final).rejects.toThrow();
  expect(pair.boot.state).toBe("DEBT");
});
it("redeemed Boot does not inherit observation-age ceiling and cannot renew original monotonic window", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    o = owner(),
    a = await tx(o, [
      selected(o, { observedAt: new Date(now - 299000).toISOString() }),
    ]),
    token = await a.task,
    pair = o.claimBoot(token);
  mono = 1200;
  expect(pair.boot.state).toBe("COLD");
  mono = 600101;
  await expect(o.read()).rejects.toThrow();
  expect(pair.boot.state).toBe("STOPPED");
  clock.mockRestore();
});
it("late actual construction never publishes a Boot pair and consumes the original delivery", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    { o, token } = await tokenOwner(),
    uuid = jest.spyOn(crypto, "randomUUID").mockImplementation(() => {
      mono += 600001;
      return "11111111-1111-4111-8111-111111111111";
    });
  expect(() => o.claimBoot(token)).toThrow();
  expect(() => o.claimBoot(token)).toThrow();
  expect(uuid).toHaveBeenCalledTimes(1);
  expect(driver.pools).toHaveLength(1);
  clock.mockRestore();
});
it("post-export finalization never ends PG without an original fixed assembly drain", async () => {
  const { o, token } = await tokenOwner(),
    pair = o.claimBoot(token);
  jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue();
  jest
    .spyOn(ActivationControlRepository.prototype, "inspectExact")
    .mockResolvedValue(readyBoot(pair.boot) as any);
  jest
    .spyOn(RunLedger.prototype, "activateControlled")
    .mockResolvedValue(
      Object.freeze({ ...pair.boot.identity(), mode: "CONTROLLED" }) as any,
    );
  await pair.boot.start();
  const ticket = await pair.boot.activate();
  pair.boot.claimComposition(ticket!);
  await expect(o.finishResourcePhase()).rejects.toThrow();
  expect(pair.boot.state).toBe("DEBT");
  expect(driver.pools[0].endCallback).toBeUndefined();
  expect(o.snapshot().state).toBe("DEBT");
});

it.each(["knownACK", "lostACK"])(
  "reader joins original activation %s after foreground stop before ending same owner",
  async (outcome) => {
    const { o, token, raw } = await tokenOwner(),
      pair = o.claimBoot(token);
    jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue();
    jest
      .spyOn(ActivationControlRepository.prototype, "inspectExact")
      .mockResolvedValue(readyBoot(pair.boot) as any);
    let resolve!: (v: any) => void, reject!: (e: any) => void;
    const actual = new Promise<any>((a, b) => {
        resolve = a;
        reject = b;
      }),
      activate = jest
        .spyOn(RunLedger.prototype, "activateControlled")
        .mockReturnValue(actual);
    await pair.boot.start();
    const pending = pair.boot.activate();
    void pending.catch(() => {});
    await until(() => activate.mock.calls.length === 1);
    const final = o.finishResourcePhase();
    void final.catch(() => {});
    await expect(pending).rejects.toThrow();
    expect(pair.boot.state).toBe("STOPPING");
    expect(driver.pools[0].endCallback).toBeUndefined();
    if (outcome === "knownACK")
      resolve({ ...pair.boot.identity(), mode: "CONTROLLED" });
    else reject(Error("ACK_UNKNOWN"));
    await until(() => !!driver.pools[0].endCallback);
    driver.pools[0].endCallback();
    raw.emit("end");
    if (outcome === "knownACK") {
      await final;
      expect(pair.boot.state).toBe("STOPPED");
    } else {
      await expect(final).rejects.toThrow();
      expect(pair.boot.state).toBe("DEBT");
    }
    expect(() => pair.boot.claimComposition({} as any)).toThrow();
  },
);
it("constructor failure consumes delivery and retains owner debt without a retry or replacement", async () => {
  const { o, token } = await tokenOwner(),
    uuid = jest.spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw Error("ENTROPY_FAILURE");
    });
  expect(() => o.claimBoot(token)).toThrow();
  expect(() => o.claimBoot(token)).toThrow();
  expect(uuid).toHaveBeenCalledTimes(1);
  expect(o.snapshot().state).toBe("DEBT");
  expect(driver.pools).toHaveLength(1);
});
it("claimBoot rechecks observation freshness rather than redeeming an old token", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    o = owner(),
    a = await tx(o, [
      selected(o, { observedAt: new Date(now - 299000).toISOString() }),
    ]),
    token = await a.task;
  mono = 1101;
  const uuid = jest.spyOn(crypto, "randomUUID");
  expect(() => o.claimBoot(token)).toThrow();
  expect(uuid).not.toHaveBeenCalled();
  expect(driver.pools).toHaveLength(1);
  clock.mockRestore();
});
it("redeemed Boot cannot extend the waiting original monotonic window after wall clock moves backward", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    o = owner(),
    a = await tx(o, [selected(o)]),
    token = await a.task,
    window = Date.parse(o.identity().expiresAt) - now;
  mono = 1100;
  now -= 1;
  const pair = o.claimBoot(token);
  mono = 100 + window;
  expect(pair.boot.state).toBe("STOPPED");
  const count = driver.pools[0].pending.length;
  await expect(pair.boot.start()).rejects.toThrow();
  expect(driver.pools[0].pending).toHaveLength(count);
  clock.mockRestore();
});
it("accepts only externally supplied closed processor resource digest in the original row", async () => {
  const o = owner(),
    pending = o.read(),
    raw = deliver();
  void pending.catch(() => {});
  await query(raw, 0);
  await query(raw, 1);
  await query(raw, 2);
  await query(raw, 3, [
    selected(o, { processorResourcesSha256: "d".repeat(64) }),
  ]);
  await until(() => raw.queries.length === 5);
  expect(raw.queries[4].text).toBe("COMMIT");
  await query(raw, 4);
  const token = await pending;
  expect(o.claimDelivery(token).processorResourcesSha256).toBe("d".repeat(64));
  expect(raw.queries[3].text).toContain(
    "'processorResourcesSha256',e.processor_resources_sha256",
  );
});
it.each([
  "missing",
  "uppercase",
  "short",
  "nonhex",
  "null",
  "undefined",
  "getter",
])(
  "rejects operator processor resource digest %s without invoking hooks",
  async (kind) => {
    const o = owner(),
      pending = o.read(),
      raw = deliver(),
      entry = row(o, { processorResourcesSha256: "d".repeat(64) }),
      hook = jest.fn();
    void pending.catch(() => {});
    if (kind === "missing") delete entry.processorResourcesSha256;
    else if (kind === "getter")
      Object.defineProperty(entry, "processorResourcesSha256", {
        enumerable: true,
        get: hook,
      });
    else
      entry.processorResourcesSha256 =
        kind === "uppercase"
          ? "D".repeat(64)
          : kind === "short"
            ? "d".repeat(63)
            : kind === "nonhex"
              ? "g".repeat(64)
              : kind === "null"
                ? null
                : undefined;
    await query(raw, 0);
    await query(raw, 1);
    await query(raw, 2);
    await query(raw, 3, [{ entry, observed_at: new Date(now) }]);
    await until(() => raw.queries.length === 5);
    expect(raw.queries[4].text).toBe("ROLLBACK");
    await query(raw, 4);
    await expect(pending).rejects.toThrow();
    expect(hook).not.toHaveBeenCalled();
    expect(() => o.claimBoot({})).toThrow();
  },
);
it("connected runtime stop joins real HTTP close before original modeled PG end ACK", async () => {
  const http = require("node:http"),
    s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise<void>((r) => s.close(r));
  const prior = process.env.PORT;
  process.env.PORT = String(p);
  const log = jest.spyOn(console, "info").mockImplementation(() => {});
  let runtime: any;
  try {
    runtime = await (
      require("./startup-expectation-reader") as any
    ).startDiagnosticRuntime(input());
    // Polling is now automatic: acknowledge its ORIGINAL absent-row transaction first.
    const raw = deliver();
    await query(raw,0);await query(raw,1);await query(raw,2);
    await query(raw,3,[]);await query(raw,4);
    await until(()=>raw.release.mock.calls.length===1);
    let endReached!: () => void;
    const actualEnd = new Promise<void>((resolve) => {
      endReached = resolve;
    });
    driver.endHook = endReached;
    const original = runtime.stop();
    let ended = false;
    void original.then(() => (ended = true));
    await actualEnd;
    expect(runtime.snapshot().http).toMatchObject({
      state: "CLOSED",
      sockets: 0,
      requests: 0,
      responses: 0,
    });
    expect(runtime.snapshot().reader.pg).toMatchObject({
      endRequested: true,
      endAcknowledged: false,
    });
    expect(ended).toBe(false);
    const acknowledge = driver.pools[0].endCallback;
    driver.pools[0].endCallback = undefined;
    acknowledge();
    raw.emit("end");
    const receipt = await original;
    expect(runtime.inspectClosure(receipt)).toBe(
      "OWNED_DIAGNOSTIC_WAITING_CLOSED",
    );
    expect(ended).toBe(true);
  } finally {
    log.mockRestore();
    if (prior === undefined) delete process.env.PORT;
    else process.env.PORT = prior;
    if (runtime) {
      driver.pools[0].endCallback?.();
      await runtime.stop();
    }
  }
});
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
function actualMigrationRows() {
  const dir = resolve("database/migrations");
  return readdirSync(dir)
    .filter((n) => n.endsWith(".sql") && !n.endsWith(".down.sql"))
    .sort()
    .map((filename) => ({
      filename,
      checksum: crypto
        .createHash("sha256")
        .update(
          readFileSync(join(dir, filename), "utf8")
            .replace(/\r\n/g, "\n")
            .replace(/\r/g, "\n"),
        )
        .digest("hex"),
    }));
}
async function beginOriginalPreflight(o: any, token: any) {
  const pair = o.claimBoot(token);
  let entered!: () => void;
  const connecting = new Promise<void>((r) => (entered = r));
  driver.connectHook = entered;
  const task = (
    require("./startup-expectation-reader") as any
  ).prepareDiagnosticBoot(pair.binding);
  void task.catch(() => {});
  await connecting;
  const raw = deliver(1);
  await query(raw, 0);
  await query(raw, 1);
  await query(raw, 2);
  await query(raw, 3, [
    {
      database_name: "neondb",
      schema_name: "public",
      server_version: 180001,
      transaction_read_only: "on",
    },
  ]);
  return { pair, task, raw };
}
it("fixed prepare awaits same-owner original migration preflight COMMIT before Boot.prepare", async () => {
  const { o, token } = await tokenOwner(),
    prepare = jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue(),
    a = await beginOriginalPreflight(o, token);
  expect(prepare).not.toHaveBeenCalled();
  await query(a.raw, 4, actualMigrationRows());
  await until(() => a.raw.queries.length === 6);
  expect(a.raw.queries[5].text).toBe("COMMIT");
  expect(prepare).not.toHaveBeenCalled();
  expect(a.raw.release).not.toHaveBeenCalled();
  await query(a.raw, 5);
  await a.task;
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(a.raw.release).toHaveBeenCalledTimes(1);
  expect(a.pair.boot.state).toBe("WAITING_RECEIPT");
  expect(driver.pools).toHaveLength(1);
  await expect(
    (require("./startup-expectation-reader") as any).prepareDiagnosticBoot(
      a.pair.binding,
    ),
  ).rejects.toThrow();
  expect(driver.pools[0].pending).toHaveLength(2);
});
it("migration mismatch seals original binding and aggregate debt without Boot admission", async () => {
  const { o, token } = await tokenOwner(),
    prepare = jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue(),
    a = await beginOriginalPreflight(o, token);
  const rows = actualMigrationRows();
  rows[0].checksum = "f".repeat(64);
  await query(a.raw, 4, rows);
  await until(() => a.raw.queries.length === 6);
  expect(a.raw.queries[5].text).toBe("ROLLBACK");
  await query(a.raw, 5);
  await expect(a.task).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
  expect(o.snapshot().state).toBe("DEBT");
  expect(a.pair.boot.state).toBe("STOPPED");
  await expect(
    (require("./startup-expectation-reader") as any).prepareDiagnosticBoot(
      a.pair.binding,
    ),
  ).rejects.toThrow();
  expect(driver.pools[0].pending).toHaveLength(2);
});
it("stop during original preflight COMMIT cannot end PG or prepare Boot before original ACK", async () => {
  const { o, token, raw: first } = await tokenOwner(),
    prepare = jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue(),
    a = await beginOriginalPreflight(o, token);
  await query(a.raw, 4, actualMigrationRows());
  await until(() => a.raw.queries.length === 6);
  const final = o.finishResourcePhase();
  void final.catch(() => {});
  await expect(a.task).rejects.toThrow();
  expect(a.raw.release).not.toHaveBeenCalled();
  expect(driver.pools[0].endCallback).toBeUndefined();
  expect(prepare).not.toHaveBeenCalled();
  await query(a.raw, 5);
  await until(() => !!driver.pools[0].endCallback);
  driver.pools[0].endCallback();
  first.emit("end");
  a.raw.emit("end");
  await expect(final).rejects.toThrow();
  expect(o.snapshot().state).toBe("DEBT");
  expect(a.raw.release).toHaveBeenCalledTimes(1);
});
it("copied/foreign binding cannot start source-file or SQL preflight", async () => {
  const fn = (require("./startup-expectation-reader") as any)
    .prepareDiagnosticBoot;
  expect(typeof fn).toBe("function");
  const { o, token } = await tokenOwner(),
    pair = o.claimBoot(token),
    open = jest.spyOn(require("node:fs/promises"), "open"),
    hook = jest.fn();
  for (const bad of [
    {},
    { ...pair.binding },
    Object.defineProperty({}, "binding", { get: hook }),
    new Proxy({}, { get: hook }),
  ])
    await expect(fn(bad)).rejects.toThrow();
  expect(hook).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(driver.pools[0].pending).toHaveLength(1);
});
it("source FileHandle close failure remains aggregate debt even with a genuinely closed PG owner", async () => {
  const { o, token, raw: first } = await tokenOwner(),
    pair = o.claimBoot(token),
    files = require("node:fs/promises"),
    openActual = files.open;
  let retained: any;
  const originalClose: { call?: () => Promise<void> } = {};
  const open = jest
    .spyOn(files, "open")
    .mockImplementation(async (...args: any[]) => {
      const h = await openActual(...args);
      if (!retained) {
        retained = h;
        originalClose.call = h.close.bind(h);
        h.close = () => Promise.reject(Error("ORIGINAL_CLOSE_FAILED"));
      }
      return h;
    });
  const prepare = jest
    .spyOn(RunLedger.prototype, "prepare")
    .mockResolvedValue();
  try {
    await expect(
      (require("./startup-expectation-reader") as any).prepareDiagnosticBoot(
        pair.binding,
      ),
    ).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
    expect(driver.pools[0].pending).toHaveLength(1);
    expect(o.snapshot().state).toBe("DEBT");
    const final = o.finishResourcePhase();
    void final.catch(() => {});
    await until(() => !!driver.pools[0].endCallback);
    driver.pools[0].endCallback();
    first.emit("end");
    await expect(final).rejects.toThrow();
    expect(o.snapshot().pg.state).toBe("CLOSED");
    expect(o.snapshot().state).toBe("DEBT");
  } finally {
    open.mockRestore();
    if (originalClose.call) await originalClose.call();
  }
});
it("lost original preflight COMMIT ACK never admits Boot and retains debt through rollback", async () => {
  const { o, token } = await tokenOwner(),
    prepare = jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue(),
    a = await beginOriginalPreflight(o, token);
  await query(a.raw, 4, actualMigrationRows());
  await until(() => a.raw.queries.length === 6);
  a.raw.queries[5].cb(Error("ACK_UNKNOWN"));
  await until(() => a.raw.queries.length === 7);
  expect(a.raw.queries[6].text).toBe("ROLLBACK");
  expect(a.raw.release).not.toHaveBeenCalled();
  await query(a.raw, 6);
  await expect(a.task).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
  expect(o.snapshot().state).toBe("DEBT");
  expect(a.raw.release).toHaveBeenCalledTimes(1);
});
it('ordinary absent activation never samples observer CPU',()=>{
 const cpu=jest.spyOn(process,'cpuUsage');expect(create()).toBeNull();expect(cpu).not.toHaveBeenCalled();
});
it('actual live guard preserves startup failure when observer CPU throws and keeps strict reader snapshot',()=>{
 const o=owner(),cpu=jest.spyOn(process,'cpuUsage').mockImplementation(()=>{throw Error('observer-private');});
 const before=Object.keys(o.snapshot()).sort();expect(()=>o.claimDelivery({})).toThrow('TEST_STARTUP_EXPECTATION');expect(cpu).toHaveBeenCalledTimes(2);expect(Object.keys(o.snapshot()).sort()).toEqual(before);expect(JSON.stringify(o.snapshot())).not.toContain('observer-private');
});

it('binds VPS startup observations to the original actual invocation and fences drift before PG connect',async()=>{
 const i=input(),source=i.activation.expectedSourceSha,invocation='1'.repeat(32);delete process.env.RENDER_SERVICE_ID;delete process.env.RENDER_GIT_BRANCH;delete process.env.RENDER_GIT_COMMIT;Object.assign(process.env,{PHASE30_TEST_RUNTIME:'vps',PHASE30_TEST_ARTIFACT_SHA:source,INVOCATION_ID:invocation});const o=owner(i);expect(o.identity().service).toBe('cdnn-phase30-test');const {task}=await tx(o,[selected(o,{expectedDeploymentId:'vps-'+invocation})]);const token=await task;expect(o.claimDelivery(token).expectedDeploymentId).toBe('vps-'+invocation);
 const next=owner(i);process.env.INVOCATION_ID='2'.repeat(32);const pools=driver.pools.map(p=>p.pending.length);await expect(next.read()).rejects.toThrow();expect(driver.pools.map(p=>p.pending.length)).toEqual(pools);
});
