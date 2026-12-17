import { createDiagnosticUploadObservation } from "./diagnostic-upload-observation";
import { AttachmentLifecycleLedger } from "../lifecycle/attachment-lifecycle-ledger";
beforeEach(() => {
  jest
    .spyOn(AttachmentLifecycleLedger.prototype, "lockForTerminalRetention")
    .mockResolvedValue(undefined);
  jest
    .spyOn(AttachmentLifecycleLedger.prototype, "settleReplay")
    .mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());
import { Readable } from "node:stream";
import type { Pool } from "pg";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { ControlledCompletedUploadReplays } from "./controlled-completed-upload-replay";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
function root(count = 3) {
  const r = createPinnedPlanRoot(),
    attachmentId = r.inventory.attachments[0].id,
    op = r.operations.find((o) => o.kind === "UPLOAD")!;
  const add = (
    key: string,
    role: string,
    n: number,
    operationKey = "upload",
  ) => {
    r.allocationSlots.push({
      key,
      role,
      id: id(n),
      operationKey,
      attachmentId,
    });
    if (role !== "CLEANUP_JOB") (op.slotKeys as string[]).push(key);
  };
  add("upload-owner", "UPLOAD_OWNER", 900);
  add("source-job", "CLEANUP_JOB", 901, "cleanup-source");
  const attempts = [
    "z-creator",
    ...Array.from({ length: count - 1 }, (_, i) => "a-replay-" + i),
  ];
  Object.assign(op, {
    attemptKeys: attempts,
    creatorAttemptKey: "z-creator",
    replayOwners: attempts
      .slice(1)
      .map((attemptKey, i) => ({ attemptKey, slotKey: "replay-owner-" + i })),
  });
  for (let i = 0; i < count - 1; i++)
    add("replay-owner-" + i, "REPLAY_OWNER", 910 + i);
  const source = r.objectIdentities.find((o) => o.variant === "source")!;
  return {
    ...r,
    internalCleanup: [
      {
        key: "cleanup-source",
        sourceOperationKey: "upload",
        attachmentId,
        objectId: source.objectId,
        jobSlotKey: "source-job",
      },
    ],
  };
}
const declared = (r = root()) =>
  validatePinnedDeclarations(createPinnedPlanOptions(r))!;

function fixture() {
  const d = declared(),
    p = lowerPinnedRequestPlan(d),
    family = p.policies.find((f) => f.policyKey === "upload")!,
    i = family.instances[1],
    op = p.prepared.bindings!.operations.find((o) => o.key === i.instanceKey)!,
    candidate = p.prepared.requests!.candidates.find(
      (c) => c.key === family.candidateKey,
    )!,
    slot = p.prepared.slots.find((s) => s.key === op.slotKeys[0])!,
    active = {
      mode: "CONTROLLED",
      runId: d.envelope.runId,
      activationId: d.envelope.activationId,
      sourceSha: d.sourceSha,
      manifestSha256: d.manifestSha256,
      service: "srv-dahnerh594qs73fp3420",
      branch: "dev",
      deploymentId: d.deploymentId,
      bootId: id(990),
      notBefore: d.envelope.notBefore,
      expiresAt: d.envelope.expiresAt,
    },
    h = {
      runId: active.runId,
      operationKey: i.instanceKey,
      attemptKey: "request-original",
      attachmentId: op.attachmentId,
      policyKey: "upload",
      policyAttemptKey: i.policyAttemptKey,
      candidateKey: candidate.key,
      candidate,
      slots: [slot],
    },
    value = {
      actorId: d.inventory.actors[0].id,
      sessionId: d.inventory.actors[0].sessionIds[0],
      contentType: "image/jpeg",
      contentLength: 100,
    },
    query = jest.fn(
      async (_sql: string): Promise<{ rows: any[]; rowCount: number }> => ({
        rows: [],
        rowCount: 0,
      }),
    ),
    pool = { connect: jest.fn(async () => ({ query, release: jest.fn() })) },
    history = {
      runId: active.runId,
      policyKey: "upload",
      creatorOperationKey: family.instances[0].instanceKey,
      creatorAttemptKey: "z-creator",
      attachmentId: op.attachmentId,
      actorId: value.actorId,
      sessionId: value.sessionId,
      initiationFingerprint: d.inventory.attachments[0].initiation.fingerprint,
      claimId: id(980),
      supervisionId: id(981),
      source: {
        locator: {
          attachmentId: op.attachmentId,
          objectId: id(982),
          attemptId: id(983),
          kind: "source",
        },
        sizeBytes: 100,
        sha256: "b".repeat(64),
        version: "original",
      },
    },
    original = (x: unknown) => {
      if (x !== h) throw Error("foreign");
      return { handle: h, active };
    },
    source = { historicalSourceForReplay: jest.fn(() => history) },
    manager = new ControlledCompletedUploadReplays(
      pool as unknown as Pool,
      d,
      p,
      source as any,
      original as any,
    );
  return {
    d,
    p,
    h,
    value,
    pool,
    query,
    source,
    manager,
    active,
    slot,
    op,
    candidate,
    request: {
      actorId: value.actorId,
      attachmentId: h.attachmentId,
      contentType: value.contentType,
      contentLength: 100,
    },
  };
}
it("issues original disjoint one-use contexts and rejects copies/duplicate issuance without SQL", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal);
  expect(f.manager.owns(ctx)).toBe(true);
  expect(f.manager.owns({ ...ctx })).toBe(false);
  expect(() =>
    f.manager.issue(f.h as any, f.value, new AbortController().signal),
  ).toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it("consumes context before mismatched service request and invokes neither native refresh nor SQL", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    refresh = jest.fn();
  await expect(
    f.manager.run(
      ctx,
      { ...f.request, actorId: id(999) },
      refresh,
      Readable.from([]),
      async () => 1,
    ),
  ).rejects.toThrow();
  await expect(
    f.manager.run(ctx, f.request, refresh, Readable.from([]), async () => 1),
  ).rejects.toThrow();
  expect(refresh).not.toHaveBeenCalled();
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it("does not issue unpublished or mismatching original history", () => {
  const f = fixture();
  f.source.historicalSourceForReplay.mockReturnValue({
    ...f.source.historicalSourceForReplay(),
    actorId: id(999),
  });
  expect(() =>
    f.manager.issue(f.h as any, f.value, new AbortController().signal),
  ).toThrow();
});

function database(f: ReturnType<typeof fixture>) {
  let lease: string | undefined,
    commits = 0,
    loseCommit = 0,
    closed = false;
  const run = () => ({
    activation_id: f.active.activationId,
    source_sha: f.active.sourceSha,
    manifest_sha256: f.active.manifestSha256,
    service_id: f.active.service,
    boot_id: f.active.bootId,
    not_before: new Date(f.active.notBefore),
    expires_at: new Date(f.active.expiresAt),
    state: closed ? "CLOSED" : "ACTIVE",
    activation_control_required: true,
    preparation_sealed: true,
  });
  f.query.mockImplementation(async (sql) => {
    if (sql === "COMMIT") {
      commits++;
      if (commits === loseCommit) throw Error("private commit");
    }
    let rows: any[] = [];
    if (sql.includes("activation_controls"))
      rows = [
        {
          ...run(),
          state: "CONSUMED",
          branch: f.active.branch,
          deployment_id: f.active.deploymentId,
        },
      ];
    else if (sql.includes("FROM phase30_test_execution.runs")) rows = [run()];
    else if (sql.includes("request_attempts"))
      rows = [
        {
          state: "BOUND",
          bound_operation_key: f.h.operationKey,
          boot_id: f.active.bootId,
          candidate_key: f.h.candidateKey,
          method: f.candidate.method,
          path: f.candidate.path,
          auth_class: "AUTH",
          ingress_bytes: f.candidate.ingressBytes,
          egress_bytes: 0,
        },
      ];
    else if (sql.includes("bound_operations"))
      rows = [
        {
          state: "BOUND",
          bound_attempt_key: f.h.attemptKey,
          attachment_id: f.h.attachmentId,
          policy_key: "upload",
          policy_attempt_key: f.h.policyAttemptKey,
          slot_count: 1,
          processing_attempts: 0,
          source_upload_mode: "COMPLETED_REPLAY",
          finalization_mode: null,
          ingress_bytes: 100,
          egress_bytes: 0,
        },
      ];
    else if (sql.includes("operation_slots"))
      rows = [
        {
          ...f.slot,
          slot_key: f.slot.key,
          operation_key: f.h.operationKey,
          attachment_id: f.h.attachmentId,
          state: "BURNED",
        },
      ];
    else if (sql.includes("clock_timestamp"))
      rows = [{ observed_at: new Date(Date.parse(f.active.notBefore) + 1000) }];
    else if (sql.includes("attachment_upload_replay_leases"))
      rows = lease ? [{ owner: lease }] : [];
    return { rows, rowCount: rows.length };
  });
  return {
    setLease: (v?: string) => {
      lease = v;
    },
    lost: (n: number) => {
      loseCommit = n;
    },
    close: () => {
      closed = true;
    },
    commits: () => commits,
  };
}
async function finishBody(body: Readable) {
  body.resume();
  await new Promise<void>((r, e) => {
    if (body.closed) return r();
    body.once("close", r);
    body.once("error", e);
  });
}
it("enforces full native/refreshed ledger locks and helper closure before a successful no-lease cleanup/projection", async () => {
  const f = fixture(),
    db = database(f),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    body = Readable.from([Buffer.from("abc")]),
    refresh = jest.fn(async () => {});
  const result = await f.manager.run(
    ctx,
    f.request,
    refresh,
    body,
    async (a) => {
      await a.admit(async () => {
        db.setLease(a.owner);
        return {
          owner: a.owner,
          attachmentId: f.h.attachmentId,
          expectedBytes: 100,
        };
      });
      await a.withBody(async (b, _s, notify) => {
        expect(b).toBe(body);
        await finishBody(b);
        notify();
        return 1;
      });
      db.setLease();
      await a.settle();
      return a.stage(async () => ({ state: "READY" }));
    },
  );
  expect(result).toEqual({ state: "READY" });
  expect(refresh).toHaveBeenCalledTimes(3);
  expect(db.commits()).toBe(4);
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 0 });
});
it("never opens body after lost admission COMMIT and retains observer until actual original body close", async () => {
  const f = fixture(),
    db = database(f);
  db.lost(1);
  let release!: (e?: Error | null) => void;
  const body = new Readable({
      read() {},
      destroy(_e, cb) {
        release = cb;
      },
    }),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    reader = jest.fn();
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      body,
      async (a) => {
        await a.admit(async () => {
          db.setLease(a.owner);
          return {
            owner: a.owner,
            attachmentId: f.h.attachmentId,
            expectedBytes: 100,
          };
        });
        return a.withBody(reader);
      },
    ),
  ).rejects.toThrow();
  expect(reader).not.toHaveBeenCalled();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 1 });
  release();
  await new Promise<void>((r) => body.once("close", r));
  db.setLease();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 0 });
});
it("retains actual late spool task and local cleanup after abort rather than releasing on foreground rejection", async () => {
  const f = fixture(),
    db = database(f),
    abort = new AbortController(),
    ctx = f.manager.issue(f.h as any, f.value, abort.signal),
    body = Readable.from([Buffer.from("abc")]);
  let release!: () => void, entered!: () => void;
  const ready = new Promise<void>((r) => {
      entered = r;
    }),
    late = new Promise<void>((r) => {
      release = r;
    });
  const task = f.manager.run(
    ctx,
    f.request,
    async () => {},
    body,
    async (a) => {
      await a.admit(async () => {
        db.setLease(a.owner);
        return {
          owner: a.owner,
          attachmentId: f.h.attachmentId,
          expectedBytes: 100,
        };
      });
      return a.withBody(async (b, _signal, notify) => {
        await finishBody(b);
        entered();
        await late;
        notify();
        return 1;
      });
    },
  );
  await ready;
  abort.abort();
  await expect(task).rejects.toThrow();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 1 });
  db.setLease();
  release();
  await new Promise((r) => setImmediate(r));
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 0 });
});
it("preserves only native SessionFailure before SQL and closes escaped stage authority after callback", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    body = Readable.from([]),
    failure =
      new (require("../../auth/session/session.service").SessionFailure)(
        "SESSION_REVOKED",
      );
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {
        throw failure;
      },
      body,
      async (a) => a.stage(async () => 1),
    ),
  ).rejects.toBe(failure);
  expect(f.pool.connect).not.toHaveBeenCalled();
});

it("does not invoke a body consumer queued before original abort actually arrives", async () => {
  const f = fixture(),
    db = database(f),
    abort = new AbortController(),
    ctx = f.manager.issue(f.h as any, f.value, abort.signal),
    body = Readable.from([]),
    reader = jest.fn(async () => 1);
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      body,
      async (a) => {
        await a.admit(async () => {
          db.setLease(a.owner);
          return {
            owner: a.owner,
            attachmentId: f.h.attachmentId,
            expectedBytes: 100,
          };
        });
        const pending = a.withBody(reader);
        abort.abort();
        return pending;
      },
    ),
  ).rejects.toThrow();
  expect(reader).not.toHaveBeenCalled();
});
it("reserves a maximum of four original request observers before any asynchronous work", async () => {
  const f = fixture(),
    abort = new AbortController();
  let release!: () => void;
  const wait = new Promise<void>((r) => {
      release = r;
    }),
    contexts: any[] = [];
  for (let i = 0; i < 5; i++) {
    const copy = { ...f.h, attemptKey: "r" + i };
    (f.manager as any).original = () => ({ handle: copy, active: f.active });
    contexts.push(f.manager.issue(copy as any, f.value, abort.signal));
  }
  const work = jest.fn(async () => {
      await wait;
      throw Error("done");
    }),
    tasks = contexts.map((ctx) =>
      f.manager
        .run(ctx, f.request, async () => {}, Readable.from([]), work)
        .catch(() => undefined),
    );
  await Promise.resolve();
  const called = work.mock.calls.length;
  release();
  await Promise.all(tasks);
  expect(called).toBe(4);
});

it("cannot retire a live reserved observer before intake admission or steal foreground ownership", async () => {
  const f = fixture();
  database(f);
  const ctx = f.manager.issue(
      f.h as any,
      f.value,
      new AbortController().signal,
    ),
    body = Readable.from([]);
  await finishBody(body);
  let release!: () => void, entered!: () => void;
  const wait = new Promise<void>((r) => {
      release = r;
    }),
    ready = new Promise<void>((r) => {
      entered = r;
    });
  const task = f.manager
    .run(
      ctx,
      f.request,
      async () => {},
      body,
      async () => {
        entered();
        await wait;
        throw Error("stop");
      },
    )
    .catch(() => undefined);
  await ready;
  const result = await f.manager.retryRetirements();
  release();
  await task;
  expect(result).toEqual({ remaining: 1 });
  expect(f.pool.connect).not.toHaveBeenCalled();
});

it.each([
  "wrong-mode",
  "unburned-owner",
  "foreign-slot",
  "foreign-boot",
  "foreign-policy",
  "wrong-coarse-method",
] as const)(
  "fails closed on actual committed metadata %s before trusted work",
  async (mode) => {
    const f = fixture();
    database(f);
    const original = f.query.getMockImplementation()!;
    f.query.mockImplementation(async (sql) => {
      const result = await original(sql);
      if (mode === "wrong-mode" && sql.includes("bound_operations"))
        result.rows[0].source_upload_mode = "CREATE_SOURCE";
      if (mode === "unburned-owner" && sql.includes("operation_slots"))
        result.rows[0].state = "AVAILABLE";
      if (mode === "foreign-slot" && sql.includes("operation_slots"))
        result.rows[0].id = id(999);
      if (mode === "foreign-boot" && sql.includes("request_attempts"))
        result.rows[0].boot_id = id(999);
      if (mode === "foreign-policy" && sql.includes("bound_operations"))
        result.rows[0].policy_key = "foreign";
      if (mode === "wrong-coarse-method" && sql.includes("request_attempts"))
        result.rows[0].method = "GET";
      return result;
    });
    const ctx = f.manager.issue(
        f.h as any,
        f.value,
        new AbortController().signal,
      ),
      callback = jest.fn(async () => 1);
    await expect(
      f.manager.run(
        ctx,
        f.request,
        async () => {},
        Readable.from([]),
        (a) => a.stage(callback),
      ),
    ).rejects.toThrow();
    expect(callback).not.toHaveBeenCalled();
    expect(f.query.mock.calls.some(([sql]) => sql === "COMMIT")).toBe(false);
  },
);
it("keeps capacity owner held when spool cleanup notification is missing despite original task and body closure", async () => {
  const f = fixture(),
    db = database(f),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    body = Readable.from([]);
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      body,
      async (a) => {
        await a.admit(async () => {
          db.setLease(a.owner);
          return {
            owner: a.owner,
            attachmentId: f.h.attachmentId,
            expectedBytes: 100,
          };
        });
        await a.withBody(async (b) => {
          await finishBody(b);
        });
        await a.settle();
        return 1;
      },
    ),
  ).rejects.toThrow();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 1 });
  expect(
    AttachmentLifecycleLedger.prototype.settleReplay,
  ).not.toHaveBeenCalled();
});
it("foreign retained replay lease cannot be stolen even after original run closes", async () => {
  const f = fixture(),
    db = database(f),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    body = Readable.from([]);
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      body,
      async (a) => {
        await a.admit(async () => {
          db.setLease(a.owner);
          return {
            owner: a.owner,
            attachmentId: f.h.attachmentId,
            expectedBytes: 100,
          };
        });
        await a.withBody(async (b, _s, notify) => {
          await finishBody(b);
          notify();
        });
        db.setLease(id(999));
        db.close();
        throw Error("close");
      },
    ),
  ).rejects.toThrow();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 1 });
  expect(
    AttachmentLifecycleLedger.prototype.settleReplay,
  ).not.toHaveBeenCalled();
  db.setLease();
  await new Promise((r) => setImmediate(r));
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 0 });
});
it("no success is returned after an actual forward COMMIT loses acknowledgement", async () => {
  const f = fixture(),
    db = database(f);
  db.lost(1);
  const ctx = f.manager.issue(
    f.h as any,
    f.value,
    new AbortController().signal,
  );
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      Readable.from([]),
      (a) => a.stage(async () => ({ state: "READY" })),
    ),
  ).rejects.toThrow("Attachments unavailable");
  expect(db.commits()).toBe(1);
});
it("keeps an original cleanup observer after settlement ACK loss and re-inspects absence without a second capacity decrement", async () => {
  const f = fixture(),
    db = database(f);
  let fail = true;
  const original = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql) => {
    if (sql === "COMMIT" && db.commits() >= 2 && fail)
      throw Error("unknown cleanup ACK");
    return original(sql);
  });
  const ctx = f.manager.issue(
      f.h as any,
      f.value,
      new AbortController().signal,
    ),
    body = Readable.from([]);
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      body,
      async (a) => {
        await a.admit(async () => {
          db.setLease(a.owner);
          return {
            owner: a.owner,
            attachmentId: f.h.attachmentId,
            expectedBytes: 100,
          };
        });
        await a.withBody(async (b, _s, notify) => {
          await finishBody(b);
          notify();
        });
        db.setLease();
        await a.settle();
        return 1;
      },
    ),
  ).rejects.toThrow();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 1 });
  fail = false;
  await new Promise((r) => setImmediate(r));
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 0 });
  expect(
    AttachmentLifecycleLedger.prototype.settleReplay,
  ).not.toHaveBeenCalled();
});

it("retains original error observer until actual unread body close even when no admission was attempted", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal);
  let release!: (error: Error | null) => void;
  const body = new Readable({
    read() {},
    destroy(_e, cb) {
      release = cb;
    },
  });
  await expect(
    f.manager.run(
      ctx,
      f.request,
      async () => {},
      body,
      async () => {
        throw Error("before admission");
      },
    ),
  ).rejects.toThrow();
  const count = body.listenerCount("error");
  body.once("error", () => {});
  const closed = new Promise<void>((r) => body.once("close", r));
  release(Error("late original destroy"));
  await closed;
  expect(count).toBeGreaterThan(0);
  expect(body.listenerCount("error")).toBe(0);
});

it("retires a committed owner after cancellation in the dispatch microtask gap without inventing helper closure", async () => {
  const f = fixture(),
    db = database(f),
    abort = new AbortController(),
    ctx = f.manager.issue(f.h as any, f.value, abort.signal),
    body = Readable.from([]),
    reader = jest.fn(async () => 1),
    originalThen = Promise.prototype.then;
  let intercepted = false;
  const spy = jest
    .spyOn(Promise.prototype, "then")
    .mockImplementation(function (
      this: Promise<unknown>,
      fulfilled: any,
      rejected: any,
    ): any {
      if (
        !intercepted &&
        typeof fulfilled === "function" &&
        String(fulfilled).includes("callback(body, signal")
      ) {
        intercepted = true;
        abort.abort();
      }
      return originalThen.call(this, fulfilled, rejected);
    });
  try {
    await expect(
      f.manager.run(
        ctx,
        f.request,
        async () => {},
        body,
        async (a) => {
          await a.admit(async () => {
            db.setLease(a.owner);
            return {
              owner: a.owner,
              attachmentId: f.h.attachmentId,
              expectedBytes: 100,
            };
          });
          return a.withBody(reader);
        },
      ),
    ).rejects.toThrow();
  } finally {
    spy.mockRestore();
  }
  expect(intercepted).toBe(true);
  expect(reader).not.toHaveBeenCalled();
  await new Promise((r) => setImmediate(r));
  expect(body.closed).toBe(true);
  db.setLease();
  expect(await f.manager.retryRetirements()).toEqual({ remaining: 0 });
});
it("diagnostic replay inspection retains ORIGINAL active identity independently of its detached SQL tuple", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal),
    inspect = (f.manager as any).inspectDiagnosticContext.bind(f.manager);
  expect(inspect(ctx, f.active)).toEqual({
    attachmentId: f.h.attachmentId,
    policyKey: f.op.policyKey,
    policyAttemptKey: f.op.policyAttemptKey,
    mode: "COMPLETED_REPLAY",
    actorId: f.value.actorId,
    sessionId: f.value.sessionId,
    initiationFingerprint: f.d.inventory.attachments.find(a => a.id === f.h.attachmentId)!.initiation.fingerprint,

  });
  expect(() => inspect(ctx, { ...f.active })).toThrow();
  expect(() => inspect({ ...ctx }, f.active)).toThrow();
  await expect(
    f.manager.run(
      ctx,
      { ...f.request, actorId: id(999) },
      async () => {},
      Readable.from([]),
      async () => 0,
    ),
  ).rejects.toThrow();
  expect(f.manager.owns(ctx)).toBe(true);
  expect(() => inspect(ctx, f.active)).toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it("observes only the exact manager-issued replay context and strips private context metadata", async () => {
  const f = fixture(), ctx = f.manager.issue(f.h as any, f.value, new AbortController().signal), frames: any[] = [];
  const inspect = ControlledCompletedUploadReplays.prototype.inspectDiagnosticContext;
  const observer = createDiagnosticUploadObservation({
    identity: { runId: f.active.runId, sourceSha: f.d.sourceSha, manifestSha256: f.d.manifestSha256, deploymentId: f.d.deploymentId },
    identify: context => inspect.call(f.manager, context, f.active as Parameters<typeof inspect>[1]),
    snapshot: () => ({ state: "OPEN", sdk: { total: 0, put: 0, head: 0, get: 0, delete: 0, other: 0, overflow: false, unknown: false }, operations: { state: "OPEN", pendingTasks: 0, pendingBodies: 0 }, transport: { state: "OPEN", pendingOriginalTasks: 0, requestsCreated: 0, socketsCreated: 0, liveRequests: 0, liveSockets: 0 } }),
    inspectClosure: () => { throw Error("UNSETTLED"); }, emit: frame => frames.push(frame),
  });
  const value = { state: "PENDING" };
  expect(await observer.run(ctx, f.h.attachmentId, async () => value)).toBe(value);
  expect(frames[0]).toMatchObject({ mode: "COMPLETED_REPLAY", policyKey: f.h.policyKey, policyAttemptKey: f.h.policyAttemptKey, candidateNoAdditionalProviderCalls: true });
  expect(JSON.stringify(frames)).not.toContain(f.value.sessionId);
  expect(JSON.stringify(frames)).not.toContain(f.value.actorId);
  await observer.run({ ...ctx }, f.h.attachmentId, async () => value);
  expect(frames[1]).toMatchObject({ mode: "UNRECOGNIZED", proof: "NOT_PROVEN" });
  expect(f.pool.connect).not.toHaveBeenCalled();
});
