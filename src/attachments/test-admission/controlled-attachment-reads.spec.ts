import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  createPinnedPlanFixture,
  createPinnedPlanOptions,
} from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import {
  ControlledAttachmentReads,
  handoffControlledRead,
} from "./controlled-attachment-reads";
import { R2AttachmentStorage } from "../storage/r2-attachment-storage";
import { HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { SessionFailure } from "../../auth/session/session.service";
import type { ControlledActiveRun, MatchedBoundOperation } from "./run-ledger";
function fixture(method: "GET" | "HEAD" = "GET", range: string | null = null) {
  const now = Date.now(),
    plan = createPinnedPlanFixture(now),
    raw = JSON.parse(plan.options.manifest!.toString());
  Object.assign(
    raw.operations.find((o: any) => o.kind === "READ"),
    { method, range },
  );
  const options = createPinnedPlanOptions(raw);
  options.nowMs = now;
  options.receipt.observedAt = new Date(now).toISOString();
  const d = validatePinnedDeclarations(options)!,
    p = lowerPinnedRequestPlan(d),
    policy = p.policies.find((v) => v.policyKey === "read")!,
    candidate = p.prepared.requests!.candidates.find(
      (v) => v.key === policy.candidateKey,
    )!;
  const op = d.operations.find((o) => o.kind === "READ")!,
    actor = d.inventory.actors[0],
    principal = { actorId: actor.id, sessionId: actor.sessionIds[0] };
  const h = {
    runId: d.envelope.runId,
    attemptKey: "request",
    operationKey: policy.instances[0].instanceKey,
    attachmentId: op.attachmentId,
    slots: [],
    policyKey: policy.policyKey,
    policyAttemptKey: policy.instances[0].policyAttemptKey,
    candidateKey: candidate.key,
    candidate,
  } as MatchedBoundOperation;
  const active = {
    ...d.envelope,
    sourceSha: d.sourceSha,
    manifestSha256: d.manifestSha256,
    service: "srv-dahnerh594qs73fp3420",
    branch: "dev",
    deploymentId: d.deploymentId,
    bootId: "11111111-1111-4111-8111-111111111111",
    mode: "CONTROLLED",
  } as unknown as ControlledActiveRun;
  let locked = false,
    revoked = false,
    dbNow = now;
  const sql: string[] = [];
  const query = jest.fn(async (text: string) => {
    sql.push(text);
    if (text === "BEGIN") locked = true;
    if (text === "COMMIT" || text === "ROLLBACK") locked = false;
    return {
      rows: text.includes("SELECT r.expires_at")
        ? revoked
          ? []
          : [{ expires_at: new Date(active.expiresAt) }]
        : text.includes("clock_timestamp()")
          ? [{ observed_at: new Date(dbNow) }]
          : [],
    };
  });
  const pool = {
    connect: jest.fn(async () => ({ query, release: jest.fn() })),
  };
  const manager = new ControlledAttachmentReads(pool as any, d, p, (input) => {
    if (input !== h) throw Error("FOREIGN");
    return { handle: h, active };
  });
  const bytes = Buffer.from("abc"),
    identity = d.objectIdentities.find((o) => o.variant === "normalized")!;
  const selected = {
    format: "IMAGE" as const,
    object: {
      locator: {
        attachmentId: identity.attachmentId,
        attemptId: identity.attemptId,
        objectId: identity.objectId,
        kind: "normalized" as const,
      },
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
      version: '"v1"',
    },
  };
  const domain = {
    request: {
      attachmentId: h.attachmentId,
      method,
      variant: "normalized" as const,
      range: range ?? undefined,
      constraint: "CURRENT_PARENT" as const,
    },
    refresh: jest.fn(async () => principal.actorId as string | null),
    rate: jest.fn(async () => {}),
    select: jest.fn(async () => selected),
  };
  const cancellation = new AbortController(),
    context = manager.issue(
      h,
      principal,
      { method, variant: "normalized", range: range ?? undefined },
      cancellation.signal,
    );
  let beforeSend: (command: unknown) => Promise<void> = async () => {};
  let bodyOverride: unknown;
  const send = jest.fn(async (command: any) => {
    expect(locked).toBe(false);
    await beforeSend(command);
    const o = selected.object;
    return {
      ETag: o.version,
      ContentLength: 3,
      Metadata: {
        "attachment-id": o.locator.attachmentId,
        "attempt-id": o.locator.attemptId,
        "object-id": o.locator.objectId,
        kind: o.locator.kind,
        sha256: o.sha256,
      },
      ...(command instanceof GetObjectCommand
        ? { Body: bodyOverride ?? Readable.from([bytes]) }
        : {}),
    };
  });
  const storage = new R2AttachmentStorage(
    {
      classification: "approved-test",
      endpoint:
        "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
      bucket: "congdongngonngu",
      accessKeyId: "synthetic",
      secretAccessKey: "synthetic",
    },
    { send, destroy() {} },
  );
  const run = () =>
    manager.run(context, domain, async (access) => {
      if (method === "HEAD") {
        const actual = await storage.headTransfer(
          selected.object.locator,
          access.ticket("HEAD"),
          access.signal,
        );
        expect(actual).toEqual(selected.object);
        return { status: 200, headers: { "Content-Length": "3" } };
      }
      const opened = await storage.openReadTransfer(
        access.selected.object,
        undefined,
        {
          get head() {
            return access.ticket("HEAD");
          },
          get get() {
            return access.ticket("GET");
          },
        },
        access.signal,
      );
      return {
        status: 200,
        headers: { "Content-Length": "3" },
        body: opened.body,
      };
    });
  return {
    manager,
    context,
    run,
    domain,
    selected,
    send,
    storage,
    cancellation,
    sql,
    pool,
    h,
    d,
    p,
    active,
    setRevoked() {
      revoked = true;
    },
    setTime(value: number) {
      dbNow = value;
    },
    setBeforeSend(value: typeof beforeSend) {
      beforeSend = value;
    },
    setBody(value: unknown) {
      bodyOverride = value;
    },
  };
}
it.each(["GET", "HEAD"] as const)(
  "fences original %s through provider integrity and a one-use header permit outside SQL locks",
  async (method) => {
    const f = fixture(method);
    try {
      const response = await f.run(),
        send = jest.fn(async () => {
          if (response.body)
            for await (const _ of response.body) {
            }
        });
      expect(f.manager.pendingTransfers).toBe(1);
      await expect(
        handoffControlledRead({ ...response }, f.context, send),
      ).rejects.toThrow();
      await expect(
        handoffControlledRead(response, {} as any, send),
      ).rejects.toThrow();
      await handoffControlledRead(response, f.context, send);
      await new Promise((r) => setImmediate(r));
      await expect(
        handoffControlledRead(response, f.context, send),
      ).rejects.toThrow();
      expect(send).toHaveBeenCalledTimes(1);
      expect(f.send).toHaveBeenCalledTimes(method === "GET" ? 2 : 1);
      expect(f.manager.pendingTransfers).toBe(0);
      expect(f.domain.rate).toHaveBeenCalledTimes(1);
      expect(
        f.sql.some(
          (s) =>
            s.includes("c.state='CONSUMED'") &&
            s.includes("q.state='BOUND'") &&
            s.includes("k.egress_bytes=$21"),
        ),
      ).toBe(true);
    } finally {
      f.storage.close();
    }
  },
);
it.each([
  ["HEAD", null],
  ["GET", "bytes=0-0"],
] as const)(
  "denies full object cap+1 before %s provider access despite range %s",
  async (method, range) => {
    const f = fixture(method, range);
    try {
      f.selected.object.sizeBytes = 4194305;
      await expect(f.run()).rejects.toThrow();
      expect(f.send).not.toHaveBeenCalled();
      expect(f.manager.pendingTransfers).toBe(0);
    } finally {
      f.storage.close();
    }
  },
);
it.each(["locator", "hash", "size", "version"])(
  "rejects selected artifact change %s between original HEAD and GET",
  async (field) => {
    const f = fixture();
    f.setBeforeSend(async (command) => {
      if (command instanceof HeadObjectCommand) {
        if (field === "locator")
          f.selected.object.locator.objectId =
            "ffffffff-1111-4111-8111-111111111111";
        else if (field === "hash") f.selected.object.sha256 = "f".repeat(64);
        else if (field === "size") f.selected.object.sizeBytes = 4;
        else f.selected.object.version = '"v2"';
      }
    });
    try {
      await expect(f.run()).rejects.toThrow();
      expect(
        f.send.mock.calls.filter(([c]) => c instanceof GetObjectCommand),
      ).toHaveLength(0);
    } finally {
      f.storage.close();
    }
  },
);
it.each(["before-head", "before-get", "before-headers", "lock-expiry"])(
  "denies revoked/expired original authority at %s without later forwarding",
  async (boundary) => {
    const f = fixture();
    if (boundary === "before-head")
      f.domain.select.mockImplementation(async () => {
        f.setRevoked();
        return f.selected;
      });
    if (boundary === "lock-expiry") f.setTime(Date.parse(f.active.expiresAt));
    if (boundary === "before-get")
      f.setBeforeSend(async (c) => {
        if (c instanceof HeadObjectCommand) f.setRevoked();
      });
    try {
      if (boundary === "before-headers") {
        const response = await f.run();
        f.setRevoked();
        const output = jest.fn(async () => {});
        await expect(
          handoffControlledRead(response, f.context, output),
        ).rejects.toThrow();
        expect(output).not.toHaveBeenCalled();
      } else await expect(f.run()).rejects.toThrow();
      await new Promise((r) => setImmediate(r));
      expect(f.manager.pendingTransfers).toBe(0);
    } finally {
      f.storage.close();
    }
  },
);
it("keeps actual late SDK work after cancellation and denies duplicate/method-mismatched phase tickets", async () => {
  const f = fixture("HEAD");
  let reached!: () => void, release!: () => void;
  const entered = new Promise<void>((r) => (reached = r)),
    pending = new Promise<void>((r) => (release = r));
  f.setBeforeSend(async () => {
    reached();
    await pending;
  });
  const original = f.run();
  await entered;
  f.cancellation.abort();
  await expect(original).rejects.toThrow();
  expect(f.manager.pendingTransfers).toBe(1);
  release();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
  f.storage.close();
  const g = fixture("HEAD");
  try {
    await expect(
      g.manager.run(g.context, g.domain, async (access) => {
        expect(() => access.ticket("GET")).toThrow();
        expect(()=>access.ticket("UNREVIEWED" as any)).toThrow();
        const ticket = access.ticket("HEAD");
        expect(() => access.ticket("HEAD")).toThrow();
        await g.storage.headTransfer(
          g.selected.object.locator,
          ticket,
          access.signal,
        );
        expect(() => access.ticket("GET")).toThrow();
        return { status: 200, headers: {} };
      }),
    ).resolves.toBeDefined();
    g.cancellation.abort();
  } finally {
    g.storage.close();
  }
});
it.each([false, true])(
  "retains unsupported original provider body debt when late=%s",
  async (late) => {
    const f = fixture();
    f.setBody({
      getReader() {
        throw Error("unsupported original body");
      },
    });
    let entered!: () => void, release!: () => void;
    const reached = new Promise<void>((r) => (entered = r)),
      pending = new Promise<void>((r) => (release = r));
    if (late)
      f.setBeforeSend(async (command) => {
        if (command instanceof GetObjectCommand) {
          entered();
          await pending;
        }
      });
    try {
      const original = f.run();
      if (late) {
        await reached;
        f.cancellation.abort();
        await expect(original).rejects.toThrow();
        release();
        await new Promise((r) => setImmediate(r));
      } else await expect(original).rejects.toThrow();
      expect(f.manager.pendingTransfers).toBe(1);
    } finally {
      release?.();
      f.storage.close();
    }
  },
);
it.each(["method", "range", "constraint", "attachment"])(
  "rejects a mismatched actual service %s before SQL or provider work",
  async (field) => {
    const f = fixture();
    if (field === "method") f.domain.request.method = "HEAD";
    else if (field === "range") f.domain.request.range = "bytes=0-0";
    else if (field === "attachment")
      f.domain.request.attachmentId = "ffffffff-1111-4111-8111-111111111111";
    else
      (f.domain.request as any).constraint = "AUTHENTICATED_PUBLIC_COMMUNITY";
    try {
      await expect(f.run()).rejects.toThrow();
      expect(f.pool.connect).not.toHaveBeenCalled();
      expect(f.send).not.toHaveBeenCalled();
    } finally {
      f.storage.close();
    }
  },
);
it("consumes the header permit before awaiting fresh SQL and retains the original pending pipeline after abort", async () => {
  const f = fixture("HEAD"),
    response = await f.run();
  let release!: () => void, enter!: () => void;
  const pending = new Promise<void>((r) => (release = r)),
    entered = new Promise<void>((r) => (enter = r));
  const send = jest.fn(async () => {
    enter();
    await pending;
  });
  const original = handoffControlledRead(response, f.context, send);
  await expect(
    handoffControlledRead(response, f.context, send),
  ).rejects.toThrow();
  await entered;
  f.cancellation.abort();
  expect(f.manager.pendingTransfers).toBe(1);
  release();
  await expect(original).rejects.toThrow();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
  expect(send).toHaveBeenCalledTimes(1);
  f.storage.close();
});
it("rejects foreground cancellation while an original refresh continuation remains pending, retaining the original task", async () => {
  const f = fixture("HEAD");
  let release!: () => void, enter!: () => void;
  const pending = new Promise<void>((r) => (release = r)),
    entered = new Promise<void>((r) => (enter = r));
  f.domain.refresh.mockImplementation(async () => {
    enter();
    await pending;
    return f.d.inventory.actors[0].id;
  });
  const original = f.run();
  await entered;
  f.cancellation.abort();
  await expect(original).rejects.toThrow();
  expect(f.manager.pendingTransfers).toBe(1);
  expect(f.send).not.toHaveBeenCalled();
  release();
  await new Promise((r) => setImmediate(r));
  expect(f.manager.pendingTransfers).toBe(0);
  f.storage.close();
});
it("preserves original session failure and rechecks server expiry after original domain lock work", async () => {
  const f = fixture("HEAD"),
    failure = new SessionFailure("AUTH_SESSION_EXPIRED");
  f.domain.refresh.mockRejectedValue(failure);
  await expect(f.run()).rejects.toBe(failure);
  expect(f.send).not.toHaveBeenCalled();
  f.storage.close();
  const g = fixture("HEAD");
  g.domain.select.mockImplementation(async () => {
    g.setTime(Date.parse(g.active.expiresAt));
    return g.selected;
  });
  await expect(g.run()).rejects.toThrow();
  expect(g.send).not.toHaveBeenCalled();
  g.storage.close();
});
