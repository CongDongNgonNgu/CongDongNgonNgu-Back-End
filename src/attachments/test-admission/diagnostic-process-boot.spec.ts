const crypto: typeof import("node:crypto") = require("node:crypto");
import { DiagnosticProcessBoot } from "./diagnostic-process-boot";
import { RunLedger } from "./run-ledger";
import { ActivationControlRepository } from "./activation-control";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
const API = DiagnosticProcessBoot as any;
const envKeys = [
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
let argv: PropertyDescriptor,
  platform: PropertyDescriptor,
  arch: PropertyDescriptor,
  saved: Record<string, string | undefined>,
  now: number;
let prepare: jest.SpyInstance,
  activate: jest.SpyInstance,
  inspect: jest.SpyInstance;
const owners: any[] = [];
function options() {
  const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
  return {
    pool: { connect: jest.fn() },
    manifest: f.manifest,
    activation: f.activation,
    config: f.config,
  };
}
function create(o: any = options()) {
  const b = new API(o);
  owners.push(b);
  return b;
}
function ready(b: any) {
  const tuple = b.identity();
  return {
    tuple,
    runState: "PREPARED",
    state: "RECEIPT_STORED",
    armedAt: new Date(now - 1000).toISOString(),
    receiptStoredAt: new Date(now).toISOString(),
    consumedAt: null,
    receipt: {
      service: tuple.service,
      branch: tuple.branch,
      sha: tuple.sourceSha,
      manifestSha256: tuple.manifestSha256,
      deploymentId: tuple.deploymentId,
      bootId: tuple.bootId,
      observedAt: new Date(now).toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    },
  };
}
const deferred = () => {
  let resolve!: (v?: any) => void, reject!: (e: any) => void;
  const promise = new Promise<any>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
async function reached(predicate: () => boolean) {
  for (let n = 0; n < 20; n++) {
    if (predicate()) return;
    await Promise.resolve();
  }
  throw Error("ORIGINAL_PHASE_NOT_REACHED");
}
beforeEach(() => {
  const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
  now = f.nowMs!;
  saved = {};
  for (const k of envKeys) {
    saved[k] = process.env[k];
    const v = (f.env as Record<string, string | undefined>)[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  argv = Object.getOwnPropertyDescriptor(process, "execArgv")!;
  Object.defineProperty(process, "execArgv", { ...argv, value: [] });
  platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  Object.defineProperty(process, "arch", { ...arch, value: "x64" });
  jest.spyOn(Date, "now").mockImplementation(() => now);
  prepare = jest.spyOn(RunLedger.prototype, "prepare").mockResolvedValue();
  activate = jest
    .spyOn(RunLedger.prototype, "activateControlled")
    .mockImplementation(async (t) =>
      Object.freeze({ ...(t as any), mode: "CONTROLLED" }),
    );
  inspect = jest
    .spyOn(ActivationControlRepository.prototype, "inspectExact")
    .mockResolvedValue(null);
});
afterEach(() => {
  for (const b of owners.splice(0)) b.stop();
  jest.restoreAllMocks();
  Object.defineProperty(process, "execArgv", argv);
  Object.defineProperty(process, "platform", platform);
  Object.defineProperty(process, "arch", arch);
  for (const k of envKeys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
it("stays cold without activation, no UUID, SQL or hidden option getter", async () => {
  const uuid = jest.spyOn(crypto, "randomUUID");
  const getter = jest.fn(() => {
    throw Error("observed");
  });
  const b = create(
    Object.defineProperty({}, "pool", { get: getter, enumerable: true }),
  );
  expect(b.state).toBe("COLD");
  expect(b.identity()).toBeNull();
  await b.start();
  expect(await b.activate()).toBeNull();
  expect(uuid).not.toHaveBeenCalled();
  expect(getter).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  b.stop();
  expect(b.state).toBe("STOPPED");
});
it("generates an original frozen boot identity and prepares exactly the cold plan", async () => {
  const o = options(),
    uuid = jest.spyOn(crypto, "randomUUID");
  const b = create(o),
    t = b.identity();
  expect(uuid).toHaveBeenCalledTimes(1);
  expect(Object.isFrozen(t)).toBe(true);
  expect(t.bootId).toMatch(/^[a-f0-9-]{36}$/);
  expect(t.deploymentId).toBe(options().activation.expectedDeploymentId);
  await b.start();
  expect(b.state).toBe("WAITING_RECEIPT");
  expect(prepare.mock.calls[0][0]).toMatchObject({
    runId: t.runId,
    activationControlRequired: true,
    sourceSha: t.sourceSha,
    manifestSha256: t.manifestSha256,
  });
  expect(inspect).not.toHaveBeenCalled();
});
it("only original confirmed activation publishes one-use composition capability", async () => {
  const b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  const cap = await b.activate();
  expect(b.state).toBe("ACTIVE");
  expect(activate).toHaveBeenCalledWith(b.identity());
  expect(() => b.claimComposition({ ...cap })).toThrow("TEST_DIAGNOSTIC_BOOT");
  const c = b.claimComposition(cap);
  expect(c.active.bootId).toBe(b.identity().bootId);
  expect(c.declarations.deploymentId).toBe(b.identity().deploymentId);
  expect(c.signal.aborted).toBe(false);
  expect(() => b.claimComposition(cap)).toThrow();
  b.stop();
  expect(c.signal.aborted).toBe(true);
  expect(b.state).toBe("DEBT");
});
it.each([null, "ARMED"])(
  "not-ready control %s never activates",
  async (mode) => {
    const b = create();
    await b.start();
    inspect.mockResolvedValue(
      mode
        ? { ...ready(b), state: mode, receipt: null, receiptStoredAt: null }
        : null,
    );
    expect(await b.activate()).toBeNull();
    expect(b.state).toBe("WAITING_RECEIPT");
    expect(activate).not.toHaveBeenCalled();
  },
);
it.each(["bootId", "deploymentId", "manifestSha256"])(
  "rejects stored foreign %s without activation",
  async (k) => {
    const b = create();
    await b.start();
    const s = ready(b);
    (s.receipt as any)[k] =
      k === "deploymentId" ? "dep-foreign" : "0".repeat(64);
    inspect.mockResolvedValue(s);
    await expect(b.activate()).rejects.toThrow("TEST_DIAGNOSTIC_BOOT");
    expect(activate).not.toHaveBeenCalled();
    expect(b.state).toBe("STOPPED");
  },
);
it("rejects stale receipt and expired original window", async () => {
  const b = create();
  await b.start();
  const s = ready(b);
  s.receipt.observedAt = new Date(now - 300001).toISOString();
  inspect.mockResolvedValue(s);
  await expect(b.activate()).rejects.toThrow();
  expect(activate).not.toHaveBeenCalled();
});
it("does not adopt old receipt after restart", async () => {
  const a = create(),
    b = create();
  expect(a.identity().bootId).not.toBe(b.identity().bootId);
  await b.start();
  inspect.mockResolvedValue(ready(a));
  await expect(b.activate()).rejects.toThrow();
  expect(activate).not.toHaveBeenCalled();
});
it("lost activation COMMIT acknowledgement cannot retry or publish", async () => {
  const b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  activate.mockRejectedValue(Error("lost ACK"));
  await expect(b.activate()).rejects.toThrow("TEST_DIAGNOSTIC_BOOT");
  expect(b.state).toBe("DEBT");
  await expect(b.activate()).rejects.toThrow();
  expect(activate).toHaveBeenCalledTimes(1);
  expect(() => b.claimComposition({})).toThrow();
});
it.each(["prepare", "inspect", "activate"])(
  "stop retains original pending %s and rejects late publication",
  async (phase) => {
    const d = deferred(),
      b = create();
    let pending: Promise<any>;
    if (phase === "prepare") {
      prepare.mockReturnValue(d.promise);
      pending = b.start();
    } else {
      await b.start();
      inspect.mockResolvedValue(ready(b));
      if (phase === "inspect") inspect.mockReturnValue(d.promise);
      else activate.mockReturnValue(d.promise);
      pending = b.activate();
    }
    await reached(() =>
      phase === "activate"
        ? activate.mock.calls.length === 1
        : phase === "inspect"
          ? inspect.mock.calls.length === 1
          : prepare.mock.calls.length === 1,
    );
    b.stop();
    expect(b.state).toBe("STOPPING");
    d.resolve(
      phase === "inspect"
        ? ready(b)
        : phase === "activate"
          ? { ...b.identity(), mode: "CONTROLLED" }
          : undefined,
    );
    await expect(pending!).rejects.toThrow("TEST_DIAGNOSTIC_BOOT");
    expect(b.state).toBe("STOPPED");
    expect(() => b.claimComposition({})).toThrow();
  },
);
it("expiry during activation ACK cannot publish", async () => {
  const d = deferred(),
    b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  activate.mockReturnValue(d.promise);
  const p = b.activate();
  await reached(() => activate.mock.calls.length === 1);
  now = Date.parse(b.identity().expiresAt);
  d.resolve({ ...b.identity(), mode: "CONTROLLED" });
  await expect(p).rejects.toThrow();
  expect(b.state).toBe("STOPPED");
});
it("snapshots bytes/config before awaiting; later mutation cannot change tuple", async () => {
  const o = options(),
    b = create(o),
    t = b.identity();
  o.manifest.fill(0);
  o.config.attachments.enabled = true;
  o.activation.expectedDeploymentId = "dep-mutated";
  await b.start();
  inspect.mockResolvedValue(ready(b));
  const cap = await b.activate();
  expect(b.claimComposition(cap).active.deploymentId).toBe(t.deploymentId);
});
it.each(["bootId", "env", "platform", "receipt"])(
  "rejects caller-selected %s without SQL/UUID",
  (k) => {
    const o = options(),
      uuid = jest.spyOn(crypto, "randomUUID");
    expect(() => create({ ...o, [k]: "forged" })).toThrow(
      "TEST_DIAGNOSTIC_BOOT",
    );
    expect(prepare).not.toHaveBeenCalled();
    expect(uuid).not.toHaveBeenCalled();
  },
);
it.each(["flag", "hash", "inventory", "platform"])(
  "fails actual cold %s before UUID or SQL",
  (k) => {
    const o = options();
    if (k === "flag") process.env.ATTACHMENTS_ENABLED = "true";
    if (k === "hash") o.manifest[0] = 0;
    if (k === "inventory") {
      const r = JSON.parse(o.manifest.toString());
      r.inventory = null;
      o.manifest = Buffer.from(JSON.stringify(r));
      o.activation.expectedManifestSha256 = crypto
        .createHash("sha256")
        .update(o.manifest)
        .digest("hex");
    }
    if (k === "platform")
      Object.defineProperty(process, "platform", {
        ...platform,
        value: "win32",
      });
    const uuid = jest.spyOn(crypto, "randomUUID");
    expect(() => create(o)).toThrow("TEST_DIAGNOSTIC_BOOT");
    expect(uuid).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  },
);
it("rejects getters/proxies/foreign receiver without executing accessors", () => {
  const getter = jest.fn();
  expect(() =>
    create(
      Object.defineProperty(options(), "manifest", {
        get: getter,
        enumerable: true,
      }),
    ),
  ).toThrow();
  expect(getter).not.toHaveBeenCalled();
  expect(() => create(new Proxy(options(), { get: getter }))).toThrow();
  const b = create();
  expect(() =>
    Object.getOwnPropertyDescriptor(API.prototype, "state")!.get!.call({
      ...b,
    }),
  ).toThrow();
});
it("pending original prepare rejection after stop retains uncertainty rather than fake empty closure", async () => {
  const d = deferred(),
    b = create();
  prepare.mockReturnValue(d.promise);
  const pending = b.start();
  b.stop();
  expect(b.state).toBe("STOPPING");
  d.reject(Error("original commit unknown"));
  await expect(pending).rejects.toThrow();
  expect(b.state).toBe("DEBT");
});
it("rejects concurrent start/activation and consumed controls without repeated transactions", async () => {
  const d = deferred(),
    b = create();
  prepare.mockReturnValue(d.promise);
  const p = b.start();
  await expect(b.start()).rejects.toThrow();
  expect(prepare).toHaveBeenCalledTimes(1);
  d.resolve();
  await p;
  const read = deferred();
  inspect.mockReturnValue(read.promise);
  const a = b.activate();
  await expect(b.activate()).rejects.toThrow();
  read.resolve({ ...ready(b), state: "CONSUMED", runState: "ACTIVE" });
  await expect(a).rejects.toThrow();
  expect(activate).not.toHaveBeenCalled();
});
it.each(["before receipt", "after activation"])(
  "actual flags changed %s cannot export composition",
  async (phase) => {
    const b = create();
    await b.start();
    inspect.mockResolvedValue(ready(b));
    if (phase === "before receipt") {
      process.env.ATTACHMENTS_VIDEO_ENABLED = "true";
      await expect(b.activate()).rejects.toThrow();
      expect(inspect).not.toHaveBeenCalled();
    } else {
      const cap = await b.activate();
      process.env.ATTACHMENTS_VIDEO_ENABLED = "true";
      expect(() => b.claimComposition(cap)).toThrow();
    }
  },
);
it("sealed unused confirmed capability is locally stopped, not invented exported debt", async () => {
  const b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  const cap = await b.activate();
  b.stop();
  expect(b.state).toBe("STOPPED");
  expect(() => b.claimComposition(cap)).toThrow();
});
it("SIGTERM synchronously seals and aborts genuine exported composition", async () => {
  const b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  const cap = await b.activate(),
    composition = b.claimComposition(cap);
  process.emit("SIGTERM");
  expect(composition.signal.aborted).toBe(true);
  expect(b.state).toBe("DEBT");
  expect(() => b.claimComposition(cap)).toThrow();
});
it("cold compilation cannot finish past its original window and still mint a boot ID", () => {
  const o = options(),
    end = Date.parse(JSON.parse(o.manifest.toString()).envelope.expiresAt);
  jest
    .spyOn(Date, "now")
    .mockImplementationOnce(() => now)
    .mockImplementation(() => end);
  const uuid = jest.spyOn(crypto, "randomUUID");
  expect(() => create(o)).toThrow();
  expect(uuid).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});
it("full revalidation finishing at expiry cannot start receipt I/O", async () => {
  const b = create();
  await b.start();
  let reads = 0;
  const end = Date.parse(b.identity().expiresAt);
  jest.spyOn(Date, "now").mockImplementation(() => (++reads >= 3 ? end : now));
  await expect(b.activate()).rejects.toThrow();
  expect(inspect).not.toHaveBeenCalled();
  expect(b.state).toBe("STOPPED");
});
it.each(["prepare", "inspect", "activate"])(
  "stop bounds foreground while original %s remains genuinely pending",
  async (phase) => {
    const d = deferred(),
      b = create();
    let pending: Promise<any>;
    if (phase === "prepare") {
      prepare.mockReturnValue(d.promise);
      pending = b.start();
    } else {
      await b.start();
      inspect.mockResolvedValue(ready(b));
      if (phase === "inspect") inspect.mockReturnValue(d.promise);
      else activate.mockReturnValue(d.promise);
      pending = b.activate();
    }
    let rejected = false;
    void pending!.catch(() => {
      rejected = true;
    });
    await reached(() =>
      phase === "activate"
        ? activate.mock.calls.length === 1
        : phase === "inspect"
          ? inspect.mock.calls.length === 1
          : prepare.mock.calls.length === 1,
    );
    b.stop();
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(rejected).toBe(true);
      expect(b.state).toBe("STOPPING");
    } finally {
      d.resolve(
        phase === "inspect"
          ? ready(b)
          : phase === "activate"
            ? { ...b.identity(), mode: "CONTROLLED" }
            : undefined,
      );
      await pending!.catch(() => {});
    }
    expect(b.state).toBe("STOPPED");
  },
);
it.each(["length", "valueOf", "iterator", "custom-accessor", "toString"])(
  "boot rejects original Buffer %s override without invoking hooks",
  (mode) => {
    const o = options();
    let calls = 0;
    if (mode === "length" || mode === "custom-accessor")
      Object.defineProperty(
        o.manifest,
        mode === "length" ? "length" : "custom",
        {
          get() {
            calls++;
            throw Error("ORIGINAL_BUFFER_GETTER");
          },
        },
      );
    else
      Object.defineProperty(
        o.manifest,
        mode === "iterator" ? Symbol.iterator : mode,
        {
          value() {
            calls++;
            throw Error("ORIGINAL_BUFFER_METHOD");
          },
        },
      );
    const uuid = jest.spyOn(crypto, "randomUUID");
    expect(() => create(o)).toThrow("TEST_DIAGNOSTIC_BOOT");
    expect(calls).toBe(0);
    expect(uuid).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    expect(o.pool.connect).not.toHaveBeenCalled();
  },
);
