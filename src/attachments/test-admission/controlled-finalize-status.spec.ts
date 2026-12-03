import { createControlledVideoPlanRoot } from "../../../test/phase30/pinned-video-plan-fixture";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { RunLedger } from "./run-ledger";
import type { Pool, PoolClient } from "pg";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import {
  ControlledFinalizeStatuses,
  type ControlledFinalizeStatusContext,
} from "./controlled-finalize-status";
import type { MatchedBoundOperation, ControlledActiveRun } from "./run-ledger";
import { SessionFailure } from "../../auth/session/session.service";
import { AttachmentQuotaLedger } from "../attachment-quota-ledger";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-repository";
import { AttachmentFinalizationError } from "../finalization/attachment-finalization-ledger";
import * as drafts from "../initiation/attachment-draft-repository";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
function fixture(image: boolean | "VIDEO" = false) {
  const mediaFormat = image === "VIDEO" ? "VIDEO" : image ? "IMAGE" : "TEXT";
  const raw = image === "VIDEO" ? createControlledVideoPlanRoot(true) : image
      ? createControlledImagePlanRoot(true)
      : createPinnedPlanRoot(),
    a = raw.inventory.attachments[0];
  if (!image) {
    a.initiation.filename = "a.txt";
    a.initiation.mime = "text/plain";
    raw.operations.find((o) => o.kind === "UPLOAD")!.contentType = "text/plain";
    const thumb = raw.objectIdentities.find((o) => o.variant === "thumbnail")!,
      removed = new Set([
        thumb.objectId,
        thumb.putClaimId,
        thumb.supervisionId,
      ]);
    raw.objectIdentities = raw.objectIdentities.filter((o) => o !== thumb);
    raw.allocationSlots = raw.allocationSlots.filter((s) => !removed.has(s.id));
    for (const o of raw.operations)
      o.slotKeys = (o.slotKeys as string[]).filter((k) =>
        raw.allocationSlots.some((s) => s.key === k),
      );
    raw.allocationSlots.push({
      key: "processing-owner",
      operationKey: "finalize",
      role: "PROCESSING_OWNER",
      id: id(900),
      attachmentId: a.id,
    });
    const final = raw.operations.find((o) => o.kind === "FINALIZE")!;
    (final.slotKeys as string[]).push("processing-owner");
    Object.assign(final, {
      attemptKeys: ["z-producer", "a-status"],
      producerAttemptKey: "z-producer",
      statusCharges: {
        authenticatedRequests: 1,
        anonymousRequests: 0,
        ingressBytes: 0,
        authenticatedEgressBytes: 0,
        anonymousEgressBytes: 0,
        processingAttempts: 0,
      },
    });
  }
  const d = validatePinnedDeclarations(createPinnedPlanOptions(raw))!,
    p = lowerPinnedRequestPlan(d),
    policy = p.policies.find((o) => o.policyKey === "finalize")!,
    instance = policy.instances.find(
      (i) => i.finalizationMode === "STATUS_ONLY",
    )!,
    candidate = p.prepared.requests!.candidates.find(
      (c) => c.key === policy.candidateKey,
    )!,
    attempt = p.prepared.requests!.attempts.find(
      (a) => a.candidateKey === candidate.key,
    )!;
  const active: ControlledActiveRun = {
    mode: "CONTROLLED",
    runId: d.envelope.runId,
    activationId: d.envelope.activationId,
    sourceSha: d.sourceSha,
    manifestSha256: d.manifestSha256,
    service: "srv-dahnerh594qs73fp3420",
    branch: "dev",
    deploymentId: d.deploymentId,
    bootId: id(901),
    notBefore: d.envelope.notBefore,
    expiresAt: d.envelope.expiresAt,
  };
  const h: MatchedBoundOperation = Object.freeze({
    runId: active.runId,
    attemptKey: attempt.key,
    operationKey: instance.instanceKey,
    attachmentId: a.id,
    slots: Object.freeze([]),
    policyKey: policy.policyKey,
    policyAttemptKey: instance.policyAttemptKey,
    candidateKey: candidate.key,
    candidate: Object.freeze({ ...candidate }),
  });
  let state = "READY",
    observed = new Date(Date.parse(active.notBefore) + 1000),
    failSql: string | undefined,
    commitFailure = 0,
    commits = 0,
    operationProcessing = 0,
    actualMode: string | null = "STATUS_ONLY",
    actualFormat: string | null = image ? mediaFormat : null,
    closed = false;
  const events: string[] = [],
    row = () => ({
      id: a.id,
      state,
      format: mediaFormat,
      expectedBytes: 100,
      filename: "a.txt",
      caption: "",
      alt: "",
      metadataVersion: 0,
      expiresAt: active.expiresAt,
    });
  const runRow = () => ({
    run_id: active.runId,
    activation_id: active.activationId,
    source_sha: active.sourceSha,
    manifest_sha256: active.manifestSha256,
    service_id: active.service,
    boot_id: active.bootId,
    not_before: new Date(active.notBefore),
    expires_at: new Date(active.expiresAt),
    state: closed ? "CLOSED" : "ACTIVE",
    activation_control_required: true,
    preparation_sealed: true,
  });
  const controlRow = () => ({
    ...runRow(),
    branch: active.branch,
    deployment_id: active.deploymentId,
    state: "CONSUMED",
  });
  const query = jest.fn(async (sql: string) => {
    events.push(sql);
    if (failSql && sql.includes(failSql)) throw Error("private SQL detail");
    if (sql === "COMMIT") {
      commits++;
      if (commits === commitFailure) throw Error("unknown COMMIT");
    }
    return {
      rowCount: 1,
      rows: sql.includes("activation_controls")
        ? [controlRow()]
        : sql.includes("FROM phase30_test_execution.runs")
          ? [runRow()]
          : sql.includes("request_attempts")
            ? [
                {
                  candidate_key: h.candidateKey,
                  bound_operation_key: h.operationKey,
                  boot_id: active.bootId,
                  state: "BOUND",
                  method: candidate.method,
                  path: candidate.path,
                  auth_class: candidate.authClass,
                  ingress_bytes: "0",
                  egress_bytes: "0",
                },
              ]
            : sql.includes("bound_operations")
              ? [
                  {
                    operation_key: h.operationKey,
                    attachment_id: h.attachmentId,
                    bound_attempt_key: h.attemptKey,
                    policy_key: h.policyKey,
                    policy_attempt_key: h.policyAttemptKey,
                    state: "BOUND",
                    slot_count: 0,
                    processing_attempts: operationProcessing,
                    finalization_mode: actualMode,
                    finalization_format: actualFormat,
                    ingress_bytes: "0",
                    egress_bytes: "0",
                  },
                ]
              : sql.includes("clock_timestamp() AS observed_at")
                ? [{ observed_at: observed }]
                : [],
    };
  });
  const client = { query, release: jest.fn() } as unknown as PoolClient,
    connect = jest.fn(async () => client),
    pool = { connect } as unknown as Pool,
    original = jest.fn((value: unknown) => {
      if (value !== h) throw Error("foreign");
      return { handle: h, active };
    });
  const quota = jest
      .spyOn(AttachmentQuotaLedger.prototype, "consumeRead")
      .mockImplementation(async () => {
        events.push("RATE");
      }),
    lock = jest
      .spyOn(drafts, "lockAuthorizedDraft")
      .mockImplementation(async () => {
        events.push("ACL");
        return { ...row(), state } as never;
      }),
    read = jest
      .spyOn(drafts, "readDraftStatus")
      .mockImplementation(async () => {
        events.push("PROJECTION");
        return row() as drafts.AttachmentDraftStatus;
      });
  const executor = new ControlledFinalizeStatuses(pool, d, p, original),
    abort = new AbortController(),
    identity = {
      actorId: raw.inventory.actors[0].id,
      sessionId: raw.inventory.actors[0].sessionIds[0],
    },
    refresh = jest.fn(async () => {
      events.push("NATIVE");
    }),
    issue = () => executor.issue(h, identity, abort.signal);
  return {
    d,
    p,
    h,
    active,
    identity,
    requestIdentity: {
      actorId: identity.actorId,
      attachmentId: h.attachmentId,
    },
    executor,
    abort,
    refresh,
    issue,
    events,
    query,
    connect,
    quota,
    lock,
    read,
    original,
    pool,
    setState: (v: string) => {
      state = v;
    },
    expire: () => {
      observed = new Date(active.expiresAt);
    },
    close: () => {
      closed = true;
    },
    fail: (s: string) => {
      failSql = s;
    },
    loseCommit: (n: number) => {
      commitFailure = n;
    },
    setFormat: (format: string | null) => {
      actualFormat = format;
    },
    setMode: (mode: string | null) => {
      actualMode = mode;
    },
    wrongProcessing: () => {
      operationProcessing = 1;
    },
  };
}
afterEach(() => jest.restoreAllMocks());
it.each(["PENDING", "READY", "REJECTED"])(
  "uses two independently gated read transactions and no producer fallback for %s",
  async (state) => {
    const f = fixture();
    f.setState(state);
    const ctx = f.issue();
    expect(f.executor.owns(ctx)).toBe(true);
    expect(f.executor.owns({ ...ctx })).toBe(false);
    const result = await f.executor.run(ctx, f.requestIdentity, f.refresh);
    expect(result.state).toBe(state);
    expect(Object.isFrozen(result)).toBe(true);
    expect(f.quota).toHaveBeenCalledTimes(1);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.refresh).toHaveBeenCalledTimes(2);
    expect(
      f.events.filter((e) =>
        ["NATIVE", "RATE", "PROJECTION", "COMMIT"].includes(e),
      ),
    ).toEqual(["NATIVE", "RATE", "COMMIT", "NATIVE", "PROJECTION", "COMMIT"]);
    expect(
      f.events.filter((e) => e.includes("FROM phase30_test_execution.runs")),
    ).toHaveLength(2);
  },
);
it("consumes contexts before any await and rejects copies, foreign contexts and reissue", async () => {
  const f = fixture(),
    ctx = f.issue();
  expect(() => f.issue()).toThrow(AttachmentInitiationUnavailable);
  await expect(
    f.executor.run(
      { ...ctx } as ControlledFinalizeStatusContext,
      f.requestIdentity,
      f.refresh,
    ),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  let release!: () => void;
  const gate = new Promise<void>((r) => {
      release = r;
    }),
    work = f.executor.run(ctx, f.requestIdentity, async () => {
      await gate;
    });
  await expect(
    f.executor.run(ctx, f.requestIdentity, f.refresh),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  expect(f.executor.owns(ctx)).toBe(true);
  release();
  await work;
});
it("rejects original nonstatus and foreign zero-role handles despite status-shaped fields", () => {
  const f = fixture();
  expect(() =>
    f.executor.issue({ ...f.h }, f.identity, f.abort.signal),
  ).toThrow(AttachmentInitiationUnavailable);
  for (const path of [
    "/api/v1/attachments",
    "/api/v1/attachments/" + f.h.attachmentId,
  ]) {
    const h = { ...f.h, candidate: { ...f.h.candidate, path } };
    const other = new ControlledFinalizeStatuses(f.pool, f.d, f.p, () => ({
      handle: h,
      active: f.active,
    }));
    expect(() => other.issue(h, f.identity, f.abort.signal)).toThrow(
      AttachmentInitiationUnavailable,
    );
  }
});
it("rejects tampered complete mode/prepared mapping before I/O", () => {
  const f = fixture(),
    p = structuredClone(f.p);
  (
    p.policies.find((x) => x.policyKey === "finalize")!.instances[1] as any
  ).finalizationMode = "PRODUCER";
  expect(
    () => new ControlledFinalizeStatuses(f.pool, f.d, p, f.original),
  ).toThrow(AttachmentInitiationUnavailable);
  expect(f.connect).not.toHaveBeenCalled();
});
it("anchors full original pins and actor/session rather than a claimed mode", () => {
  const f = fixture();
  for (const field of [
    "manifestSha256",
    "sourceSha",
    "deploymentId",
    "expiresAt",
  ] as const) {
    const active = { ...f.active, [field]: "foreign" };
    const other = new ControlledFinalizeStatuses(f.pool, f.d, f.p, () => ({
      handle: f.h,
      active,
    }));
    expect(() => other.issue(f.h, f.identity, f.abort.signal)).toThrow(
      AttachmentInitiationUnavailable,
    );
  }
  expect(() =>
    f.executor.issue(
      f.h,
      { ...f.identity, sessionId: id(999) },
      f.abort.signal,
    ),
  ).toThrow(AttachmentInitiationUnavailable);
});
it("detaches configured plans and issued identity before awaits", async () => {
  const f = fixture(),
    ctx = f.issue();
  f.p.policies = [];
  f.p.prepared.bindings!.operations.splice(0);
  f.identity.actorId = id(999);
  await expect(
    f.executor.run(ctx, f.requestIdentity, f.refresh),
  ).resolves.toMatchObject({
    state: "READY",
  });
});
it.each([1, 2])(
  "preserves actual SessionFailure from native refresh %s",
  async (which) => {
    const f = fixture(),
      failure = new SessionFailure("AUTH_UNAUTHORIZED");
    let n = 0;
    await expect(
      f.executor.run(f.issue(), f.requestIdentity, async () => {
        if (++n === which) throw failure;
      }),
    ).rejects.toBe(failure);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.quota).toHaveBeenCalledTimes(which - 1);
  },
);
it("sanitizes arbitrary native and SQL errors", async () => {
  const f = fixture();
  await expect(
    f.executor.run(f.issue(), f.requestIdentity, async () => {
      throw { status: 401, message: "private" };
    }),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  const g = fixture();
  g.fail("bound_operations");
  await expect(
    g.executor.run(g.issue(), g.requestIdentity, g.refresh),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
});
it.each(["TEMPORARY", "UPLOADING"])(
  "rejects finalize-state conflict %s without returning a status",
  async (state) => {
    const f = fixture();
    f.setState(state);
    await expect(
      f.executor.run(f.issue(), f.requestIdentity, f.refresh),
    ).rejects.toBeInstanceOf(AttachmentFinalizationError);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.quota).toHaveBeenCalledTimes(1);
  },
);
it.each([1, 2])(
  "returns no DTO for unknown transaction %s COMMIT and cannot retry",
  async (n) => {
    const f = fixture();
    f.loseCommit(n);
    const ctx = f.issue();
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.query).toHaveBeenCalledWith("ROLLBACK");
  },
);
it("denies closed/expired/cancelled or wrong actual SQL operation facts", async () => {
  for (const mode of ["close", "expire", "abort", "processing"]) {
    const f = fixture(),
      ctx = f.issue();
    if (mode === "close") f.close();
    if (mode === "expire") f.expire();
    if (mode === "abort") f.abort.abort();
    if (mode === "processing") f.wrongProcessing();
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.quota).not.toHaveBeenCalled();
  }
});
it("retains rate admission when the run closes between the two transactions", async () => {
  const f = fixture();
  let n = 0;
  await expect(
    f.executor.run(f.issue(), f.requestIdentity, async () => {
      if (++n === 2) f.close();
    }),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  expect(f.quota).toHaveBeenCalledTimes(1);
  expect(f.read).not.toHaveBeenCalled();
});

it.each(["rate", "projection"])(
  "additional request signal tightens original lifetime during %s wait",
  async (stage) => {
    const f = fixture(),
      ctx = f.issue(),
      abort = new AbortController();
    if (stage === "rate")
      f.quota.mockImplementation(async () => {
        await Promise.resolve();
        abort.abort();
      });
    else
      f.read.mockImplementation(async () => {
        await Promise.resolve();
        abort.abort();
        return { state: "READY" } as never;
      });
    await expect(
      (f.executor.run as any)(ctx, f.requestIdentity, f.refresh, abort.signal),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.executor.owns(ctx)).toBe(true);
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.query).toHaveBeenCalledWith("ROLLBACK");
  },
);
it("rejects a forged optional signal after consuming the original context", async () => {
  const f = fixture(),
    ctx = f.issue();
  await expect(
    (f.executor.run as any)(ctx, f.requestIdentity, f.refresh, {
      aborted: false,
    }),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  expect(f.connect).not.toHaveBeenCalled();
  await expect(
    f.executor.run(ctx, f.requestIdentity, f.refresh),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
});

it("caches one status issuer per ledger/configuration and forbids reconfiguration without I/O", () => {
  const f = fixture(),
    ledger = new RunLedger(f.pool),
    issuer = ledger.controlledFinalizeStatuses(f.d, f.p);
  expect(issuer).toBeInstanceOf(ControlledFinalizeStatuses);
  expect(ledger.controlledFinalizeStatuses(f.d, f.p)).toBe(issuer);
  expect(() =>
    ledger.controlledFinalizeStatuses(f.d, structuredClone(f.p)),
  ).toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});

it.each(["actorId", "attachmentId"] as const)(
  "rejects wrong service request %s before native/SQL and consumes context",
  async (field) => {
    const f = fixture(),
      ctx = f.issue();
    await expect(
      f.executor.run(
        ctx,
        { ...f.requestIdentity, [field]: id(999) },
        f.refresh,
      ),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.refresh).not.toHaveBeenCalled();
    expect(f.connect).not.toHaveBeenCalled();
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
  },
);
it("rejects service request correlation getters without observing them", async () => {
  const f = fixture(),
    ctx = f.issue();
  let observed = false;
  const request = { ...f.requestIdentity };
  Object.defineProperty(request, "actorId", {
    enumerable: true,
    get() {
      observed = true;
      return f.requestIdentity.actorId;
    },
  });
  await expect(f.executor.run(ctx, request, f.refresh)).rejects.toThrow(
    AttachmentInitiationUnavailable,
  );
  expect(observed).toBe(false);
  expect(f.refresh).not.toHaveBeenCalled();
  expect(f.connect).not.toHaveBeenCalled();
});

it.each([null, "PRODUCER", "FORGED"])(
  "requires committed SQL STATUS_ONLY mode, rejects %s before product rate or projection",
  async (mode) => {
    const f = fixture();
    f.setMode(mode);
    await expect(
      f.executor.run(f.issue(), f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.quota).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  },
);
it("rechecks immutable SQL mode in projection gate after committed rate", async () => {
  const f = fixture();
  let n = 0;
  await expect(
    f.executor.run(f.issue(), f.requestIdentity, async () => {
      if (++n === 2) f.setMode(null);
    }),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  expect(f.quota).toHaveBeenCalledTimes(1);
  expect(f.read).not.toHaveBeenCalled();
});

it.each(["PENDING", "READY", "REJECTED"])(
  "IMAGE STATUS projects %s with read-only independent stages",
  async (state) => {
    const f = fixture(true);
    f.setState(state);
    const ctx = f.issue();
    expect((f.executor as any).format(ctx)).toBe("IMAGE");
    expect(() => (f.executor as any).format({ ...ctx })).toThrow(
      AttachmentInitiationUnavailable,
    );
    const result = await f.executor.run(ctx, f.requestIdentity, f.refresh);
    expect(result).toMatchObject({ state, format: "IMAGE" });
    expect(f.quota).toHaveBeenCalledTimes(1);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.query.mock.calls.filter(([sql]) => sql === "COMMIT")).toHaveLength(
      2,
    );
    expect((f.executor as any).format(ctx)).toBe("IMAGE");
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
  },
);

it.each([null, "TEXT"])(
  "IMAGE STATUS rejects actual SQL format %s before product rate",
  async (actual) => {
    const f = fixture(true),
      ctx = f.issue();
    f.setFormat(actual);
    await expect(
      f.executor.run(ctx, f.requestIdentity, f.refresh),
    ).rejects.toThrow(AttachmentInitiationUnavailable);
    expect(f.quota).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  },
);
it("legacy TEXT STATUS rejects an actual IMAGE row marker", async () => {
  const f = fixture(),
    ctx = f.issue();
  f.setFormat("IMAGE");
  await expect(
    f.executor.run(ctx, f.requestIdentity, f.refresh),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  expect(f.quota).not.toHaveBeenCalled();
});
it("IMAGE STATUS rejects substituted prepared graph and never evaluates declaration getters", () => {
  const f = fixture(true),
    p = JSON.parse(JSON.stringify(f.p));
  p.prepared.internalCleanup = p.prepared.internalCleanup.filter(
    (e: any) => e.kind !== "THUMBNAIL",
  );
  expect(
    () => new ControlledFinalizeStatuses(f.pool, f.d, p, f.original),
  ).toThrow(AttachmentInitiationUnavailable);
  let reads = 0;
  const d = JSON.parse(JSON.stringify(f.d));
  Object.defineProperty(d, "operations", {
    enumerable: true,
    get() {
      reads++;
      return f.d.operations;
    },
  });
  expect(
    () => new ControlledFinalizeStatuses(f.pool, d, f.p, f.original),
  ).toThrow(AttachmentInitiationUnavailable);
  expect(reads).toBe(0);
});
it("IMAGE STATUS rejects wrong current domain row format after read-rate commit", async () => {
  const f = fixture(true),
    ctx = f.issue();
  f.lock.mockResolvedValueOnce({
    id: f.h.attachmentId,
    state: "READY",
    format: "TEXT",
  } as never);
  await expect(
    f.executor.run(ctx, f.requestIdentity, f.refresh),
  ).rejects.toThrow(AttachmentFinalizationError);
  expect(f.quota).toHaveBeenCalledTimes(1);
  expect(f.read).not.toHaveBeenCalled();
});
it("format lookup retains original aborted ownership without reissuing a continuation", async () => {
  const f = fixture(true),
    ctx = f.issue();
  f.abort.abort();
  expect(f.executor.owns(ctx)).toBe(true);
  expect((f.executor as any).format(ctx)).toBe("IMAGE");
  await expect(
    f.executor.run(ctx, f.requestIdentity, f.refresh),
  ).rejects.toThrow(AttachmentInitiationUnavailable);
  expect(f.connect).not.toHaveBeenCalled();
});

it.each(["PENDING","READY","REJECTED"])("VIDEO STATUS projects %s with zero producer resources and no child or allocation",async state=>{
 const f=fixture("VIDEO");f.setState(state);const context=f.issue();expect(f.executor.format(context)).toBe("VIDEO");
 expect(f.h.slots).toHaveLength(0);const result=await f.executor.run(context,f.requestIdentity,f.refresh);expect(result).toMatchObject({state,format:"VIDEO"});
 expect(f.events.some(event=>/^\s*(INSERT|UPDATE|DELETE)\b/.test(event))).toBe(false);expect(f.quota).toHaveBeenCalledTimes(1);expect(f.read).toHaveBeenCalledTimes(1);expect(f.refresh).toHaveBeenCalledTimes(2);
});
it.each(["IMAGE","TEXT",null])("VIDEO STATUS rejects foreign SQL marker %s before product rate",async format=>{
 const f=fixture("VIDEO"),context=f.issue();f.setFormat(format);await expect(f.executor.run(context,f.requestIdentity,f.refresh)).rejects.toThrow();expect(f.quota).not.toHaveBeenCalled();expect(f.read).not.toHaveBeenCalled();
});
it("diagnostic STATUS inspection requires original active object and unused context while historical owns stays distinct", async () => {
  const f = fixture(true),
    ctx = f.issue(),
    inspect = (f.executor as any).inspectDiagnosticContext.bind(f.executor);
  expect(inspect(ctx, f.active)).toMatchObject({
    attachmentId: f.h.attachmentId,
    mode: "STATUS_ONLY",
    format: "IMAGE",
  });
  expect(() => inspect(ctx, { ...f.active })).toThrow();
  expect(() => inspect({ ...ctx }, f.active)).toThrow();
  await expect(
    f.executor.run(ctx, { ...f.requestIdentity, actorId: id(999) }, f.refresh),
  ).rejects.toThrow();
  expect(f.executor.owns(ctx)).toBe(true);
  expect(() => inspect(ctx, f.active)).toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});
