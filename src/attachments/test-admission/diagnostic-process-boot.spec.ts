const crypto: typeof import("node:crypto") = require("node:crypto");
import { DiagnosticProcessBoot } from "./diagnostic-process-boot";
import { RunLedger } from "./run-ledger";
import { ActivationControlRepository } from "./activation-control";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
const API = DiagnosticProcessBoot as any;
const envKeys = [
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
function options(root = createControlledImagePlanRoot(true)) {
  const f = createPinnedPlanOptions(root);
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
import {
  ImageProcessor,
  isOriginalImageProcessor,
} from "../processing/image-processor";
const authorityAPI: typeof import("./diagnostic-process-boot") &
  Record<string, any> = require("./diagnostic-process-boot");
async function realComposition(root = createControlledImagePlanRoot(true)) {
  const o = options(root),
    query = jest.fn(async () => ({ rowCount: 1, rows: [{}] }));
  o.pool.connect.mockResolvedValue({ query, release: jest.fn() });
  activate.mockRestore();
  const b = create(o);
  await b.start();
  inspect.mockResolvedValue(ready(b));
  const cap = await b.activate(),
    composition = b.claimComposition(cap);
  expect(composition.ledger.requireControlled(composition.active)).toBe(
    composition.active,
  );
  return { b, composition, query, options: o };
}
it("mints service authority only from its exact original claimed composition and original IMAGE processor", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
      imageProcessor: processor,
    });
    expect(Object.isFrozen(authority)).toBe(true);
    expect(
      f.b.claimServiceAuthority(f.composition, { imageProcessor: processor }),
    ).toBe(authority);
    const managers = authorityAPI.diagnosticServiceManagers(authority);
    expect(managers.source).toBe(
      f.composition.ledger.controlledSourceUploads(),
    );
    expect(managers.image).toBe(
      f.composition.ledger.controlledImageFinalizations(
        f.composition.declarations,
        f.composition.lowered,
        processor,
      ),
    );
    expect(managers.video).toBeUndefined();
    expect(() =>
      f.b.claimServiceAuthority(
        { ...f.composition },
        { imageProcessor: processor },
      ),
    ).toThrow();
    expect(() =>
      authorityAPI.diagnosticServiceManagers({ ...authority }),
    ).toThrow();
    expect(() =>
      f.b.claimServiceAuthority(f.composition, {
        imageProcessor: new ImageProcessor(),
      }),
    ).toThrow();
    expect(isOriginalImageProcessor(processor)).toBe(true);
  } finally {
    await processor.shutdown();
  }
});
it.each(["prototype", "duck", "proxy", "accessor"])(
  "authority rejects processor %s without callbacks or invocation",
  async (kind) => {
    const f = await realComposition(),
      callback = jest.fn(() => {
        throw Error("CALLED");
      });
    const original = new ImageProcessor();
    try {
      const value =
        kind === "prototype"
          ? Object.create(ImageProcessor.prototype)
          : kind === "proxy"
            ? new Proxy(original, { get: callback })
            : { process: callback };
      const processors =
        kind === "accessor"
          ? Object.defineProperty({}, "imageProcessor", {
              enumerable: true,
              get: callback,
            })
          : { imageProcessor: value };
      expect(() =>
        f.b.claimServiceAuthority(f.composition, processors),
      ).toThrow();
      expect(callback).not.toHaveBeenCalled();
    } finally {
      await original.shutdown();
    }
  },
);
it("unclaimed, foreign, stopped and changed-flag composition cannot mint authority", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor(),
    foreign = create();
  try {
    expect(() =>
      foreign.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
    ).toThrow();
    process.env.ATTACHMENTS_IMAGE_ENABLED = "true";
    expect(() =>
      f.b.claimServiceAuthority(f.composition, { imageProcessor: processor }),
    ).toThrow();
    process.env.ATTACHMENTS_IMAGE_ENABLED = "false";
    f.b.stop();
    expect(() =>
      f.b.claimServiceAuthority(f.composition, { imageProcessor: processor }),
    ).toThrow();
  } finally {
    await processor.shutdown();
  }
});
async function sourceContext(
  f: Awaited<ReturnType<typeof realComposition>>,
  manager: any,
  kind: "UPLOAD" | "STATUS" | "INITIATE" = "UPLOAD",
  privatePatch:Record<string,string> = {},
) {
  const c: import("./diagnostic-process-boot").DiagnosticComposition =
      f.composition,
    d = c.declarations,
    p = c.lowered,
    raw = d.operations.find(
      (o) =>
        o.kind ===
        (kind === "STATUS"
          ? "FINALIZE"
          : kind === "INITIATE"
            ? "INITIATE"
            : "UPLOAD"),
    )! as any,
    policy = p.policies.find((q) => q.policyKey === raw.key)!,
    candidate = p.prepared.requests!.candidates.find(
      (q) => q.key === policy.candidateKey,
    )!,
    attempt = p.prepared.requests!.attempts.find(
      (a) => a.candidateKey === candidate.key,
    )!;
  (f.query as jest.Mock).mockImplementation(
    async (sql: string, values: any[] = []) => {
      let rows: any[] = [{ run_id: c.active.runId }];
      if (sql.includes("AS observed_at"))
        rows = [
          {
            not_before: new Date(d.envelope.notBefore),
            expires_at: new Date(d.envelope.expiresAt),
            observed_at: new Date(now),
          },
        ];
      else if (sql.includes("SELECT c.candidate_key"))
        rows = [
          {
            candidate_key: candidate.key,
            method: candidate.method,
            path: candidate.path,
            auth_class: candidate.authClass,
            ingress_bytes: candidate.ingressBytes,
            egress_bytes: candidate.egressBytes,
          },
        ];
      else if (sql.includes("SELECT attempt_key,candidate_key"))
        rows = [{ attempt_key: attempt.key, candidate_key: candidate.key }];
      else if (sql.includes("SELECT o.operation_key"))
        rows = p.prepared
          .bindings!.operations.filter((o) =>
            (values[2] as string[]).includes(o.key),
          )
          .map((o) => ({
            operation_key: o.key,
            attachment_id: o.attachmentId,
            policy_key: o.policyKey,
            policy_attempt_key: o.policyAttemptKey,
            slot_count: o.slotKeys.length,
            state:
              kind === "STATUS" && o.finalizationMode === "PRODUCER"
                ? "BOUND"
                : "AVAILABLE",
          }));
      else if (sql.includes("SELECT s.slot_key")) {
        const op = p.prepared.bindings!.operations.find(
          (o) => o.key === values[1],
        )!;
        rows = p.prepared.slots
          .filter((s) => op.slotKeys.includes(s.key))
          .map((s) => ({
            slot_key: s.key,
            operation_key: s.operationKey,
            role: s.role,
            id: s.id,
            attachment_id: s.attachmentId,
          }));
      }
      return { rowCount: rows.length, rows };
    },
  );
  const request = await c.ledger.reserveRequest(c.active, candidate.key),
    h = await c.ledger.bindMatchedPolicy(request, {
      policyKey: raw.key,
      instanceKeys: policy.instances.map((i) => i.instanceKey),
    });
  const a = d.inventory.attachments.find((a) => a.id === raw.attachmentId)!;
  const ctx =
    kind === "INITIATE"
      ? f.composition.ledger.issueMatchedInitiationContext(
          h,
          {
            actorId: raw.principal.actorId,
            sessionId: raw.principal.sessionId,
            fingerprint: a.initiation.fingerprint,
            ...privatePatch,
          },
          new AbortController().signal,
        )
      : kind === "STATUS"
        ? manager.issue(
            h,
            {
              actorId: raw.principal.actorId,
              sessionId: raw.principal.sessionId,
              ...privatePatch,
            },
            new AbortController().signal,
          )
        : manager.issue(
            h,
            {
              actorId: raw.principal.actorId,
              sessionId: raw.principal.sessionId,
              contentType: raw.contentType,
              contentLength: raw.contentLength,
              inputSha256: raw.inputSha256,
              initiationFingerprint: a.initiation.fingerprint,
              ...privatePatch,
            },
            new AbortController().signal,
          );
  return {
    ctx,
    h,
    request: {
      actorId: raw.principal.actorId,
      attachmentId: raw.attachmentId,
      contentType: raw.contentType,
      contentLength: raw.contentLength,
    },
  };
}
it("entry authority binds one genuine unused source context, continuation survives original consumption only until its own finally", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx, request } = await sourceContext(f, manager);
    const invocation = authorityAPI.beginDiagnosticSourceUpload(
      authority,
      manager,
      ctx,
    );
    expect(() =>
      authorityAPI.beginDiagnosticSourceUpload(authority, manager, ctx),
    ).toThrow();
    await manager.run(ctx, request, async () => {
      expect(() =>
        manager.inspectDiagnosticContext(ctx, f.composition.active),
      ).toThrow();
      authorityAPI.assertDiagnosticUploadForward(invocation);
      authorityAPI.assertDiagnosticUploadFormat(invocation, "IMAGE");
      expect(() =>
        authorityAPI.assertDiagnosticUploadFormat(invocation, "VIDEO"),
      ).toThrow();
      authorityAPI.assertDiagnosticUploadForward(invocation);
      return 1;
    });
    authorityAPI.closeDiagnosticInvocation(invocation);
    expect(() =>
      authorityAPI.assertDiagnosticUploadForward(invocation),
    ).toThrow();
    expect(() =>
      authorityAPI.beginDiagnosticSourceUpload(authority, manager, ctx),
    ).toThrow();
  } finally {
    await processor.shutdown();
  }
});
it("original context inspection ignores forged own methods and rejects a different manager without calling callbacks", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx } = await sourceContext(f, manager),
      callback = jest.fn(() => {
        throw Error("OWN_HOOK");
      });
    Object.defineProperty(manager, "inspectDiagnosticContext", {
      get: callback,
    });
    Object.defineProperty(manager, "owns", { get: callback });
    expect(() =>
      authorityAPI.beginDiagnosticSourceUpload(
        authority,
        { inspectDiagnosticContext: callback } as any,
        ctx,
      ),
    ).toThrow();
    expect(() =>
      authorityAPI.beginDiagnosticSourceUpload(authority, manager, { ...ctx }),
    ).toThrow();
    const invocation = authorityAPI.beginDiagnosticSourceUpload(
      authority,
      manager,
      ctx,
    );
    expect(callback).not.toHaveBeenCalled();
    authorityAPI.closeDiagnosticInvocation(invocation);
  } finally {
    await processor.shutdown();
  }
});
it("original boot stop or actual flag revocation after context entry seals continuation but never invents cleanup closure", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx } = await sourceContext(f, manager),
      invocation = authorityAPI.beginDiagnosticSourceUpload(
        authority,
        manager,
        ctx,
      );
    process.env.ATTACHMENTS_TEXT_ENABLED = "true";
    expect(() =>
      authorityAPI.assertDiagnosticUploadForward(invocation),
    ).toThrow();
    process.env.ATTACHMENTS_TEXT_ENABLED = "false";
    f.b.stop();
    expect(authorityAPI.diagnosticInvocationSignal(invocation).aborted).toBe(
      true,
    );
    expect(() =>
      authorityAPI.assertDiagnosticUploadForward(invocation),
    ).toThrow();
    expect(f.b.state).toBe("DEBT");
    authorityAPI.closeDiagnosticInvocation(invocation);
  } finally {
    await processor.shutdown();
  }
});
import { Readable } from "node:stream";
import { AttachmentUploadService } from "../service/attachment-upload-service";
import { AttachmentFinalizeService } from "../service/attachment-finalize-service";
import { parseAttachmentCapabilities } from "../attachment-policy";
import { SessionFailure } from "../../auth/session/session.service";
it("genuine diagnostic source service reaches original native refresh under unchanged false public capabilities", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor(),
    capabilities = parseAttachmentCapabilities({});
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx, request } = await sourceContext(f, manager),
      error = new SessionFailure("AUTH_SESSION_EXPIRED"),
      refresh = jest.fn(async () => {
        throw error;
      }),
      body = Readable.from([Buffer.from("abc")]),
      service = new AttachmentUploadService(
        {} as any,
        {} as any,
        capabilities,
        { controlled: manager, diagnosticAuthority: authority } as any,
      );
    await expect(
      service.upload({ ...request, body, reauthorize: refresh }, ctx),
    ).rejects.toBe(error);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(capabilities).toEqual({
      enabled: false,
      image: false,
      video: false,
      text: false,
    });
  } finally {
    await processor.shutdown();
  }
});
it("genuine diagnostic STATUS service preserves native401 under false flags without SDK, even when own run/owns are replaced", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).statuses!,
      { ctx, request } = await sourceContext(f, manager, "STATUS"),
      callback = jest.fn(() => {
        throw Error("FAKE_RUN");
      }),
      error = new SessionFailure("AUTH_SESSION_EXPIRED"),
      refresh = jest.fn(async () => {
        throw error;
      });
    Object.defineProperty(manager, "run", { get: callback });
    Object.defineProperty(manager, "owns", { get: callback });
    const service = new AttachmentFinalizeService(
      {} as any,
      {} as any,
      parseAttachmentCapabilities({}),
      {
        controlledStatuses: manager,
        controlledImages:
          authorityAPI.diagnosticServiceManagers(authority).image,
        diagnosticAuthority: authority,
      } as any,
    );
    await expect(
      service.finalize(
        {
          actorId: request.actorId,
          attachmentId: request.attachmentId,
          reauthorize: refresh,
        },
        ctx,
      ),
    ).rejects.toBe(error);
    expect(callback).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    await processor.shutdown();
  }
});
import { AttachmentInitiationRepository } from "../initiation/attachment-initiation-repository";
import {
  AttachmentQuotaLedger,
  AttachmentQuotaError,
} from "../attachment-quota-ledger";
it("genuine diagnostic projected INITIATE keeps false flags and reaches the original rate policy, preserving its normal error", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      { ctx, request } = await sourceContext(f, undefined, "INITIATE"),
      attachment = f.composition.declarations.inventory.attachments[0],
      body = JSON.parse(f.options.manifest.toString()).operations.find(
        (o: any) => o.kind === "INITIATE",
      ).body,
      originalQuery = f.query.getMockImplementation()!;
    (f.query as jest.Mock).mockImplementation(async (sql: string, v: any[]) =>
      sql.includes("SELECT *,expires_at")
        ? {
            rowCount: 1,
            rows: [
              {
                fingerprint: attachment.initiation.fingerprint,
                source_bytes: String(attachment.initiation.bytes),
                format: attachment.initiation.format,
                expired: false,
                status: "ADMITTED",
              },
            ],
          }
        : (originalQuery as any)(sql, v),
    );
    const quota = new AttachmentQuotaLedger(),
      error = new AttachmentQuotaError("ATTACHMENT_RATE_LIMITED"),
      rate = jest.spyOn(quota, "consumeInitiation").mockRejectedValue(error),
      repository = new (AttachmentInitiationRepository as any)(
        f.options.pool,
        parseAttachmentCapabilities({}),
        quota,
        f.composition.ledger,
        authority,
      );
    await expect(
      repository.initiateProjected(request.actorId, body, ctx, {
        refresh: async () => {},
        rate: async () => {},
        select: async () => 0,
      }),
    ).rejects.toBe(error);
    expect(rate).toHaveBeenCalledTimes(1);
    expect(() =>
      f.composition.ledger.inspectDiagnosticInitiationContext(
        ctx,
        f.composition.active,
      ),
    ).toThrow();
  } finally {
    await processor.shutdown();
  }
});
it("copied diagnostic authority cannot bypass false or true ordinary capability records", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx, request } = await sourceContext(f, manager),
      refresh = jest.fn(async () => {}),
      body = Readable.from([]);
    const service = new AttachmentUploadService(
      {} as any,
      {} as any,
      parseAttachmentCapabilities({
        ATTACHMENTS_ENABLED: "true",
        ATTACHMENTS_IMAGE_ENABLED: "true",
      }),
      { controlled: manager, diagnosticAuthority: { ...authority } } as any,
    );
    try {
      await expect(
        service.upload({ ...request, body, reauthorize: refresh }, ctx),
      ).rejects.toThrow();
      expect(refresh).not.toHaveBeenCalled();
      expect(() =>
        manager.inspectDiagnosticContext(ctx, f.composition.active),
      ).not.toThrow();
    } finally {
      body.destroy();
    }
  } finally {
    await processor.shutdown();
  }
});
it("another real configured source manager cannot execute an original diagnostic context", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx, request } = await sourceContext(f, manager),
      foreign = new RunLedger({} as any).controlledSourceUploads(),
      refresh = jest.fn(async () => {}),
      body = Readable.from([]);
    try {
      const service = new AttachmentUploadService(
        {} as any,
        {} as any,
        parseAttachmentCapabilities({}),
        { controlled: foreign, diagnosticAuthority: authority } as any,
      );
      await expect(
        service.upload({ ...request, body, reauthorize: refresh }, ctx),
      ).rejects.toThrow();
      expect(refresh).not.toHaveBeenCalled();
      expect(() =>
        manager.inspectDiagnosticContext(ctx, f.composition.active),
      ).not.toThrow();
    } finally {
      body.destroy();
    }
  } finally {
    await processor.shutdown();
  }
});
it("missing diagnostic authority never enables existing source service with public flags false", async () => {
  const f = await realComposition(),
    processor = new ImageProcessor();
  try {
    const authority = f.b.claimServiceAuthority(f.composition, {
        imageProcessor: processor,
      }),
      manager = authorityAPI.diagnosticServiceManagers(authority).source,
      { ctx, request } = await sourceContext(f, manager),
      refresh = jest.fn(async () => {}),
      body = Readable.from([]),
      service = new AttachmentUploadService(
        {} as any,
        {} as any,
        parseAttachmentCapabilities({}),
        { controlled: manager },
      );
    await expect(
      service.upload({ ...request, body, reauthorize: refresh }, ctx),
    ).rejects.toThrow();
    expect(refresh).not.toHaveBeenCalled();
    expect(() =>
      manager.inspectDiagnosticContext(ctx, f.composition.active),
    ).toThrow();
  } finally {
    await processor.shutdown();
  }
});
it.each(['actorId','sessionId','initiationFingerprint'])('same-policy genuine source context with wrong private %s cannot receive diagnostic authority',async key=>{const f=await realComposition(),processor=new ImageProcessor();try{const authority=f.b.claimServiceAuthority(f.composition,{imageProcessor:processor}),manager=authorityAPI.diagnosticServiceManagers(authority).source,value=key==='initiationFingerprint'?'0'.repeat(64):crypto.randomUUID(),{ctx}=await sourceContext(f,manager,'UPLOAD',{[key]:value});expect(()=>authorityAPI.beginDiagnosticSourceUpload(authority,manager,ctx)).toThrow();}finally{await processor.shutdown();}});

it.each(['actorId','sessionId','fingerprint'])('same-policy initiation with wrong private %s cannot receive diagnostic authority',async key=>{
 const f=await realComposition(),processor=new ImageProcessor();
 try{
  const authority=f.b.claimServiceAuthority(f.composition,{imageProcessor:processor});
  const {ctx}=await sourceContext(f,undefined,'INITIATE',{[key]:key==='fingerprint'?'0'.repeat(64):crypto.randomUUID()});
  expect(()=>authorityAPI.beginDiagnosticInitiation(authority,f.composition.ledger,ctx)).toThrow();
 }finally{await processor.shutdown();}
});

it.each(["prepare", "activate"])(
  "original stop observer waits for actual %s settlement, not foreground abort",
  async (phase) => {
    const b = create(),
      d = deferred();
    if (phase === "activate") {
      await b.start();
      inspect.mockResolvedValue(ready(b));
      activate.mockReturnValue(d.promise);
    } else prepare.mockReturnValue(d.promise);
    const pending = phase === "prepare" ? b.start() : b.activate();
    void pending.catch(() => {});
    await reached(() =>
      phase === "prepare"
        ? prepare.mock.calls.length === 1
        : activate.mock.calls.length === 1,
    );
    const original = b.observeStopped();
    let settled = false;
    void original.then(() => (settled = true));
    b.stop();
    await expect(pending).rejects.toThrow();
    expect(settled).toBe(false);
    d.resolve(
      phase === "activate"
        ? { ...b.identity(), mode: "CONTROLLED" }
        : undefined,
    );
    expect(await original).toEqual({
      state: "STOPPED",
      compositionExported: false,
      uncertain: false,
    });
    expect(Object.isFrozen(await original)).toBe(true);
    expect(b.observeStopped()).toBe(original);
  },
);
it("original stop observer reports debt without claiming exported users closed", async () => {
  const b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  const cap = await b.activate();
  b.claimComposition(cap);
  const original = b.observeStopped();
  b.stop();
  expect(await original).toEqual({
    state: "DEBT",
    compositionExported: true,
    uncertain: false,
  });
});
it("original stop observer preserves lost activation ACK uncertainty", async () => {
  const b = create();
  await b.start();
  inspect.mockResolvedValue(ready(b));
  activate.mockRejectedValue(Error("ACK_UNKNOWN"));
  await expect(b.activate()).rejects.toThrow();
  expect(await b.observeStopped()).toEqual({
    state: "DEBT",
    compositionExported: false,
    uncertain: true,
  });
});
it.each([
  "copy",
  "cold",
  "nonfinite",
  "string",
  "negative",
  "expired",
  "stopped",
])("shrink-only original deadline rejects %s", (kind) => {
  const restrict = (require("./diagnostic-process-boot") as any)
      .restrictDiagnosticBootDeadline,
    b = kind === "cold" ? new API(undefined) : create();
  if (kind === "stopped") b.stop();
  const value =
    kind === "nonfinite"
      ? Infinity
      : kind === "string"
        ? "150"
        : kind === "negative"
          ? -1
          : kind === "expired"
            ? performance.now() - 1
            : performance.now() + 1000;
  expect(() => restrict(kind === "copy" ? { ...b } : b, value)).toThrow();
});

it("shrink-only deadline binds original forward checks even before its timer runs", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    b = create(),
    restrict = (require("./diagnostic-process-boot") as any)
      .restrictDiagnosticBootDeadline;
  expect(() => restrict(b, 150)).not.toThrow();
  mono = 151;
  expect(b.state).toBe("STOPPED");
  await expect(b.start()).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
  clock.mockRestore();
});

it("larger repeated upper bounds never extend an original shrunk Boot deadline", async () => {
  let mono = 100;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => mono),
    b = create(),
    restrict = (require("./diagnostic-process-boot") as any)
      .restrictDiagnosticBootDeadline;
  restrict(b, 150);
  mono = 120;
  now -= 1;
  expect(() => restrict(b, 500)).not.toThrow();
  expect(() => restrict(b, 600)).not.toThrow();
  mono = 151;
  expect(b.state).toBe("STOPPED");
  await expect(b.start()).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
  clock.mockRestore();
});

it('inspects only the exact original live claimed processor composition before resource IO',async()=>{
 const cold=create();expect(()=>cold.inspectProcessorResources({})).toThrow();
 const {b,composition}=await realComposition();
 let ownCalls=0;Object.defineProperty(composition.ledger,'requireControlled',{get(){ownCalls++;throw Error('OWN_METHOD_GETTER');}});
 expect(b.inspectProcessorResources(composition)).toMatchObject({sourceSha:b.identity().sourceSha,signal:composition.signal});
 expect(ownCalls).toBe(0);expect(()=>b.inspectProcessorResources({...composition})).toThrow();
 const foreign=create();expect(()=>foreign.inspectProcessorResources(composition)).toThrow();
 b.stop();expect(()=>b.inspectProcessorResources(composition)).toThrow();
});
it('ignores a late prototype getter/replacement and still requires original ledger ownership',async()=>{
 const b=create();await b.start();inspect.mockResolvedValue(ready(b));
 const composition=b.claimComposition(await b.activate()); // SQL activation deliberately mocked: no genuine ledger brand.
 const descriptor=Object.getOwnPropertyDescriptor(RunLedger.prototype,'requireControlled')!;let callbacks=0;
 Object.defineProperty(RunLedger.prototype,'requireControlled',{configurable:true,get(){callbacks++;return ()=>composition.active;}});
 try{expect(()=>b.inspectProcessorResources(composition)).toThrow('TEST_ADMISSION_LEDGER');expect(callbacks).toBe(0);}
 finally{Object.defineProperty(RunLedger.prototype,'requireControlled',descriptor);}
});
it.each(["ACK", "UNKNOWN"])(
  "cleanup close after local stop returns its actual original %s task",
  async (outcome) => {
    const o = options(),
      done = deferred(),
      query = jest.fn(async (sql: string): Promise<any> => {
        if (sql === "COMMIT") await done.promise;
        return {
          rowCount: 1,
          rows: sql.includes("SELECT state FROM phase30_test_execution.runs")
            ? [{ state: "ACTIVE" }]
            : [{}],
        };
      });
    o.pool.connect.mockResolvedValue({ query, release: jest.fn() });
    activate.mockRestore();
    const b = create(o);
    await b.start();
    inspect.mockResolvedValue(ready(b));
    /* initial activation uses a separate acknowledged response */ done.resolve();
    const ticket = await b.activate();
    expect(ticket).toBeDefined();
    b.stop();
    const old = await b.observeStopped();
    expect(old.state).toBe("STOPPED");
    const held = deferred();
    query.mockImplementation(async (sql: string): Promise<any> => {
      if (sql === "COMMIT") await held.promise;
      return {
        rowCount: 1,
        rows: sql.includes("SELECT state FROM phase30_test_execution.runs")
          ? [{ state: "ACTIVE" }]
          : [{}],
      };
    });
    query.mockClear();
    const task = b.closeRunForShutdown();
    void task.catch(() => {});
    await reached(() => query.mock.calls.some((c) => c[0] === "COMMIT"));
    expect(b.state).toBe("STOPPING");
    expect(b.closeRunForShutdown()).toBe(task);
    expect(typeof (b as any).observeRunShutdownClose).toBe("function");
    expect((b as any).observeRunShutdownClose()).toBe(task);
    let settled = false;
    void task.then(
      () => (settled = true),
      () => (settled = true),
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    if (outcome === "ACK") held.resolve();
    else held.reject(Error("ACK_UNKNOWN"));
    if (outcome === "ACK") {
      await task;
      expect(b.state).toBe("STOPPED");
    } else {
      await expect(task).rejects.toThrow();
      expect(b.state).toBe("DEBT");
    }
    const count = query.mock.calls.length;
    void b.closeRunForShutdown().catch(() => {});
    expect(query.mock.calls).toHaveLength(count);
  },
);
it("cleanup close rejects cold/unactivated/copied Boot without issuing SQL", async () => {
  const b = create();
  expect(typeof b.closeRunForShutdown).toBe("function");
  await expect(b.closeRunForShutdown()).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
  const method = (DiagnosticProcessBoot.prototype as any).closeRunForShutdown;
  expect(() => method.call({ ...b })).toThrow();
});
it("cleanup close denies an original ACTIVE Boot until its local forward admission is sealed", async () => {
  const f = await realComposition();
  f.query.mockClear();
  await expect(f.b.closeRunForShutdown()).rejects.toThrow();
  expect(f.query).not.toHaveBeenCalled();
  expect(f.b.state).toBe("ACTIVE");
});
it('compiles the private structural graph only once while every public forward inspection remains fresh',async()=>{
 const compiler:typeof import('./cold-manifest-compiler')=require('./cold-manifest-compiler');
 const compile=jest.spyOn(compiler,'compileColdPinnedManifest');
 const b=create();expect(compile).toHaveBeenCalledTimes(1);await b.start();inspect.mockResolvedValue(ready(b));
 const composition=b.claimComposition(await b.activate());
 expect(composition.declarations.manifestSha256).toBe(b.identity().manifestSha256);
 expect(compile).toHaveBeenCalledTimes(1);
 process.env.ATTACHMENTS_VIDEO_ENABLED='true';expect(()=>b.claimServiceAuthority(composition)).toThrow('TEST_ADMISSION_DECLARATIONS');
 expect(compile).toHaveBeenCalledTimes(1);
});
it.each(["COMPLETE", "INTERRUPTED"])(
  "publication eligibility is pinned to original %s declaration",
  async (which) => {
    const root = createControlledImagePlanRoot(true);
    Object.assign(root.inventory.attachments[0].initiation, {
      filename: "a.txt",
      mime: "text/plain",
    });
    const thumb = root.objectIdentities.find((o) => o.variant === "thumbnail")!;
    const removed = new Set([
      thumb.objectId,
      thumb.putClaimId,
      thumb.supervisionId,
    ]);
    root.objectIdentities = root.objectIdentities.filter(
      (o) => o.variant !== "thumbnail",
    );
    root.allocationSlots = root.allocationSlots.filter(
      (s) => !removed.has(s.id) && s.key !== "thumb-job",
    );
    for (const op of root.operations) {
      op.slotKeys = (op.slotKeys as string[]).filter((k) =>
        root.allocationSlots.some((s) => s.key === k),
      );
      if (op.kind === "UPLOAD") op.contentType = "text/plain";
      if (op.kind === "INITIATE")
        op.body = root.inventory.attachments[0].initiation;
    }

    root.thumbnailCleanup = [];
    if (which === "INTERRUPTED")
      Object.assign(
        root.operations.find((o) => o.kind === "UPLOAD")!,
        { case: which, transmittedBytes: 50, assertion: "EXPECTED_DENIAL" },
      );
    const f = await realComposition(root);
    {
      const authority = f.b.claimServiceAuthority(f.composition, {}),
        manager = authorityAPI.diagnosticServiceManagers(authority).source;
      const { ctx } = await sourceContext(f, manager);
      const invocation = authorityAPI.beginDiagnosticSourceUpload(
        authority,
        manager,
        ctx,
      );
      expect(typeof authorityAPI.assertDiagnosticSourcePublication).toBe(
        "function",
      );
      for (const forged of [{}, { ...invocation }, new Proxy(invocation, {})])
        expect(() =>
          authorityAPI.assertDiagnosticSourcePublication(forged as any),
        ).toThrow();
      authorityAPI.assertDiagnosticUploadForward(invocation);
      if (which === "COMPLETE")
        authorityAPI.assertDiagnosticSourcePublication(invocation);
      else
        expect(() =>
          authorityAPI.assertDiagnosticSourcePublication(invocation),
        ).toThrow();
      // The negative publication gate must not fabricate cancellation of raw intake.
      authorityAPI.assertDiagnosticUploadForward(invocation);
      authorityAPI.closeDiagnosticInvocation(invocation);
      expect(() =>
        authorityAPI.assertDiagnosticSourcePublication(invocation),
      ).toThrow();
    }
  },
);

it('carries genuine VPS identity into prepared controls and private composition, and fences invocation drift',async()=>{
 const o=options(),source=o.activation.expectedSourceSha,invocation='1'.repeat(32);delete process.env.RENDER_SERVICE_ID;delete process.env.RENDER_GIT_BRANCH;delete process.env.RENDER_GIT_COMMIT;Object.assign(process.env,{PHASE30_TEST_RUNTIME:'vps',PHASE30_TEST_ARTIFACT_SHA:source,INVOCATION_ID:invocation});o.activation.expectedDeploymentId='vps-'+invocation;
 const b=create(o);expect(b.identity()).toMatchObject({service:'cdnn-phase30-test',deploymentId:o.activation.expectedDeploymentId,sourceSha:source});await b.start();expect(prepare.mock.calls[0][0].service).toBe('cdnn-phase30-test');inspect.mockResolvedValue(ready(b));const ticket=await b.activate(),composition=b.claimComposition(ticket);expect(composition.active.service).toBe('cdnn-phase30-test');expect(composition.declarations.runtimeIdentity.deploymentId).toBe(o.activation.expectedDeploymentId);expect(()=>b.claimComposition(ticket)).toThrow();
 const next=create(o);await next.start();inspect.mockClear();process.env.INVOCATION_ID='2'.repeat(32);await expect(next.activate()).rejects.toThrow();expect(inspect).not.toHaveBeenCalled();
});
