import { RunLedger } from "./run-ledger";
import { createPutSupervisionAuthority } from "../storage/put-supervision-proof";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { resolveImageFinalizationProfiles } from "./image-finalization-profile";
import { ImageProcessor } from "../processing/image-processor";
import * as finalization from "./controlled-text-finalize";
import { createControlledVideoPlanRoot } from "../../../test/phase30/pinned-video-plan-fixture";
import { createColdVideoProcessor } from "../../../test/phase30/cold-video-processor-fixture";
import { resolveVideoFinalizationProfiles } from "./video-finalization-profile";
function fixture<F extends "IMAGE" | "VIDEO" = "IMAGE">(format: F = "IMAGE" as F) {
  const d = JSON.parse(
      JSON.stringify(
        validatePinnedDeclarations(
          createPinnedPlanOptions(format === "VIDEO" ? createControlledVideoPlanRoot() : createControlledImagePlanRoot()),
        )!,
      ),
    ),
    p = lowerPinnedRequestPlan(d),
    processor = format === "VIDEO" ? createColdVideoProcessor() : new ImageProcessor({
      workerFile: resolve("never-dispatched.js"),
    }),
    resolved = format === "VIDEO" ? resolveVideoFinalizationProfiles(d,p,processor as ReturnType<typeof createColdVideoProcessor>) : resolveImageFinalizationProfiles(d, p, processor as ImageProcessor),
    profile = resolved.entries[0];
  const op = p.prepared.bindings!.operations.find(
    (o) => o.key === profile.operationKey,
  )!;
  const h: any = {
    runId: resolved.anchor.runId,
    operationKey: op.key,
    attemptKey: profile.requestAttemptKeys[0],
    attachmentId: op.attachmentId,
    slots: p.prepared.slots.filter((s) => op.slotKeys.includes(s.key)),
    policyKey: profile.policyKey,
    policyAttemptKey: profile.policyAttemptKey,
    candidateKey: profile.candidate.key,
    candidate: profile.candidate,
  };
  const active: any = {
    ...resolved.anchor,
    bootId: randomUUID(),
    mode: "CONTROLLED",
  };
  const source = {
    reserveFinalization: jest.fn(() => Object.freeze({})),
    finalizationSource: jest.fn(() => ({
      locator: {
        attachmentId: profile.attachmentId,
        objectId: profile.source.objectId,
        attemptId: profile.source.attemptId,
        kind: "source",
      },
      sizeBytes: profile.source.sizeBytes,
      sha256: profile.source.sha256,
      version: "etag",
    })),
    markFinalization: jest.fn(),
  };
  const original = jest.fn((value: any) => {
    if (value !== h) throw Error("foreign");
    return { handle: h, active };
  });
  const connect = jest.fn();
  const C = format === "VIDEO" ? finalization.ControlledVideoFinalizations : finalization.ControlledImageFinalizations;
  const manager = new (C as any)({ connect }, d, p, processor, source, original);
  const facts = {
    actorId: profile.actorId,
    sessionId: profile.sessionId,
    initiationFingerprint: profile.initiationFingerprint,
  };
  return {
    d,
    p,
    processor: processor as F extends "IMAGE" ? ImageProcessor : ReturnType<typeof createColdVideoProcessor>,
    resolved,
    profile,
    h,
    active,
    source,
    original,
    connect,
    manager,
    facts,
  };
}
it("issues a disjoint single-use IMAGE context from exact configured original handle and reserves both variant tuples", () => {
  const f = fixture(),
    ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  expect(f.manager.owns(ctx)).toBe(true);
  expect(f.manager.owns({ ...ctx })).toBe(false);
  expect(f.source.reserveFinalization).toHaveBeenCalledWith(f.h, {
    normalized: {
      objectId: f.profile.normalized.objectId,
      attemptId: f.profile.attemptId,
      claimId: f.profile.normalized.claimId,
      supervisionId: f.profile.normalized.supervisionId,
    },
    thumbnail: {
      objectId: f.profile.thumbnail.objectId,
      attemptId: f.profile.attemptId,
      claimId: f.profile.thumbnail.claimId,
      supervisionId: f.profile.thumbnail.supervisionId,
    },
  });
  expect(() =>
    f.manager.issue(f.h, f.facts, new AbortController().signal),
  ).toThrow();
  expect(f.connect).not.toHaveBeenCalled();
});
it.each([
  "pin",
  "window",
  "mode",
  "operation",
  "candidate",
  "edge",
  "slot",
  "actor",
  "session",
  "fingerprint",
] as const)(
  "rejects configured IMAGE mismatch before custody or SQL: %s",
  (kind) => {
    const f = fixture();
    if (kind === "pin") f.active.sourceSha = "9".repeat(40);
    if (kind === "window")
      f.active.expiresAt = new Date(
        Date.parse(f.active.expiresAt) - 1,
      ).toISOString();
    if (kind === "mode") f.active.mode = "LEGACY";
    if (kind === "operation") f.h.operationKey = "foreign";
    if (kind === "candidate")
      f.h.candidate = { ...f.h.candidate, path: "/api/v1/attachments" };
    if (kind === "edge") f.h.attemptKey = "foreign";
    if (kind === "slot")
      f.h.slots = f.h.slots.map((s: any, i: number) =>
        i ? s : { ...s, id: randomUUID() },
      );
    if (kind === "actor") f.facts.actorId = randomUUID();
    if (kind === "session") f.facts.sessionId = randomUUID();
    if (kind === "fingerprint") f.facts.initiationFingerprint = "f".repeat(64);
    expect(() =>
      f.manager.issue(f.h, f.facts, new AbortController().signal),
    ).toThrow();
    expect(f.source.reserveFinalization).not.toHaveBeenCalled();
    expect(f.connect).not.toHaveBeenCalled();
  },
);
it.each(["object", "attempt", "hash", "size"] as const)(
  "rolls back original reserved custody if actual source differs from IMAGE pin: %s",
  (kind) => {
    const f = fixture(),
      source = f.source.finalizationSource();
    if (kind === "object") source.locator.objectId = randomUUID();
    if (kind === "attempt") source.locator.attemptId = randomUUID();
    if (kind === "hash") source.sha256 = "e".repeat(64);
    if (kind === "size") source.sizeBytes++;
    f.source.finalizationSource.mockReturnValue(source);
    expect(() =>
      f.manager.issue(f.h, f.facts, new AbortController().signal),
    ).toThrow();
    expect(f.source.markFinalization).toHaveBeenCalledWith(
      expect.anything(),
      "ROLLBACK",
    );
    expect(f.connect).not.toHaveBeenCalled();
  },
);
it("retains detached configured snapshots across caller mutation and never freezes mutable processor state", () => {
  const f = fixture();
  (f.d as any).sourceSha = "e".repeat(40);
  f.p.prepared.sourceSha = "f".repeat(40);
  expect(
    f.manager.owns(f.manager.issue(f.h, f.facts, new AbortController().signal)),
  ).toBe(true);
  expect(Object.isFrozen(f.processor)).toBe(false);
});

/** Unit ledger projections only; actual SQL, SDK and native acceptance are separate proofs. */
function projectLedger(
  f: ReturnType<typeof fixture>,
  change?: (kind: string, rows: any[]) => void,
) {
  const a = f.active,
    e = f.profile;
  const parent = {
    activation_id: a.activationId,
    source_sha: a.sourceSha,
    manifest_sha256: a.manifestSha256,
    service_id: a.service,
    boot_id: a.bootId,
    activation_control_required: true,
    preparation_sealed: true,
    not_before: new Date(a.notBefore),
    expires_at: new Date(a.expiresAt),
  };
  const records: any = {
    run: [parent],
    control: [
      {
        ...parent,
        state: "CONSUMED",
        branch: a.branch,
        deployment_id: a.deploymentId,
      },
    ],
    request: [
      {
        state: "BOUND",
        bound_operation_key: f.h.operationKey,
        boot_id: a.bootId,
        candidate_key: e.candidate.key,
        method: "POST",
        path: e.candidate.path,
        auth_class: "AUTH",
        ingress_bytes: "0",
        egress_bytes: "0",
      },
    ],
    operation: [
      {
        state: "BOUND",
        bound_attempt_key: f.h.attemptKey,
        attachment_id: e.attachmentId,
        policy_key: e.policyKey,
        policy_attempt_key: e.policyAttemptKey,
        slot_count: 8,
        processing_attempts: 1,
        finalization_mode: "PRODUCER",
        finalization_format: e.format,
        source_upload_mode: null,
        ingress_bytes: "0",
        egress_bytes: "0",
      },
    ],
    slots: f.h.slots.map((s: any) => ({
      slot_key: s.key,
      id: s.id,
      role: s.role,
      state: "BURNED",
      operation_key: s.operationKey,
      attachment_id: s.attachmentId,
    })),
    entries: [e.sourceCleanup, e.normalized.cleanup, e.thumbnail.cleanup].map(
      (c: any) => ({
        kind: c.kind,
        format: c.format ?? null,
        creator_operation_key: c.creatorOperationKey,
        retirement_operation_key: c.retirementOperationKey ?? null,
        attachment_id: c.attachmentId,
        object_id: c.objectId,
        attempt_id: c.attemptId,
        claim_id: c.claimId,
        supervision_id: c.supervisionId,
        sha256: c.sha256 ?? null,
        byte_count: c.byteCount ?? null,
      }),
    ),
    attachment: [
      {
        state: "PENDING",
        format: e.format,
        init_fingerprint: e.initiationFingerprint,
        lease_owner: e.processingOwner,
      },
    ],
  };
  for (const [kind, rows] of Object.entries(records))
    change?.(kind, rows as any[]);
  const query = jest.fn(async (sql: string) => {
    let rows: any[] = [];
    if (sql.includes("clock_timestamp() observed_at"))
      rows = [
        { ...parent, observed_at: new Date(Date.parse(a.notBefore) + 10000) },
      ];
    else if (sql.includes("FROM phase30_test_execution.runs"))
      rows = records.run;
    else if (sql.includes("activation_controls")) rows = records.control;
    else if (sql.includes("request_attempts")) rows = records.request;
    else if (sql.includes("bound_operations")) rows = records.operation;
    else if (sql.includes("operation_slots")) rows = records.slots;
    else if (sql.includes("internal_cleanup_entries")) rows = records.entries;
    else if (sql.includes("FROM attachments")) rows = records.attachment;
    return { rowCount: rows.length, rows };
  });
  f.connect.mockResolvedValue({ query, release: jest.fn() });
  Object.assign(f.source, {
    verifyFinalizationSource: jest.fn(async () => {}),
  });
  return query;
}
it("aliases exactly one opaque supervision allocation per variant and issues a blocked native IMAGE scope before the processing claim", async () => {
  const f = fixture();
  projectLedger(f);
  const ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  await f.manager.run(
    ctx,
    { actorId: f.facts.actorId, attachmentId: f.h.attachmentId },
    async () => {},
    async (a: any) => {
      expect(a.format).toBe("IMAGE");
      expect(a.scope.runImage).toEqual(expect.any(Function));
      expect(a.scope.hasUnsettled).toBe(true);
      expect(a.supervisionIdentity).toBe(
        a.artifacts.normalized.supervisionIdentity,
      );
      const p = a.artifacts.normalized,
        locator = {
          attachmentId: f.h.attachmentId,
          objectId: p.objectId,
          attemptId: p.attemptId,
          kind: "normalized" as const,
        };
      const original = createPutSupervisionAuthority(
        locator,
        () => {},
        a.supervisionIdentity,
      );
      expect(() =>
        createPutSupervisionAuthority(
          locator,
          () => {},
          a.artifacts.normalized.supervisionIdentity,
        ),
      ).toThrow();
      original.handle.release();
      await expect(
        a.scope.runImage(Buffer.from("no-dispatch"), {
          filename: "x.png",
          mime: "image/png",
        }),
      ).rejects.toThrow();
    },
  );
});
it.each([
  "run-pin",
  "control-deployment",
  "request-path",
  "operation-format",
  "slot-state",
  "source-hash",
  "thumbnail-tuple",
] as const)(
  "rejects actual locked IMAGE projection mismatch before work callback: %s",
  async (kind) => {
    const f = fixture();
    projectLedger(f, (k, r) => {
      if (kind === "run-pin" && k === "run") r[0].source_sha = "9".repeat(40);
      if (kind === "control-deployment" && k === "control")
        r[0].deployment_id = "foreign";
      if (kind === "request-path" && k === "request")
        r[0].path = "/api/v1/attachments";
      if (kind === "operation-format" && k === "operation")
        r[0].finalization_format = null;
      if (kind === "slot-state" && k === "slots") r[0].state = "AVAILABLE";
      if (kind === "source-hash" && k === "entries")
        r[0].sha256 = "e".repeat(64);
      if (kind === "thumbnail-tuple" && k === "entries")
        r[2].claim_id = r[1].claim_id;
    });
    const work = jest.fn(),
      ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
    await expect(
      f.manager.run(
        ctx,
        { actorId: f.facts.actorId, attachmentId: f.h.attachmentId },
        async () => {},
        work,
      ),
    ).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    expect(f.source.markFinalization).toHaveBeenCalledWith(
      expect.anything(),
      "ROLLBACK",
    );
  },
);
it("registers both IMAGE original handles by exact per-variant tuples, accepts large normalized bytes, and denies alias and duplicate claims", async () => {
  const f = fixture();
  projectLedger(f);
  const ctx = f.manager.issue(f.h, f.facts, new AbortController().signal);
  await f.manager.run(
    ctx,
    { actorId: f.facts.actorId, attachmentId: f.h.attachmentId },
    async () => {},
    async (a: any) => {
      await a.claim(async () => 1);
      const handles: any[] = [];
      for (const kind of ["normalized", "thumbnail"] as const) {
        const p = a.artifacts[kind],
          locator = {
            attachmentId: f.h.attachmentId,
            objectId: p.objectId,
            attemptId: p.attemptId,
            kind,
          },
          authority = createPutSupervisionAuthority(
            locator,
            () => {},
            p.supervisionIdentity,
          ),
          claim = {
            attachmentId: f.h.attachmentId,
            objectId: p.objectId,
            claimId: p.claimId,
            leaseOwner: f.profile.processingOwner,
            attachmentVersion: 1,
            objectVersion: 2,
            supervisionId: p.supervisionId,
            manifest: {
              locator,
              sizeBytes: kind === "normalized" ? 70000 : 200,
              sha256: "a".repeat(64),
            },
          };
        expect(() =>
          a.registerClaim(
            { ...claim, claimId: randomUUID() },
            authority.handle,
          ),
        ).toThrow();
        a.registerClaim(claim, authority.handle);
        expect(() => a.registerClaim(claim, authority.handle)).toThrow();
        handles.push(authority.handle);
      }
      for (const h of handles) h.release();
    },
  );
});

it("pins the configured IMAGE factory to original declaration, lowering and processor identities and rejects every non-matched handle", () => {
  const f = fixture(),
    connect = jest.fn(),
    ledger = new RunLedger({ connect } as any),
    manager = ledger.controlledImageFinalizations(f.d, f.p, f.processor);
  expect(ledger.controlledImageFinalizations(f.d, f.p, f.processor)).toBe(
    manager,
  );
  expect(() =>
    ledger.controlledImageFinalizations(
      JSON.parse(JSON.stringify(f.d)),
      f.p,
      f.processor,
    ),
  ).toThrow();
  expect(() =>
    ledger.controlledImageFinalizations(
      f.d,
      JSON.parse(JSON.stringify(f.p)),
      f.processor,
    ),
  ).toThrow();
  expect(() =>
    ledger.controlledImageFinalizations(
      f.d,
      f.p,
      new ImageProcessor({ workerFile: resolve("never-dispatched.js") }),
    ),
  ).toThrow();
  expect(() =>
    manager.issue(f.h, f.facts, new AbortController().signal),
  ).toThrow();
  expect(connect).not.toHaveBeenCalled();
});
it.each([3145728,3145729])("enforces exact VIDEO normalized claim cap before provider registration: %i",async bytes=>{
  const f=fixture("VIDEO");projectLedger(f);const ctx=f.manager.issue(f.h,f.facts,new AbortController().signal);
  await f.manager.run(ctx,{actorId:f.facts.actorId,attachmentId:f.h.attachmentId},async()=>{},async(a:any)=>{
    await a.claim(async()=>1);const p=a.artifacts.normalized,locator={attachmentId:f.h.attachmentId,objectId:p.objectId,attemptId:p.attemptId,kind:"normalized" as const};
    const authority=createPutSupervisionAuthority(locator,()=>{},p.supervisionIdentity);
    const claim={attachmentId:f.h.attachmentId,objectId:p.objectId,claimId:p.claimId,leaseOwner:f.profile.processingOwner,attachmentVersion:1,objectVersion:1,supervisionId:p.supervisionId,
      manifest:{locator,sizeBytes:bytes,sha256:"a".repeat(64)}};
    if(bytes>3145728)expect(()=>a.registerClaim(claim,authority.handle)).toThrow();else expect(()=>a.registerClaim(claim,authority.handle)).not.toThrow();
    authority.handle.release();
  });
});
it("memoizes the configured VIDEO factory only for original declaration, lowering and genuine processor identities",()=>{
  const f=fixture("VIDEO"),ledger=new RunLedger({connect:jest.fn()} as any);
  const create=(ledger as any).controlledVideoFinalizations;expect(typeof create).toBe("function");
  const manager=create.call(ledger,f.d,f.p,f.processor);expect(create.call(ledger,f.d,f.p,f.processor)).toBe(manager);
  expect(()=>create.call(ledger,JSON.parse(JSON.stringify(f.d)),f.p,f.processor)).toThrow();
  expect(()=>create.call(ledger,f.d,JSON.parse(JSON.stringify(f.p)),f.processor)).toThrow();
  expect(()=>create.call(ledger,f.d,f.p,createColdVideoProcessor())).toThrow();
  expect(()=>manager.issue({...f.h},f.facts,new AbortController().signal)).toThrow();expect(f.connect).not.toHaveBeenCalled();
});

it.each(['refresh','sql'] as const)('VIDEO gate %s failure keeps original error, checks/order and unfinished phase even if logger throws',async mode=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,env=Object.fromEntries(keys.map(k=>[k,process.env[k]]));let options:any;
 const proof:typeof import('../storage/processing-quiescence-proof')=require('../storage/processing-quiescence-proof'),original=proof.createVideoProcessingObservationScope;
 const spy=jest.spyOn(proof,'createVideoProcessingObservationScope').mockImplementation(value=>{options=value;return original(value);});
 const output=jest.spyOn(console,'info').mockImplementation(()=>{throw Error('logger failed');});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';
  const f=fixture('VIDEO'),query=projectLedger(f),ctx=f.manager.issue(f.h,f.facts,new AbortController().signal),error=new (require('../../auth/session/session.service').SessionFailure)('GATE_TEST');let rejectRefresh=false;
  await f.manager.run(ctx,{actorId:f.facts.actorId,attachmentId:f.h.attachmentId},async()=>{if(rejectRefresh)throw error;},async()=>{
   const before=query.mock.calls.length;rejectRefresh=mode==='refresh';if(mode==='sql')query.mockRejectedValueOnce(error);
   await expect(options.admitNative(Object.freeze({phase:'WORKER_BROKER',deadline:performance.now()+10000}))).rejects.toBe(error);
   const after=query.mock.calls.slice(before).map(x=>x[0]);expect(after).toEqual(mode==='refresh'?[]:['BEGIN','ROLLBACK']);
   const rows=output.mock.calls.map(x=>JSON.parse(String(x[0]))).filter(x=>x.role==='VIDEO_FORWARD_GATE');expect(rows).toHaveLength(1);expect(rows[0].outcome).toBe('FOREGROUND_FAILURE');expect(rows[0].originalClosureObserved).toBe(false);
   expect(rows[0].phases.map((x:any)=>[x.phase,x.completed])).toEqual(mode==='refresh'?[['SESSION_BOOT_REFRESH',false]]:[['SESSION_BOOT_REFRESH',true],['PG_CONNECTION_SETUP',false]]);
  });
 }finally{spy.mockRestore();output.mockRestore();for(const k of keys)if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k];}
});

it("VIDEO successful native gate covers ordered private stage phases",async()=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,env=Object.fromEntries(keys.map(k=>[k,process.env[k]]));let options:any;
 const proof:typeof import('../storage/processing-quiescence-proof')=require('../storage/processing-quiescence-proof'),original=proof.createVideoProcessingObservationScope;
 const spy=jest.spyOn(proof,'createVideoProcessingObservationScope').mockImplementation(value=>{options=value;return original(value);});
 const drafts:typeof import('../initiation/attachment-draft-repository')=require('../initiation/attachment-draft-repository');
 const auth=jest.spyOn(drafts,'lockAuthorizedDraft').mockResolvedValue({state:'PENDING',format:'VIDEO'} as never);
 const output=jest.spyOn(console,'info').mockImplementation(()=>{});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';
  const f=fixture('VIDEO'),query=projectLedger(f),ledgerQuery=query.getMockImplementation()!;
  // Authorization is separately covered; retain real stage, locks, freshness,
  // lease validation and transaction settlement in this consumer regression.
  query.mockImplementation(async(sql:string)=>sql.includes('FROM attachment_processing_lease')?{rowCount:1,rows:[{owner:f.profile.processingOwner,attachment_id:f.h.attachmentId,valid:true}]}:sql.startsWith('SELECT init_fingerprint,lease_owner')?{rowCount:1,rows:[{init_fingerprint:f.facts.initiationFingerprint,lease_owner:f.profile.processingOwner,lease_valid:true}]}:ledgerQuery(sql));
  const ctx=f.manager.issue(f.h,f.facts,new AbortController().signal);
  await f.manager.run(ctx,{actorId:f.facts.actorId,attachmentId:f.h.attachmentId},async()=>{},async()=>{
   const before=query.mock.calls.length;
   await expect(options.admitNative(Object.freeze({phase:'WORKER_BROKER',deadline:performance.now()+10000}))).resolves.toEqual(expect.any(Number));
   const sql=query.mock.calls.slice(before).map(x=>x[0]);expect(sql[0]).toBe('BEGIN');expect(sql[sql.length-1]).toBe('COMMIT');expect(sql).not.toContain('ROLLBACK');
   expect(auth).toHaveBeenCalledTimes(1);
   const rows=output.mock.calls.map(x=>JSON.parse(String(x[0]))).filter(x=>x.role==='VIDEO_FORWARD_GATE');expect(rows).toHaveLength(1);
   expect(rows[0]).toMatchObject({outcome:'GATE_CALLBACK_SUCCESS',originalClosureObserved:false,archiveObservation:'NOT_APPLICABLE',phasesTruncated:false});
   expect(rows[0].phases.map((x:any)=>[x.phase,x.completed])).toEqual(['SESSION_BOOT_REFRESH','PG_CONNECTION_SETUP','PIN_LOCKS_ENTRIES_AND_FRESHNESS','DRAFT_AUTH_AND_LEASE','FINAL_FRESHNESS_COMMIT'].map(phase=>[phase,true]));
  });
 }finally{spy.mockRestore();auth.mockRestore();output.mockRestore();for(const k of keys)if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k];}
});
