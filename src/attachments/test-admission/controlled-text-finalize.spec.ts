import { SessionFailure } from "../../auth/session/session.service";
import {
  createPutSupervisionAuthority,
  createPlannedPutSupervisionIdentity,
} from "../storage/put-supervision-proof";
import { ControlledTextFinalizations } from "./controlled-text-finalize";
import type { Pool } from "pg";
import type { ControlledSourceUploads } from "./controlled-source-upload";
import type { MatchedBoundOperation, ControlledActiveRun } from "./run-ledger";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
function fixture() {
  const h = {
    runId: id(1),
    operationKey: "final",
    attemptKey: "coarse",
    policyKey: "finalize",
    policyAttemptKey: "one",
    attachmentId: id(5),
    candidateKey: "candidate",
    candidate: {
      key: "candidate",
      method: "POST",
      path: "/api/v1/attachments/" + id(5) + "/finalize",
      authClass: "AUTH",
      ingressBytes: 0,
      egressBytes: 0,
    },
    slots: [
      "PROCESSING_OWNER",
      "DERIVATIVE_ATTEMPT",
      "NORMALIZED_OBJECT",
      "PUT_CLAIM",
      "PUT_SUPERVISION",
    ].map((role, i) => ({
      key: "s" + i,
      role,
      id: id(10 + i),
      operationKey: "final",
      attachmentId: id(5),
    })),
  } as MatchedBoundOperation;
  const active = {
      runId: id(1),
      activationId: id(2),
      bootId: id(3),
    } as ControlledActiveRun,
    connect = jest.fn(async () => ({
      query: jest.fn(async (sql: string) => ({
        rowCount: 1,
        rows: sql.includes("clock_timestamp")
          ? [
              {
                not_before: new Date(Date.now() - 1000),
                expires_at: new Date(Date.now() + 60000),
                observed_at: new Date(),
              },
            ]
          : sql.includes("internal_cleanup_entries")
            ? [
                {
                  kind: "SOURCE",
                  retirement_operation_key: "final",
                  attachment_id: id(5),
                  object_id: id(21),
                },
                {
                  kind: "NORMALIZED",
                  creator_operation_key: "final",
                  attachment_id: id(5),
                  object_id: id(12),
                  attempt_id: id(11),
                  claim_id: id(13),
                  supervision_id: id(14),
                },
              ]
            : [{}],
      })),
      release: jest.fn(),
    })),
    source = {
      reserveFinalization: jest.fn(() => Object.freeze({})),
      finalizationSource: jest.fn(() => ({
        locator: {
          attachmentId: id(5),
          attemptId: id(20),
          objectId: id(21),
          kind: "source",
        },
        sizeBytes: 3,
        sha256: "a".repeat(64),
        version: '"etag"',
      })),
      markFinalization: jest.fn(),
    },
    original = jest.fn((input: unknown) => {
      if (input !== h) throw Error("foreign");
      return { handle: h, active };
    }),
    manager = new ControlledTextFinalizations(
      { connect } as unknown as Pool,
      source as unknown as ControlledSourceUploads,
      original,
    ),
    facts = {
      actorId: id(6),
      sessionId: id(7),
      initiationFingerprint: "b".repeat(64),
    };
  return { h, active, connect, source, manager, facts };
}
it("issues only original controlled TEXT context once and consumes it before first await, with original dispatch-blocked scope", async () => {
  const f = fixture(),
    signal = new AbortController().signal,
    ctx = f.manager.issue(f.h, f.facts, signal);
  expect(() => f.manager.issue(f.h, f.facts, signal)).toThrow();
  let captured: any;
  await expect(
    f.manager.run(
      { ...ctx },
      { actorId: id(6), attachmentId: id(5) },
      async () => {},
      async () => 1,
    ),
  ).rejects.toThrow();
  expect(f.connect).not.toHaveBeenCalled();
  await expect(
    f.manager.run(
      ctx,
      { actorId: id(6), attachmentId: id(5) },
      async () => {},
      async (a) => {
        captured = a;
        expect(a.ids.processingOwner).toBe(id(10));
        expect(a.source.locator.objectId).toBe(id(21));
        await expect(
          a.scope.observeModeration(async () => "ALLOW"),
        ).rejects.toThrow();
        return 1;
      },
    ),
  ).resolves.toBe(1);
  expect(captured).toBeDefined();
  await expect(
    f.manager.run(
      ctx,
      { actorId: id(6), attachmentId: id(5) },
      async () => {},
      async () => 1,
    ),
  ).rejects.toThrow();
});
it("rejects getter correlation inputs without invoking them or reserving source custody", () => {
  const f = fixture(),
    facts = { ...f.facts };
  Object.defineProperty(facts, "actorId", {
    enumerable: true,
    get() {
      throw Error("getter");
    },
  });
  expect(() =>
    f.manager.issue(f.h, facts, new AbortController().signal),
  ).toThrow("Attachments unavailable");
  expect(f.source.reserveFinalization).not.toHaveBeenCalled();
});

it("aborts the original scope at the shorter DB window without waiting for the 120-second component cap", async () => {
  const f = fixture();
  const query = jest.fn(async (sql: string) => ({
    rows: sql.includes("clock_timestamp")
      ? [
          {
            not_before: new Date(Date.now() - 1000),
            expires_at: new Date(Date.now() + 40),
            observed_at: new Date(),
          },
        ]
      : sql.includes("internal_cleanup_entries")
        ? [
            {
              kind: "SOURCE",
              retirement_operation_key: "final",
              attachment_id: id(5),
              object_id: id(21),
            },
            {
              kind: "NORMALIZED",
              creator_operation_key: "final",
              attachment_id: id(5),
              object_id: id(12),
              attempt_id: id(11),
              claim_id: id(13),
              supervision_id: id(14),
            },
          ]
        : [{}],
    rowCount: 1,
  }));
  f.connect.mockResolvedValue({ query, release: jest.fn() } as never);
  const ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  let budget: number | undefined,
    before: boolean | undefined,
    after: boolean | undefined,
    denied = false;
  await expect(
    f.manager.run(
      ctx,
      { actorId: id(6), attachmentId: id(5) },
      async () => {},
      async (a) => {
        await a.stage(async () => {});
        budget = a.scope.deadline - performance.now();
        before = a.scope.signal.aborted;
        await new Promise((r) => setTimeout(r, 65));
        after = a.scope.signal.aborted;
        try {
          await a.stage(async () => {});
        } catch {
          denied = true;
        }
        return 1;
      },
    ),
  ).rejects.toThrow("Attachments unavailable");
  expect(budget).toBeLessThan(50);
  expect(before).toBe(false);
  expect(after).toBe(true);
  expect(denied).toBe(true);
});
it("does not promote a retirement-only unused observation scope to READY", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  await f.manager.run(
    ctx,
    { actorId: id(6), attachmentId: id(5) },
    async () => {},
    async (a) => {
      const quiet = await a.scope.seal(async () => {});
      const callback = jest.fn();
      await expect(a.publish(quiet, callback)).rejects.toThrow();
      expect(callback).not.toHaveBeenCalled();
    },
  );
  expect(f.connect).toHaveBeenCalledTimes(1);
});

it("revokes an unused native context on response-owned abort and restores only unadmitted custody", async () => {
  const f = fixture(),
    abort = new AbortController(),
    ctx = f.manager.issue(f.h, f.facts, abort.signal);
  abort.abort();
  expect(f.source.markFinalization).toHaveBeenCalledWith(
    expect.anything(),
    "ROLLBACK",
  );
  await expect(
    f.manager.run(
      ctx,
      { actorId: id(6), attachmentId: id(5) },
      async () => {},
      async () => 1,
    ),
  ).rejects.toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});

it("takes existing account/scope/domain locks in the claim callback before verifying original source rows", async () => {
  const f = fixture(),
    order: string[] = [];
  const query = jest.fn(async (sql: string) => ({
    rowCount: 1,
    rows: sql.includes("clock_timestamp")
      ? [
          {
            not_before: new Date(Date.now() - 1000),
            expires_at: new Date(Date.now() + 60000),
            observed_at: new Date(),
          },
        ]
      : sql.includes("internal_cleanup_entries")
        ? [
            {
              kind: "SOURCE",
              retirement_operation_key: "final",
              attachment_id: id(5),
              object_id: id(21),
            },
            {
              kind: "NORMALIZED",
              creator_operation_key: "final",
              attachment_id: id(5),
              object_id: id(12),
              attempt_id: id(11),
              claim_id: id(13),
              supervision_id: id(14),
            },
          ]
        : sql.includes("FROM attachments")
          ? [
              {
                state: "PENDING",
                format: "TEXT",
                init_fingerprint: f.facts.initiationFingerprint,
                lease_owner: id(10),
              },
            ]
          : [{}],
  }));
  f.connect.mockResolvedValue({ query, release: jest.fn() });
  Object.assign(f.source, {
    verifyFinalizationSource: jest.fn(async () => {
      order.push("source");
    }),
  });
  const ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  await f.manager.run(
    ctx,
    { actorId: id(6), attachmentId: id(5) },
    async () => {},
    async (a) =>
      a.claim(async () => {
        order.push("domain");
        return 1;
      }),
  );
  expect(order).toEqual(["domain", "source"]);
});

it.each(["actor", "getter", "callback"])(
  "disarms consumed but never-admitted source custody after invalid %s run inputs",
  async (mode) => {
    const f = fixture(),
      ctx = f.manager.issue(f.h, f.facts, new AbortController().signal),
      identity = { actorId: id(6), attachmentId: id(5) };
    let getter = false;
    if (mode === "actor") identity.actorId = id(99);
    if (mode === "getter")
      Object.defineProperty(identity, "attachmentId", {
        enumerable: true,
        get() {
          getter = true;
          throw Error("getter");
        },
      });
    await expect(
      f.manager.run(
        ctx,
        identity,
        mode === "callback" ? (undefined as never) : async () => {},
        async () => 1,
      ),
    ).rejects.toThrow("Attachments unavailable");
    expect(getter).toBe(false);
    expect(f.source.markFinalization).toHaveBeenCalledWith(
      expect.anything(),
      "ROLLBACK",
    );
    expect(f.connect).not.toHaveBeenCalled();
    await expect(
      f.manager.run(
        ctx,
        { actorId: id(6), attachmentId: id(5) },
        async () => {},
        async () => 1,
      ),
    ).rejects.toThrow();
  },
);
it("disarms reservation when an oversized source is rejected before context issuance", () => {
  const f = fixture();
  f.source.finalizationSource.mockReturnValueOnce({
    locator: {
      attachmentId: id(5),
      attemptId: id(20),
      objectId: id(21),
      kind: "source",
    },
    sizeBytes: 65537,
    sha256: "a".repeat(64),
    version: '"etag"',
  });
  expect(() =>
    f.manager.issue(f.h, f.facts, new AbortController().signal),
  ).toThrow();
  expect(f.source.markFinalization).toHaveBeenCalledWith(
    expect.anything(),
    "ROLLBACK",
  );
  expect(f.connect).not.toHaveBeenCalled();
});

it("reauthorizes original native identity before normalized PUT admission after artifact preparation", async () => {
  const f = fixture(),
    nativeFailure = new SessionFailure("AUTH_UNAUTHORIZED");
  let revoked = false,
    observed: unknown;
  const query = jest.fn(async (sql: string) => ({
    rowCount: 1,
    rows: sql.includes("clock_timestamp")
      ? [
          {
            not_before: new Date(Date.now() - 1000),
            expires_at: new Date(Date.now() + 60000),
            observed_at: new Date(),
          },
        ]
      : sql.includes("internal_cleanup_entries")
        ? [
            {
              kind: "SOURCE",
              retirement_operation_key: "final",
              attachment_id: id(5),
              object_id: id(21),
            },
            {
              kind: "NORMALIZED",
              creator_operation_key: "final",
              attachment_id: id(5),
              object_id: id(12),
              attempt_id: id(11),
              claim_id: id(13),
              supervision_id: id(14),
            },
          ]
        : sql.includes("FROM attachments")
          ? [
              {
                state: "PENDING",
                format: "TEXT",
                init_fingerprint: f.facts.initiationFingerprint,
                lease_owner: id(10),
              },
            ]
          : [{}],
  }));
  f.connect.mockResolvedValue({ query, release: jest.fn() } as never);
  Object.assign(f.source, {
    verifyFinalizationSource: jest.fn(async () => {}),
  });
  const ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  await f.manager.run(
    ctx,
    { actorId: id(6), attachmentId: id(5) },
    async () => {
      if (revoked) throw nativeFailure;
    },
    async (a) => {
      await a.claim(async () => 1);
      const locator = {
          attachmentId: id(5),
          attemptId: id(11),
          objectId: id(12),
          kind: "normalized" as const,
        },
        authority = createPutSupervisionAuthority(
          locator,
          () => {},
          createPlannedPutSupervisionIdentity(id(14)),
        );
      a.registerClaim(
        {
          attachmentId: id(5),
          objectId: id(12),
          claimId: id(13),
          leaseOwner: id(10),
          attachmentVersion: 1,
          objectVersion: 2,
          supervisionId: id(14),
          manifest: { locator, sizeBytes: 3, sha256: "a".repeat(64) },
        },
        authority.handle,
      );
      revoked = true;
      try {
        await a.admitPut();
      } catch (e) {
        observed = e;
      }
      authority.handle.release();
    },
  );
  expect(observed).toBe(nativeFailure);
});

it('keeps original manager context ownership after consumption and rejects copies or foreign managers',async()=>{const f=fixture(),other=fixture(),ctx=f.manager.issue(f.h,f.facts,new AbortController().signal);expect((f.manager as any).owns(ctx)).toBe(true);expect((f.manager as any).owns({...ctx})).toBe(false);expect((other.manager as any).owns(ctx)).toBe(false);await expect(f.manager.run(ctx,{actorId:id(99),attachmentId:f.h.attachmentId},async()=>{},async()=>1)).rejects.toThrow();expect((f.manager as any).owns(ctx)).toBe(true);await expect(f.manager.run(ctx,{actorId:f.facts.actorId,attachmentId:f.h.attachmentId},async()=>{},async()=>1)).rejects.toThrow();});
it("diagnostic producer inspection correlates original unused TEXT context to original active without exposing private facts", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h, f.facts, new AbortController().signal),
    inspect = (f.manager as any).inspectDiagnosticContext.bind(f.manager);
  expect(inspect(ctx, f.active)).toEqual({
    attachmentId: f.h.attachmentId,
    policyKey: f.h.policyKey,
    policyAttemptKey: f.h.policyAttemptKey,
    mode: "PRODUCER",
    actorId: f.facts.actorId,
    sessionId: f.facts.sessionId,
    initiationFingerprint: f.facts.initiationFingerprint,

    format: "TEXT",
  });
  expect(() => inspect(ctx, { ...f.active })).toThrow();
  await expect(
    f.manager.run(
      ctx,
      { actorId: id(999), attachmentId: f.h.attachmentId },
      async () => {},
      async () => 0,
    ),
  ).rejects.toThrow();
  expect(f.manager.owns(ctx)).toBe(true);
  expect(() => inspect(ctx, f.active)).toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});
it("restrictive diagnostic boot signal reaches original processing scope before any forward callback", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h, f.facts, new AbortController().signal),
    boot = new AbortController(),
    work = jest.fn(async () => 1);
  boot.abort();
  await expect(
    (f.manager.run as any)(
      ctx,
      { actorId: f.facts.actorId, attachmentId: f.h.attachmentId },
      async () => {},
      work,
      boot.signal,
    ),
  ).rejects.toThrow();
  expect(work).not.toHaveBeenCalled();
  expect(f.connect).not.toHaveBeenCalled();
});
