import {
  RunLedger,
  type MatchedBoundOperation,
  type ControlledActiveRun,
} from "./run-ledger";
import { ControlledSourceUploads } from "./controlled-source-upload";
import type { Pool } from "pg";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { AttachmentUploadService } from "../service/attachment-upload-service";
import { createDiagnosticUploadObservation } from "./diagnostic-upload-observation";
const id = (n: number) =>
  n.toString(16).padStart(8, "0") + "-1111-4111-8111-111111111111";
const roles = [
  "UPLOAD_OWNER",
  "SOURCE_OBJECT",
  "SOURCE_ATTEMPT",
  "PUT_CLAIM",
  "PUT_SUPERVISION",
] as const;
function fixture() {
  const handle = Object.freeze({
    runId: id(1),
    attemptKey: "request",
    operationKey: "upload",
    attachmentId: id(5),
    policyKey: "upload-policy",
    policyAttemptKey: "one",
    candidateKey: "coarse",
    candidate: Object.freeze({
      key: "coarse",
      method: "PUT",
      path: "/api/v1/attachments/" + id(5) + "/content",
      authClass: "AUTH",
      ingressBytes: 100,
      egressBytes: 0,
    }),
    slots: Object.freeze(
      roles.map((role, i) =>
        Object.freeze({
          key: "s" + i,
          operationKey: "upload",
          attachmentId: id(5),
          role,
          id: id(10 + i),
        }),
      ),
    ),
  }) as MatchedBoundOperation;
  const query = jest.fn(async (sql: string) => ({
      rowCount: 1,
      rows: sql.includes("clock_timestamp")
        ? [
            {
              not_before: new Date(0),
              expires_at: new Date(Date.now() + 600000),
              observed_at: new Date(),
            },
          ]
        : [
            {
              run_id: id(1),
              entry_key: "cleanup",
              creator_operation_key: "upload",
              attachment_id: id(5),
              object_id: id(11),
              attempt_id: id(12),
              claim_id: id(13),
              supervision_id: id(14),
              sha256: "b".repeat(64),
              byte_count: "100",
              job_slot_key: "cleanup-job",
              job_id: id(20),
            },
          ],
    })),
    pool = { connect: jest.fn(async () => ({ query, release: jest.fn() })) },
    original = jest.fn((h: unknown) => {
      if (h !== handle) throw Error("not original");
      return {
        handle,
        active: {
          runId: id(1),
          activationId: id(2),
          bootId: id(3),
        } as ControlledActiveRun,
      };
    }),
    manager = new ControlledSourceUploads(pool as unknown as Pool, original),
    facts = {
      actorId: id(6),
      sessionId: id(7),
      contentType: "image/jpeg",
      contentLength: 100,
      inputSha256: "b".repeat(64),
      initiationFingerprint: "a".repeat(64),
    };
  return { handle, query, pool, original, manager, facts };
}
it("consumes original source context once and provides actual prelisted five roles with fresh gated transaction before callback", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.handle, f.facts, new AbortController().signal);
  await expect(
    f.manager.run(
      ctx,
      {
        actorId: f.facts.actorId,
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async (a) => {
        expect(a.ids).toEqual({
          uploadOwner: id(10),
          objectId: id(11),
          attemptId: id(12),
          claimId: id(13),
          supervisionId: id(14),
        });
        expect(a.sha256).toBe("b".repeat(64));
        return a.stage(async (_c, fresh) => {
          await fresh();
          return "owned";
        });
      },
    ),
  ).resolves.toBe("owned");
  expect(f.query.mock.calls.some(([sql]) => sql.includes("FOR UPDATE"))).toBe(
    true,
  );
  await expect(
    f.manager.run(
      ctx,
      {
        actorId: f.facts.actorId,
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async () => 1,
    ),
  ).rejects.toThrow();
});

it("never returns a successful controlled result when cancellation occurs before callback completion", async () => {
  const f = fixture(),
    abort = new AbortController(),
    ctx = f.manager.issue(f.handle, f.facts, abort.signal);
  await expect(
    f.manager.run(
      ctx,
      {
        actorId: f.facts.actorId,
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async () => {
        abort.abort();
        return "late";
      },
    ),
  ).rejects.toThrow();
});
it("reports the last honest pre-spool phase while original SQL is delayed past the unchanged source deadline", async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
  const f = fixture(), abort = new AbortController();
  const ctx = f.manager.issue(f.handle, f.facts, abort.signal);
  const active = f.original.mock.results[0].value.active;
  const frames: any[] = [], snapshot = () => ({ state: "OPEN", sdk: { total: 0, put: 0, head: 0, get: 0, delete: 0, other: 0, overflow: false, unknown: false }, operations: { state: "OPEN", pendingTasks: 0, pendingBodies: 0 }, transport: { state: "OPEN", pendingOriginalTasks: 0, requestsCreated: 0, socketsCreated: 0, liveRequests: 0 } });
  const observer = createDiagnosticUploadObservation({ progress: true,
    identity: { runId: id(1), sourceSha: "a".repeat(40), manifestSha256: "b".repeat(64), deploymentId: "dep-model" },
    identify: c => f.manager.inspectDiagnosticContext(c, active), snapshot,
    inspectClosure: () => { throw Error("not a provider closure proof"); }, emit: frame => frames.push(frame) });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(r => { release = r; }), admission = new Promise<void>(r => { entered = r; });
  const originalQuery = f.query.getMockImplementation()!;
  f.query.mockImplementationOnce(async sql => { entered(); await gate; return originalQuery(sql); });
  const put = jest.fn(() => { throw Error("unexpected provider dispatch"); });
  const service = new AttachmentUploadService(f.pool as unknown as Pool, { putTemporary: put } as any,
    { enabled: true, image: true, text: false, video: false });
  const body = Readable.from([Buffer.alloc(100)]), closed = finished(body, { cleanup: true }).catch(() => undefined);
  const operation = observer.run(ctx, id(5), () => f.manager.run(ctx,
    { actorId: f.facts.actorId, attachmentId: id(5), contentType: f.facts.contentType, contentLength: 100 },
    access => (service as any).execute({ actorId: f.facts.actorId, attachmentId: id(5), contentType: f.facts.contentType,
      contentLength: 100, body, signal: access.signal, reauthorize: async () => {} }, access, undefined,
      (stage: any) => observer.progress(ctx, stage))));
  void operation.catch(() => undefined);
  const stages = () => frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROGRESS").map(x => x.stage);
  try {
    await admission;
    expect(stages()).toEqual(["INVOCATION_BEGIN", "EXECUTE_BEGIN"]);
    expect(body.readableFlowing).toBeNull();
    await jest.advanceTimersByTimeAsync(30000);
    expect(stages()).toEqual(["INVOCATION_BEGIN", "EXECUTE_BEGIN", "COMBINED_ABORT"]);
    expect(put).not.toHaveBeenCalled();
    release(); await expect(operation).rejects.toThrow(); await closed;
    expect(stages()).toEqual(["INVOCATION_BEGIN", "EXECUTE_BEGIN", "COMBINED_ABORT", "SETTLED"]);
    expect(body.destroyed).toBe(true);
    expect(f.query.mock.calls.some(([sql]) => sql === "ROLLBACK")).toBe(true);
    expect(put).not.toHaveBeenCalled();
  } finally { release(); body.destroy(); await operation.catch(() => undefined); jest.useRealTimers(); }
});
it("rejects copied context and duplicate issuance without SQL and closes forward helpers after return", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.handle, f.facts, new AbortController().signal);
  expect(() =>
    f.manager.issue(f.handle, f.facts, new AbortController().signal),
  ).toThrow();
  await expect(
    f.manager.run(
      { ...ctx },
      {
        actorId: f.facts.actorId,
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async () => 1,
    ),
  ).rejects.toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
  let saved:
    import("./controlled-source-upload").SourceUploadAccess | undefined;
  await f.manager.run(
    ctx,
    {
      actorId: f.facts.actorId,
      attachmentId: id(5),
      contentType: "image/jpeg",
      contentLength: 100,
    },
    async (access) => {
      saved = access;
      return 1;
    },
  );
  await expect(saved!.stage(async () => 1)).rejects.toThrow();
  expect(() => saved!.assertForward()).toThrow();
});

import { createPutSupervisionAuthority } from "../storage/put-supervision-proof";
import type { AttachmentPutClaim } from "../attachment-object-ledger";
function custodyFixture() {
  const f = fixture();
  let state = "UPLOADING",
    objectVersion = 8;
  const attachmentPatch: Record<string, unknown> = {},
    sourcePatch: Record<string, unknown> = {};
  let afterCommit: (() => void) | undefined;
  const receipt = {
    locator: {
      attachmentId: id(5),
      objectId: id(11),
      attemptId: id(12),
      kind: "source" as const,
    },
    sizeBytes: 100,
    sha256: "b".repeat(64),
    version: '"etag"',
  };
  const a = createPutSupervisionAuthority(
    receipt.locator,
    () => {},
    require("../storage/put-supervision-proof").createPlannedPutSupervisionIdentity(
      id(14),
    ),
  );
  const claim: AttachmentPutClaim = {
    attachmentId: id(5),
    objectId: id(11),
    claimId: id(13),
    leaseOwner: id(10),
    attachmentVersion: 3,
    objectVersion: 7,
    supervisionId: id(14),
    manifest: {
      locator: receipt.locator,
      sizeBytes: 100,
      sha256: receipt.sha256,
    },
  };
  const old = f.query.getMockImplementation()!;
  let lose = 0;
  f.query.mockImplementation(async (sql: string) => {
    if (sql === "COMMIT" && lose > 0) {
      lose--;
      throw Error("lost ack");
    }
    if (sql === "COMMIT") afterCommit?.();
    if (sql.includes("FROM attachment_bindings"))
      return { rowCount: 0, rows: [] };
    if (
      sql.includes("SELECT * FROM attachments") ||
      sql.includes("SELECT *,expires_at")
    )
      return {
        rowCount: 1,
        rows: [
          {
            id: id(5),
            uploader_id: id(6),
            scope: "COMMUNITY",
            scope_id: id(21),
            state,
            init_fingerprint: "a".repeat(64),
            source_object_id: id(11),
            pending_slot_held: state === "PENDING",
            upload_slot_held: state === "UPLOADING",
            lease_owner: state === "UPLOADING" ? id(10) : null,
            ...attachmentPatch,
          },
        ] as any,
      };
    if (sql.includes("SELECT * FROM attachment_objects"))
      return {
        rowCount: 1,
        rows: [
          {
            id: id(11),
            attachment_id: id(5),
            attempt_id: id(12),
            variant: "source",
            put_claim: id(13),
            put_supervision_id: id(14),
            sha256: receipt.sha256,
            byte_count: "100",
            etag: receipt.version,
            object_version: String(objectVersion),
            status: "WRITTEN",
            put_settled_at: new Date(),
            put_uncertain: false,
            put_abandoned_at: null,
            ...sourcePatch,
          },
        ] as any,
      };
    return old(sql);
  });
  return {
    ...f,
    a,
    claim,
    receipt,
    attachmentPatch,
    sourcePatch,
    onCommit: (fn: () => void) => {
      afterCommit = fn;
    },
    setState: (v: string) => {
      state = v;
    },
    setVersion: (v: number) => {
      objectVersion = v;
    },
    loseAck: () => {
      lose++;
    },
    async run(
      work: (
        a: import("./controlled-source-upload").SourceUploadAccess,
      ) => Promise<void>,
    ) {
      return f.manager.run(
        f.manager.issue(f.handle, f.facts, new AbortController().signal),
        {
          actorId: id(6),
          attachmentId: id(5),
          contentType: "image/jpeg",
          contentLength: 100,
        },
        work,
      );
    },
  };
}
it("keeps original pending custody after lost publication acknowledgement and only adopts after inspection acknowledgement", async () => {
  const f = custodyFixture();
  let saved!: import("./controlled-source-upload").SourceUploadAccess;
  await expect(
    f.run(async (a) => {
      saved = a;
      a.registerClaim(f.claim, f.a.handle);
      f.a.start();
      f.a.recordReceipt(f.receipt);
      f.a.settle();
      await a.recordSourceReceipt(async () => {});
      await a.captureQuiescence(async () => {});
      await a.publishPending(async () => {
        f.setState("PENDING");
        f.loseAck();
      });
    }),
  ).rejects.toThrow("Attachments unavailable");
  f.loseAck();
  await expect(saved.reconcilePending()).rejects.toThrow(
    "Attachments unavailable",
  );
  await expect(saved.reconcilePending()).resolves.toBe(true);
  f.a.handle.release();
  await expect(saved.reconcilePending()).resolves.toBe(true);
  expect(() => saved.assertForward()).toThrow();
});
it("validates same-client pending state instead of trusting callback return", async () => {
  const f = custodyFixture();
  await f.run(async (a) => {
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await a.captureQuiescence(async () => {});
    await expect(
      a.publishPending(async () => ({ state: "PENDING" })),
    ).rejects.toThrow();
    await expect(a.reconcilePending()).resolves.toBe(false);
  });
});
it("does not adopt changed settled version or READY and serializes original reconciliation", async () => {
  const f = custodyFixture();
  let saved!: import("./controlled-source-upload").SourceUploadAccess;
  await f.run(async (a) => {
    saved = a;
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await a.captureQuiescence(async () => {});
  });
  f.setState("PENDING");
  f.setVersion(9);
  await expect(saved.reconcilePending()).rejects.toThrow();
  f.setVersion(8);
  f.setState("READY");
  await expect(saved.reconcilePending()).rejects.toThrow();
  f.setState("PENDING");
  const first = saved.reconcilePending();
  await expect(saved.reconcilePending()).rejects.toThrow();
  await expect(first).resolves.toBe(true);
});

it("keeps no source-quiescence authority when receipt snapshot commit is uncertain", async () => {
  const f = custodyFixture();
  await f.run(async (a) => {
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    f.loseAck();
    await expect(a.recordSourceReceipt(async () => {})).rejects.toThrow(
      "Attachments unavailable",
    );
    await expect(a.captureQuiescence(async () => {})).rejects.toThrow();
    await expect(
      a.publishPending(async () => {
        f.setState("PENDING");
      }),
    ).rejects.toThrow();
    await expect(a.reconcilePending()).resolves.toBe(false);
  });
});
it("serializes capture until actual local closure and rejects repeat or failed capture", async () => {
  const f = custodyFixture();
  await f.run(async (a) => {
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await expect(
      a.captureQuiescence(async () => {
        throw Error("still open");
      }),
    ).rejects.toThrow("still open");
    let close!: () => void;
    const first = a.captureQuiescence(
      () =>
        new Promise<void>((r) => {
          close = r;
        }),
    );
    await expect(a.captureQuiescence(async () => {})).rejects.toThrow();
    await expect(a.publishPending(async () => {})).rejects.toThrow();
    close();
    await first;
    await expect(a.captureQuiescence(async () => {})).rejects.toThrow();
  });
});
it.each([
  "init_fingerprint",
  "source_object_id",
  "pending_slot_held",
  "upload_slot_held",
  "lease_owner",
])("refuses pending custody with mismatching attachment %s", async (field) => {
  const f = custodyFixture();
  let saved!: import("./controlled-source-upload").SourceUploadAccess;
  await f.run(async (a) => {
    saved = a;
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await a.captureQuiescence(async () => {});
  });
  f.setState("PENDING");
  f.attachmentPatch[field] =
    field === "pending_slot_held"
      ? false
      : field === "upload_slot_held"
        ? true
        : "foreign";
  await expect(saved.reconcilePending()).rejects.toThrow();
  delete f.attachmentPatch[field];
  await expect(saved.reconcilePending()).resolves.toBe(true);
});
it.each([
  "etag",
  "sha256",
  "byte_count",
  "put_claim",
  "put_supervision_id",
  "status",
  "put_uncertain",
  "put_settled_at",
])("retains original observer on mismatching source %s", async (field) => {
  const f = custodyFixture();
  let saved!: import("./controlled-source-upload").SourceUploadAccess;
  await f.run(async (a) => {
    saved = a;
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await a.captureQuiescence(async () => {});
  });
  f.setState("PENDING");
  f.sourcePatch[field] =
    field === "put_uncertain"
      ? true
      : field === "put_settled_at"
        ? null
        : "foreign";
  await expect(saved.reconcilePending()).rejects.toThrow();
  delete f.sourcePatch[field];
  await expect(saved.reconcilePending()).resolves.toBe(true);
});
it("records acknowledged pending custody before post-COMMIT cancellation; grants no forward use", async () => {
  const f = custodyFixture(),
    abort = new AbortController();
  let saved!: import("./controlled-source-upload").SourceUploadAccess;
  await expect(
    f.manager.run(
      f.manager.issue(f.handle, f.facts, abort.signal),
      {
        actorId: id(6),
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async (a) => {
        saved = a;
        a.registerClaim(f.claim, f.a.handle);
        f.a.start();
        f.a.recordReceipt(f.receipt);
        f.a.settle();
        await a.recordSourceReceipt(async () => {});
        await a.captureQuiescence(async () => {});
        f.onCommit(() => abort.abort());
        return a.publishPending(async () => {
          f.setState("PENDING");
        });
      },
    ),
  ).rejects.toThrow();
  const connects = f.pool.connect.mock.calls.length;
  await expect(saved.reconcilePending()).resolves.toBe(true);
  expect(f.pool.connect).toHaveBeenCalledTimes(connects);
  expect(() => saved.assertForward()).toThrow();
});

it("retains at most four original source custodies per active run while all four uncertain publications reconcile", async () => {
  let current: ReturnType<typeof custodyFixture>;
  let rewrite: <T>(v: T) => T;
  const active = {
      runId: id(1),
      activationId: id(2),
      bootId: id(3),
    } as ControlledActiveRun,
    known = new Set<MatchedBoundOperation>();
  const pool = {
    connect: async () => ({
      query: async (sql: string) => rewrite(await current.query(sql)),
      release: () => {},
    }),
  };
  const manager = new ControlledSourceUploads(pool as unknown as Pool, (h) => {
    if (!known.has(h as MatchedBoundOperation)) throw Error("foreign");
    return { handle: h as MatchedBoundOperation, active };
  });
  for (let index = 0; index < 5; index++) {
    current = custodyFixture();
    const f = current,
      substitutions = new Map<string, string>([
        [id(5), id(100 + index)],
        ...Array.from(
          { length: 5 },
          (_, n) => [id(10 + n), id(200 + index * 5 + n)] as [string, string],
        ),
        ["upload", "upload-" + index],
        ["request", "request-" + index],
      ]);
    rewrite = <T>(value: T): T => {
      const visit = (v: any): any => {
        if (typeof v === "string") {
          for (const [a, b] of substitutions) v = v.replaceAll(a, b);
          return v;
        }
        if (v instanceof Date) return new Date(v);
        if (Array.isArray(v)) return v.map(visit);
        if (v && typeof v === "object")
          return Object.fromEntries(
            Object.entries(v).map(([k, x]) => [k, visit(x)]),
          );
        return v;
      };
      return visit(value);
    };
    const h = rewrite(f.handle);
    known.add(h);
    const claim = rewrite(f.claim),
      receipt = rewrite(f.receipt);
    // Original factories are separate while the sealed run's custody registry is shared.
    const authority = createPutSupervisionAuthority(
      receipt.locator,
      () => {},
      require("../storage/put-supervision-proof").createPlannedPutSupervisionIdentity(
        claim.supervisionId,
      ),
    );
    let saved!: import("./controlled-source-upload").SourceUploadAccess;
    const operation = manager.run(
      manager.issue(h, f.facts, new AbortController().signal),
      {
        actorId: id(6),
        attachmentId: h.attachmentId,
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async (a) => {
        saved = a;
        a.registerClaim(claim, authority.handle);
        authority.start();
        authority.recordReceipt(receipt);
        authority.settle();
        await a.recordSourceReceipt(async () => {});
        await a.captureQuiescence(async () => {});
        return a.publishPending(async () => {
          f.setState("PENDING");
          f.loseAck();
        });
      },
    );
    await expect(operation).rejects.toThrow("Attachments unavailable");
    if (index < 4) {
      f.loseAck();
      await expect(saved.reconcilePending()).rejects.toThrow(
        "Attachments unavailable",
      );
      await expect(saved.reconcilePending()).resolves.toBe(true);
      authority.handle.release();
      await expect(saved.reconcilePending()).resolves.toBe(true);
    } else {
      await expect(saved.publishPending(async () => {})).rejects.toThrow();
      expect(() => saved.assertForward()).toThrow();
    }
  }
});

it("transfers only exact linked pending source once; unknown finalizer admission cannot restore upload recovery", async () => {
  const f = custodyFixture(),
    active = {
      runId: id(1),
      activationId: id(2),
      bootId: id(3),
    } as ControlledActiveRun;
  const final = Object.freeze({
    ...f.handle,
    operationKey: "finalize-instance",
    attemptKey: "finalize-request",
    policyKey: "finalize",
    candidate: {
      ...f.handle.candidate,
      method: "POST",
      path: "/api/v1/attachments/" + id(5) + "/finalize",
      ingressBytes: 0,
    },
    slots: [
      "PROCESSING_OWNER",
      "DERIVATIVE_ATTEMPT",
      "NORMALIZED_OBJECT",
      "PUT_CLAIM",
      "PUT_SUPERVISION",
    ].map((role, i) => ({
      key: "final-" + i,
      role,
      id: id(80 + i),
      operationKey: "finalize-instance",
      attachmentId: id(5),
    })),
  }) as unknown as MatchedBoundOperation;
  const replay = Object.freeze({
    ...f.handle,
    operationKey: "completed-replay",
    attemptKey: "completed-request",
    policyAttemptKey: "completed-attempt",
    slots: [
      {
        key: "replay-slot",
        role: "REPLAY_OWNER",
        id: id(951),
        attachmentId: id(5),
        operationKey: "completed-replay",
      },
    ],
  }) as MatchedBoundOperation;
  f.original.mockImplementation((h: unknown) => {
    if (h !== f.handle && h !== final && h !== replay) throw Error("foreign");
    return { handle: h as MatchedBoundOperation, active };
  });
  const old = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql: string) => {
    const result = await old(sql);
    if (sql.includes("internal_cleanup_entries"))
      for (const row of result.rows as any[])
        Object.assign(row, {
          kind: "SOURCE",
          retirement_operation_key: final.operationKey,
        });
    return result;
  });
  let access!: import("./controlled-source-upload").SourceUploadAccess;
  await f.run(async (a) => {
    access = a;
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await a.captureQuiescence(async () => {});
    await a.publishPending(async () => {
      f.setState("PENDING");
    });
  });
  expect(() => f.manager.reserveFinalization({ ...final })).toThrow();
  const custody = f.manager.reserveFinalization(final);
  expect(f.manager.finalizationSource(custody)).toEqual(f.receipt);
  expect(() => f.manager.reserveFinalization(final)).toThrow();
  await expect(access.reconcilePending()).rejects.toThrow();
  f.manager.markFinalization(custody, "ATTEMPT");
  expect(() => f.manager.markFinalization(custody, "ROLLBACK")).toThrow();
  expect(() => f.manager.reserveFinalization(final)).toThrow();
  expect(f.manager.historicalSourceForReplay(replay).source).toEqual(f.receipt);
  f.manager.markFinalization(custody, "UNFINALIZED_ONLY");
  expect(f.manager.historicalSourceForReplay(replay).source).toEqual(f.receipt);
  expect(() => f.manager.reserveFinalization(final)).toThrow();
  await expect(access.reconcilePending()).rejects.toThrow();
  expect(() => f.manager.finalizationSource({ ...custody })).toThrow();
});

function replayHistoryFixture() {
  const f = custodyFixture(),
    active = {
      runId: id(1),
      activationId: id(2),
      bootId: id(3),
    } as ControlledActiveRun,
    replay = Object.freeze({
      ...f.handle,
      operationKey: "replay-instance",
      attemptKey: "replay-request",
      policyAttemptKey: "replay-attempt",
      slots: Object.freeze([
        {
          key: "replay-owner",
          role: "REPLAY_OWNER",
          id: id(950),
          attachmentId: id(5),
          operationKey: "replay-instance",
        },
      ]),
    }) as MatchedBoundOperation;
  f.original.mockImplementation((h: unknown) => {
    if (h !== f.handle && h !== replay) throw Error("foreign");
    return { handle: h as MatchedBoundOperation, active };
  });
  return { ...f, active, replay };
}
async function completeSourceHistory(
  f: ReturnType<typeof replayHistoryFixture>,
  unknown = false,
) {
  let saved!: import("./controlled-source-upload").SourceUploadAccess;
  const task = f.run(async (a) => {
    saved = a;
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    await a.captureQuiescence(async () => {});
    await a.publishPending(async () => {
      f.setState("PENDING");
      if (unknown) f.loseAck();
    });
  });
  if (unknown) await expect(task).rejects.toThrow("Attachments unavailable");
  else await task;
  return saved;
}
it("returns detached acknowledged source history without SQL, new custody or original supervisor retention", async () => {
  const f = replayHistoryFixture();
  await completeSourceHistory(f);
  f.a.handle.release();
  const queries = f.query.mock.calls.length,
    history = f.manager.historicalSourceForReplay(f.replay);
  expect(history).toEqual({
    runId: id(1),
    policyKey: f.handle.policyKey,
    creatorOperationKey: f.handle.operationKey,
    creatorAttemptKey: f.handle.policyAttemptKey,
    attachmentId: id(5),
    actorId: id(6),
    sessionId: id(7),
    initiationFingerprint: "a".repeat(64),
    claimId: id(13),
    supervisionId: id(14),
    source: f.receipt,
  });
  expect(Object.isFrozen(history)).toBe(true);
  expect(Object.isFrozen(history.source)).toBe(true);
  expect(Object.isFrozen(history.source.locator)).toBe(true);
  f.receipt.sha256 = "e".repeat(64);
  expect(history.source.sha256).toBe("b".repeat(64));
  expect(f.query).toHaveBeenCalledTimes(queries);
});
it("withholds history on unknown publication and unknown inspection ACK until exact original reconciliation acknowledges", async () => {
  const f = replayHistoryFixture(),
    saved = await completeSourceHistory(f, true);
  expect(() => f.manager.historicalSourceForReplay(f.replay)).toThrow();
  f.loseAck();
  await expect(saved.reconcilePending()).rejects.toThrow();
  expect(() => f.manager.historicalSourceForReplay(f.replay)).toThrow();
  await expect(saved.reconcilePending()).resolves.toBe(true);
  expect(f.manager.historicalSourceForReplay(f.replay).source).toEqual(
    f.receipt,
  );
});
it("does not infer historical acknowledgement from current SQL PENDING/READY or a closed producer without publication", async () => {
  const f = replayHistoryFixture();
  await f.run(async (a) => {
    a.registerClaim(f.claim, f.a.handle);
    f.a.start();
    f.a.recordReceipt(f.receipt);
    f.a.settle();
    await a.recordSourceReceipt(async () => {});
    let close!: () => void;
    const quiet = a.captureQuiescence(
      () =>
        new Promise<void>((r) => {
          close = r;
        }),
    );
    expect(() => f.manager.historicalSourceForReplay(f.replay)).toThrow();
    await Promise.resolve();
    close();
    await quiet;
    f.setState("PENDING");
    expect(() => f.manager.historicalSourceForReplay(f.replay)).toThrow();
  });
  f.setState("READY");
  expect(() => f.manager.historicalSourceForReplay(f.replay)).toThrow();
});
it("keeps monotonic history across later READY/source-deletion facts while copies, other-active-run and restarted registries reject", async () => {
  const f = replayHistoryFixture();
  await completeSourceHistory(f);
  const expected = f.manager.historicalSourceForReplay(f.replay);
  f.setState("READY");
  Object.assign(f.sourcePatch, { status: "DELETED", object_version: "99" });
  expect(f.manager.historicalSourceForReplay(f.replay)).toEqual(expected);
  expect(() => f.manager.historicalSourceForReplay({ ...f.replay })).toThrow();
  const restarted = new ControlledSourceUploads(
    f.pool as unknown as Pool,
    f.original,
  );
  expect(() => restarted.historicalSourceForReplay(f.replay)).toThrow();
  f.original.mockReturnValue({ handle: f.replay, active: { ...f.active } });
  expect(() => f.manager.historicalSourceForReplay(f.replay)).toThrow();
});
it("rejects foreign policy/attachment/candidate and generic roles even for original handles", async () => {
  const f = replayHistoryFixture();
  await completeSourceHistory(f);
  for (const patch of [
    { policyKey: "foreign" },
    { attachmentId: id(999) },
    { candidate: { ...f.replay.candidate, method: "POST" } },
    { slots: [] },
  ]) {
    const h = Object.freeze({ ...f.replay, ...patch }) as MatchedBoundOperation;
    f.original.mockReturnValue({ handle: h, active: f.active });
    expect(() => f.manager.historicalSourceForReplay(h)).toThrow();
  }
});

async function imageCustodyFixture() {
  const f = replayHistoryFixture(),
    slotRoles = [
      "PROCESSING_OWNER",
      "DERIVATIVE_ATTEMPT",
      "NORMALIZED_OBJECT",
      "THUMBNAIL_OBJECT",
      "PUT_CLAIM",
      "PUT_SUPERVISION",
      "PUT_CLAIM",
      "PUT_SUPERVISION",
    ],
    final = Object.freeze({
      ...f.handle,
      operationKey: "image-finalize",
      attemptKey: "image-request",
      policyKey: "image-finalize",
      policyAttemptKey: "image-producer",
      candidate: {
        ...f.handle.candidate,
        method: "POST",
        path: "/api/v1/attachments/" + f.handle.attachmentId + "/finalize",
        ingressBytes: 0,
        egressBytes: 0,
      },
      slots: slotRoles.map((role, i) => ({
        key: "image-slot-" + i,
        role,
        id: id(980 + i),
        operationKey: "image-finalize",
        attachmentId: f.handle.attachmentId,
      })),
    }) as unknown as MatchedBoundOperation;
  const tuples = {
    normalized: {
      objectId: id(982),
      attemptId: id(981),
      claimId: id(984),
      supervisionId: id(985),
    },
    thumbnail: {
      objectId: id(983),
      attemptId: id(981),
      claimId: id(986),
      supervisionId: id(987),
    },
  };
  f.original.mockImplementation((h: unknown) => {
    if (h !== f.handle && h !== final && h !== f.replay) throw Error("foreign");
    return { handle: h as MatchedBoundOperation, active: f.active };
  });
  const old = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql: string) => {
    const result = await old(sql);
    if (sql.includes("internal_cleanup_entries"))
      for (const row of result.rows as any[])
        Object.assign(row, {
          kind: "SOURCE",
          retirement_operation_key: final.operationKey,
        });
    return result;
  });
  await completeSourceHistory(f);
  return { ...f, final, tuples };
}
it("reserves original eight-slot image custody only with exact closed repeated-role tuples and no new SQL", async () => {
  const f = await imageCustodyFixture(),
    before = f.query.mock.calls.length,
    custody = (f.manager.reserveFinalization as any)(f.final, f.tuples);
  expect(f.manager.finalizationSource(custody)).toEqual(f.receipt);
  expect(f.query.mock.calls.length).toBe(before);
  expect(() =>
    (f.manager.reserveFinalization as any)(f.final, f.tuples),
  ).toThrow();
});
it.each([
  "undefined",
  "null",
  "getter",
  "extra",
  "wrong-object",
  "wrong-claim",
  "wrong-supervision",
  "different-attempt",
  "five-roles",
  "foreign-slot",
  "duplicate-id",
  "egress",
  "copied",
] as const)(
  "denies malformed IMAGE custody %s without fallback or second issuance",
  async (mode) => {
    const f = await imageCustodyFixture();
    let value: any = structuredClone(f.tuples),
      read = false,
      input: any = f.final;
    if (mode === "undefined") value = undefined;
    if (mode === "null") value = null;
    if (mode === "getter")
      Object.defineProperty(value.normalized, "claimId", {
        enumerable: true,
        get() {
          read = true;
          return f.tuples.normalized.claimId;
        },
      });
    if (mode === "extra") value.normalized.extra = true;
    if (mode === "wrong-object") value.normalized.objectId = id(9999);
    if (mode === "wrong-claim")
      value.normalized.claimId = value.thumbnail.claimId;
    if (mode === "wrong-supervision")
      value.thumbnail.supervisionId = value.normalized.supervisionId;
    if (mode === "different-attempt") value.thumbnail.attemptId = id(9999);
    if (mode === "five-roles") (input.slots as any[]).splice(3, 3);
    if (mode === "foreign-slot")
      (input.slots[0] as any).attachmentId = id(9999);
    if (mode === "duplicate-id") (input.slots[0] as any).id = input.slots[1].id;
    if (mode === "egress") (input.candidate as any).egressBytes = 1;
    if (mode === "copied") input = { ...input };
    const before = f.query.mock.calls.length;
    expect(() =>
      (f.manager.reserveFinalization as any)(input, value),
    ).toThrow();
    expect(read).toBe(false);
    expect(f.query.mock.calls.length).toBe(before);
    if (mode !== "copied")
      expect(() =>
        (f.manager.reserveFinalization as any)(f.final, f.tuples),
      ).toThrow();
  },
);
it("does not infer image transfer from eight roles when tuple argument is omitted", async () => {
  const f = await imageCustodyFixture();
  expect(() => f.manager.reserveFinalization(f.final)).toThrow();
  expect(() =>
    (f.manager.reserveFinalization as any)(f.final, f.tuples),
  ).toThrow();
});
it("diagnostic source inspection reads only unused original context for the same active object", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.handle, f.facts, new AbortController().signal),
    active = f.original.mock.results[0].value.active;
  const inspect = (f.manager as any).inspectDiagnosticContext.bind(f.manager);
  const d = inspect(ctx, active);
  expect(d).toEqual({
    attachmentId: f.handle.attachmentId,
    policyKey: f.handle.policyKey,
    policyAttemptKey: f.handle.policyAttemptKey,
    mode: "CREATE_SOURCE",
    actorId: f.facts.actorId,
    sessionId: f.facts.sessionId,
    initiationFingerprint: f.facts.initiationFingerprint,
  });
  expect(Object.isFrozen(d)).toBe(true);
  expect(() => inspect({ ...ctx }, active)).toThrow();
  expect(() => inspect(ctx, { ...active })).toThrow();
  await expect(
    f.manager.run(
      ctx,
      {
        actorId: id(999),
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      async () => 0,
    ),
  ).rejects.toThrow();
  expect(() => inspect(ctx, active)).toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it("restrictive diagnostic boot signal is combined with original source lifetime before forward work", async () => {
  const f = fixture(),
    ctx = f.manager.issue(f.handle, f.facts, new AbortController().signal),
    boot = new AbortController(),
    work = jest.fn(async () => 1);
  boot.abort();
  await expect(
    (f.manager.run as any)(
      ctx,
      {
        actorId: f.facts.actorId,
        attachmentId: id(5),
        contentType: "image/jpeg",
        contentLength: 100,
      },
      work,
      boot.signal,
    ),
  ).rejects.toThrow();
  expect(work).not.toHaveBeenCalled();
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it('transferred finalization custody is outside unfinalized cleanup while original replay history survives',async()=>{const f=await imageCustodyFixture(),custody=f.manager.reserveFinalization(f.final,f.tuples),before=f.query.mock.calls.length;expect((f.manager as any).hasCapturedSources(f.active)).toBe(true);f.manager.markFinalization(custody,'ATTEMPT');f.manager.markFinalization(custody,'ACK');expect(await f.manager.retireUnfinalized(f.active)).toEqual({remaining:0});expect(f.manager.finalizationSource(custody)).toEqual(f.receipt);expect(f.manager.historicalSourceForReplay(f.replay).source).toEqual(f.receipt);expect(f.query.mock.calls.length).toBe(before);/* Scope count does not attest the independent finalization manager/SDK/native quiet. */});
it('unknown finalization claim retains unfinalized scope debt and legacy source cannot invent retirement purpose',async()=>{const f=await imageCustodyFixture(),custody=f.manager.reserveFinalization(f.final,f.tuples);f.manager.markFinalization(custody,'ATTEMPT');const before=f.query.mock.calls.length;expect(await f.manager.retireUnfinalized(f.active)).toEqual({remaining:1});expect(f.query.mock.calls.length).toBe(before);const legacy=replayHistoryFixture();await completeSourceHistory(legacy);await expect(legacy.manager.retireUnfinalized(legacy.active)).rejects.toThrow();expect(legacy.manager.historicalSourceForReplay(legacy.replay).source).toEqual(legacy.receipt);});
