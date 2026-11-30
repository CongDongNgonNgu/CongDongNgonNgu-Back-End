import { SessionFailure } from "../../auth/session/session.service";
import { AttachmentAuthorizationError } from "../authorization/attachment-authorization";
import { AttachmentQuotaError } from "../attachment-quota-ledger";
import { AttachmentValidationError } from "../validation/validation-error";
import { AttachmentDraftConflict } from "../initiation/attachment-draft-repository";
import { AttachmentFinalizationError } from "../finalization/attachment-finalization-ledger";
import { lockAuthorizedDraft } from "../initiation/attachment-draft-repository";
import type { Pool, PoolClient } from "pg";
import type {
  BoundOperation,
  MatchedBoundOperation,
  ControlledActiveRun,
} from "./run-ledger";
import type {
  ControlledSourceUploads,
  SourceFinalizationCustody,
} from "./controlled-source-upload";
import type { AttachmentPutClaim } from "../attachment-object-ledger";
import type {
  AttachmentStoredObject,
  AttachmentPutSupervision,
} from "../storage/attachment-storage.port";
import {
  createPlannedPutSupervisionIdentity,
  supervisionIdentity,
  originalPutState,
  createPutLocalClosure,
  verifyUnsentProof,
  verifyPutLocalClosure,
  originalPutSettlement,
  originalPutReceipt,
} from "../storage/put-supervision-proof";
import {
  createProcessingObservationScope,
  verifyProcessingQuiescence,
} from "../storage/processing-quiescence-proof";
import { AttachmentLifecycleLedger } from "../lifecycle/attachment-lifecycle-ledger";
import { AttachmentObjectLedger } from "../attachment-object-ledger";
import { ensureControlledCleanupJob } from "./controlled-cleanup-job";
import type { PlannedPutSupervisionIdentity } from "../storage/put-supervision-proof";
import type {
  ProcessingObservationScope,
  ProcessingQuiescence,
} from "../storage/processing-quiescence-proof";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-repository";
declare const brand: unique symbol;
export interface ControlledTextFinalizationContext {
  readonly [brand]: true;
}
export interface TextFinalizationAccess {
  readonly ids: Readonly<{
    processingOwner: string;
    objectId: string;
    attemptId: string;
    claimId: string;
    supervisionId: string;
  }>;
  readonly source: AttachmentStoredObject;
  readonly scope: ProcessingObservationScope;
  readonly signal: AbortSignal;
  readonly supervisionIdentity: PlannedPutSupervisionIdentity;
  failure(
    rejection: Parameters<TextFinalizationAccess["retire"]>[1],
    closed: () => Promise<void>,
    acknowledged: () => void,
  ): Promise<void>;
  admitPut(): Promise<void>;
  stage<T>(
    work: (client: PoolClient) => Promise<T>,
    beforeCommit?: () => void,
  ): Promise<T>;
  claim<T>(work: (client: PoolClient) => Promise<T>): Promise<T>;
  publish<T>(
    proof: ProcessingQuiescence,
    work: (client: PoolClient, ensureSource: () => Promise<void>) => Promise<T>,
  ): Promise<T>;
  registerClaim(
    claim: AttachmentPutClaim,
    handle: AttachmentPutSupervision,
  ): void;
  retire(
    proof: ProcessingQuiescence,
    rejection:
      | "INVALID_CONTENT"
      | "MODERATION_REJECTED"
      | "MODERATION_PENDING"
      | "PROCESSING_FAILED",
    closed: () => Promise<void>,
  ): Promise<void>;
}
const fail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
interface Facts {
  handle: MatchedBoundOperation;
  active: ControlledActiveRun;
  actorId: string;
  sessionId: string;
  fingerprint: string;
  signal: AbortSignal;
  custody: SourceFinalizationCustody;
  source: AttachmentStoredObject;
  detach: () => void;
}
function closed(
  value: unknown,
  names = ["actorId", "sessionId", "initiationFingerprint"],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== names.length
  )
    return fail();
  const result: Record<string, unknown> = Object.create(null);
  for (const n of names) {
    const d = Object.getOwnPropertyDescriptor(value, n);
    if (!d || !d.enumerable || !("value" in d)) return fail();
    result[n] = d.value;
  }
  return result;
}
const uuid = (v: unknown) =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    v,
  );
export class ControlledTextFinalizations {
  private readonly liveOwners = new Set<object>();
  private readonly retirements = new Map<
    object,
    { retry: () => Promise<void>; inFlight?: Promise<void> }
  >();
  async retryRetirements(): Promise<{ remaining: number }> {
    for (const [owner, e] of this.retirements) {
      if (e.inFlight) continue;
      await this.startRetirement(owner, e).catch(() => undefined);
    }
    return { remaining: this.retirements.size };
  }
  private startRetirement(
    owner: object,
    e: { retry: () => Promise<void>; inFlight?: Promise<void> },
  ): Promise<void> {
    if (e.inFlight) return e.inFlight;
    const task = e.retry();
    e.inFlight = task;
    void task.then(
      () => {
        this.retirements.delete(owner);
        this.liveOwners.delete(owner);
      },
      () => {
        e.inFlight = undefined;
      },
    );
    return task;
  }
  private readonly issued = new WeakSet<MatchedBoundOperation>();
  private readonly contexts = new WeakMap<
    ControlledTextFinalizationContext,
    Facts
  >();
  constructor(
    private readonly pool: Pool,
    private readonly sourceUploads: ControlledSourceUploads,
    private readonly original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
  ) {}
  issue(
    input: BoundOperation,
    value: {
      actorId: string;
      sessionId: string;
      initiationFingerprint: string;
    },
    signal: AbortSignal,
  ): ControlledTextFinalizationContext {
    const { handle, active } = this.original(input);
    if (this.issued.has(handle)) return fail();
    this.issued.add(handle);
    const f = closed(value);
    if (
      !uuid(f.actorId) ||
      !uuid(f.sessionId) ||
      typeof f.initiationFingerprint !== "string" ||
      !/^[a-f0-9]{64}$/.test(f.initiationFingerprint) ||
      !(signal instanceof AbortSignal) ||
      signal.aborted
    )
      return fail();
    const custody = this.sourceUploads.reserveFinalization(handle);
    let source: AttachmentStoredObject;
    try {
      source = this.sourceUploads.finalizationSource(custody);
      if (source.sizeBytes > 65536) return fail();
    } catch {
      this.sourceUploads.markFinalization(custody, "ROLLBACK");
      return fail();
    }
    const ctx = Object.freeze({}) as ControlledTextFinalizationContext,
      stop = () => {
        if (this.contexts.has(ctx)) {
          this.contexts.delete(ctx);
          this.sourceUploads.markFinalization(custody, "ROLLBACK");
        }
      };
    signal.addEventListener("abort", stop, { once: true });
    this.contexts.set(ctx, {
      handle,
      active,
      actorId: f.actorId as string,
      sessionId: f.sessionId as string,
      fingerprint: f.initiationFingerprint,
      signal,
      custody,
      source,
      detach: () => signal.removeEventListener("abort", stop),
    });
    return ctx;
  }
  async run<T>(
    context: ControlledTextFinalizationContext,
    identity: { actorId: string; attachmentId: string },
    refresh: () => Promise<void>,
    work: (a: TextFinalizationAccess) => Promise<T>,
  ): Promise<T> {
    const f = this.contexts.get(context);
    this.contexts.delete(context);
    f?.detach();
    if (!f) return fail();
    try {
      const expected = closed(identity, ["actorId", "attachmentId"]);
      if (
        f.signal.aborted ||
        expected.actorId !== f.actorId ||
        expected.attachmentId !== f.handle.attachmentId ||
        typeof refresh !== "function" ||
        typeof work !== "function"
      )
        return fail();
    } catch {
      this.sourceUploads.markFinalization(f.custody, "ROLLBACK");
      return fail();
    }
    if (this.liveOwners.size >= 4) {
      this.sourceUploads.markFinalization(f.custody, "ROLLBACK");
      return fail();
    }
    const h = f.handle,
      owner = Object.freeze({}),
      id = (role: string) => h.slots.find((s) => s.role === role)!.id,
      ids = Object.freeze({
        processingOwner: id("PROCESSING_OWNER"),
        objectId: id("NORMALIZED_OBJECT"),
        attemptId: id("DERIVATIVE_ATTEMPT"),
        claimId: id("PUT_CLAIM"),
        supervisionId: id("PUT_SUPERVISION"),
      }),
      abort = new AbortController(),
      signal = AbortSignal.any([f.signal, abort.signal]);
    this.liveOwners.add(owner);
    let open = true,
      deadline = performance.now() + 120000,
      confirmed = false,
      claimAttempted = false,
      failureRegistered = false,
      rolledBack = false;
    let scope: ProcessingObservationScope;
    let expiryTimer = setTimeout(() => abort.abort(), 120000);
    expiryTimer.unref?.();
    let registered:
      | {
          claim: AttachmentPutClaim;
          handle: AttachmentPutSupervision;
          proof?: {
            kind: "UNSENT" | "SETTLED";
            closure: Awaited<ReturnType<typeof createPutLocalClosure>>;
            certificate?: ReturnType<AttachmentPutSupervision["retireUnsent"]>;
          };
        }
      | undefined;
    const check = () => {
      if (!open || signal.aborted || performance.now() >= deadline)
        return fail();
    };
    const locks = async (c: PoolClient, cleanup = false) => {
      const r = (
        await c.query(
          "SELECT * FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND activation_control_required AND preparation_sealed AND state " +
            (cleanup ? "IN ('ACTIVE','CLOSED','EXPIRED')" : "='ACTIVE'") +
            " FOR UPDATE",
          [h.runId, f.active.activationId, f.active.bootId],
        )
      ).rows[0];
      if (!r) return fail();
      if (
        !(
          await c.query(
            "SELECT attempt_key FROM phase30_test_execution.request_attempts WHERE run_id=$1 AND attempt_key=$2 AND bound_operation_key=$3 AND boot_id=$4 AND state='BOUND' FOR UPDATE",
            [h.runId, h.attemptKey, h.operationKey, f.active.bootId],
          )
        ).rows[0]
      )
        return fail();
      if (
        !(
          await c.query(
            "SELECT operation_key FROM phase30_test_execution.bound_operations WHERE run_id=$1 AND operation_key=$2 AND bound_attempt_key=$3 AND policy_key=$4 AND policy_attempt_key=$5 AND state='BOUND' FOR UPDATE",
            [
              h.runId,
              h.operationKey,
              h.attemptKey,
              h.policyKey,
              h.policyAttemptKey,
            ],
          )
        ).rows[0]
      )
        return fail();
    };
    const entries = async (c: PoolClient) => {
      const rows = (
        await c.query(
          "SELECT i.*,s.id AS job_id,s.state AS slot_state FROM phase30_test_execution.internal_cleanup_entries i JOIN phase30_test_execution.slots s ON s.run_id=i.run_id AND s.slot_key=i.job_slot_key WHERE i.run_id=$1 AND (i.retirement_operation_key=$2 OR i.creator_operation_key=$2) ORDER BY i.entry_key FOR UPDATE OF i,s",
          [h.runId, h.operationKey],
        )
      ).rows;
      const source = rows.find((r) => r.kind === "SOURCE"),
        normalized = rows.find((r) => r.kind === "NORMALIZED");
      if (
        rows.length !== 2 ||
        !source ||
        !normalized ||
        source.retirement_operation_key !== h.operationKey ||
        normalized.creator_operation_key !== h.operationKey ||
        source.attachment_id !== h.attachmentId ||
        normalized.attachment_id !== h.attachmentId ||
        source.object_id !== f.source.locator.objectId ||
        normalized.object_id !== ids.objectId ||
        normalized.attempt_id !== ids.attemptId ||
        normalized.claim_id !== ids.claimId ||
        normalized.supervision_id !== ids.supervisionId
      )
        return fail();
      return { source, normalized };
    };
    const stage = async <R>(
      callback: (c: PoolClient) => Promise<R>,
      beforeCommit?: () => void,
      afterCommit?: () => void,
    ): Promise<R> => {
      check();
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='3000ms'");
        await c.query("SET LOCAL lock_timeout='2000ms'");
        await locks(c);
        await entries(c);
        const fresh = async () => {
          check();
          const started = performance.now(),
            r = (
              await c.query(
                "SELECT not_before,expires_at,clock_timestamp() observed_at FROM phase30_test_execution.runs WHERE run_id=$1 AND state='ACTIVE'",
                [h.runId],
              )
            ).rows[0];
          if (
            !r ||
            ![r.not_before, r.expires_at, r.observed_at].every(
              (d) => d instanceof Date && Number.isFinite(d.getTime()),
            ) ||
            r.observed_at < r.not_before ||
            r.observed_at >= r.expires_at
          )
            return fail();
          deadline = Math.min(
            deadline,
            started + r.expires_at.getTime() - r.observed_at.getTime() - 1,
          );
          clearTimeout(expiryTimer);
          expiryTimer = setTimeout(
            () => abort.abort(),
            Math.max(0, deadline - performance.now()),
          );
          expiryTimer.unref?.();
          check();
        };
        await fresh();
        const result = await callback(c);
        await fresh();
        beforeCommit?.();
        try {
          await c.query("COMMIT");
        } catch {
          return fail();
        }
        afterCommit?.();
        check();
        return result;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => undefined);
        if (
          e instanceof SessionFailure ||
          e instanceof AttachmentAuthorizationError ||
          e instanceof AttachmentQuotaError ||
          e instanceof AttachmentValidationError ||
          e instanceof AttachmentDraftConflict ||
          e instanceof AttachmentFinalizationError ||
          e instanceof AttachmentInitiationUnavailable
        )
          throw e;
        return fail();
      } finally {
        c.release();
      }
    };
    // Derive the immutable original scope deadline after every ledger lock wait,
    // before issuing its blocked observations and before the processing COMMIT.
    try {
      await stage(async () => undefined);
    } catch (error) {
      open = false;
      clearTimeout(expiryTimer);
      this.liveOwners.delete(owner);
      this.sourceUploads.markFinalization(f.custody, "ROLLBACK");
      throw error;
    }
    const admitForward = async () => {
      await refresh();
      check();
      await stage(async (c) => {
        const a = await lockAuthorizedDraft(c, f.actorId, h.attachmentId);
        const row = (
          await c.query(
            "SELECT init_fingerprint,lease_owner,lease_expires_at>clock_timestamp() AS lease_valid FROM attachments WHERE id=$1",
            [h.attachmentId],
          )
        ).rows[0];
        if (
          a.state !== "PENDING" ||
          a.format !== "TEXT" ||
          !row ||
          row.init_fingerprint !== f.fingerprint ||
          row.lease_owner !== ids.processingOwner ||
          row.lease_valid !== true
        )
          return fail();
        const lease = (
          await c.query(
            "SELECT owner,attachment_id,expires_at>clock_timestamp() AS valid FROM attachment_processing_lease WHERE singleton FOR UPDATE",
          )
        ).rows[0];
        if (
          !lease ||
          lease.owner !== ids.processingOwner ||
          lease.attachment_id !== h.attachmentId ||
          lease.valid !== true
        )
          return fail();
      });
      check();
      if (scope.signal.aborted) return fail();
    };
    scope = createProcessingObservationScope({
      owner,
      source: f.source,
      deadline,
      signal,
      admit: admitForward,
    });
    const object = async (c: PoolClient, objectId: string) =>
      (
        await c.query(
          "SELECT * FROM attachment_objects WHERE attachment_id=$1 AND id=$2 FOR UPDATE",
          [h.attachmentId, objectId],
        )
      ).rows[0];
    const ensureSource = async (
      c: PoolClient,
      purpose: "FINALIZE_SOURCE_ORPHAN" | "FINALIZE_FAILURE",
    ) => {
      const { source } = await entries(c),
        a = (
          await c.query("SELECT * FROM attachments WHERE id=$1 FOR UPDATE", [
            h.attachmentId,
          ])
        ).rows[0],
        o = await object(c, source.object_id);
      if (
        !a ||
        !o ||
        o.put_claim !== source.claim_id ||
        o.put_supervision_id !== source.supervision_id ||
        o.sha256 !== f.source.sha256 ||
        Number(o.byte_count) !== f.source.sizeBytes ||
        o.etag !== f.source.version ||
        !o.put_settled_at ||
        o.put_uncertain
      )
        return fail();
      await ensureControlledCleanupJob(c, source, {
        operationKey: h.operationKey,
        owner: ids.processingOwner,
        proof: "SETTLED",
        purpose,
        attachmentVersion: Number(a.version),
        objectVersion: Number(o.object_version),
        sha256: o.sha256,
        bytes: Number(o.byte_count),
        reason: purpose === "FINALIZE_SOURCE_ORPHAN" ? "ORPHAN" : "REJECTED",
      });
    };
    const access: TextFinalizationAccess = Object.freeze({
      ids,
      source: structuredClone(f.source),
      scope,
      signal: scope.signal,
      supervisionIdentity: createPlannedPutSupervisionIdentity(
        ids.supervisionId,
      ),
      stage,
      admitPut: async () => {
        check();
        if (
          !confirmed ||
          failureRegistered ||
          !registered ||
          originalPutState(registered.handle) !== "ISSUED" ||
          scope.signal.aborted
        )
          return fail();
        await admitForward();
        check();
        if (
          scope.signal.aborted ||
          originalPutState(registered.handle) !== "ISSUED"
        )
          return fail();
      },
      failure: async (
        rejection: Parameters<TextFinalizationAccess["retire"]>[1],
        closed: () => Promise<void>,
        acknowledged: () => void,
      ) => {
        if (failureRegistered) return fail();
        failureRegistered = true;
        const pending =
            scope.hasUnsettled ||
            (!!registered && originalPutState(registered.handle) === "STARTED"),
          quiet = scope.seal(closed);
        const e = {
          retry: async () => {
            const proof = await quiet;
            await access.retire(proof, rejection, closed);
            acknowledged();
          },
        };
        this.retirements.set(owner, e);
        const task = this.startRetirement(owner, e);
        if (!pending) await task;
      },
      claim: async <R>(callback: (c: PoolClient) => Promise<R>): Promise<R> => {
        if (confirmed || claimAttempted) return fail();
        try {
          return await stage(
            async (c) => {
              const result = await callback(c);
              await this.sourceUploads.verifyFinalizationSource(
                f.custody,
                c,
                true,
              );
              const a = (
                await c.query(
                  "SELECT * FROM attachments WHERE id=$1 FOR UPDATE",
                  [h.attachmentId],
                )
              ).rows[0];
              if (
                !a ||
                a.state !== "PENDING" ||
                a.format !== "TEXT" ||
                a.init_fingerprint !== f.fingerprint ||
                a.lease_owner !== ids.processingOwner
              )
                return fail();
              return result;
            },
            () => {
              claimAttempted = true;
              this.sourceUploads.markFinalization(f.custody, "ATTEMPT");
            },
            () => {
              confirmed = true;
              this.sourceUploads.markFinalization(f.custody, "ACK");
              scope.activate();
            },
          );
        } catch (e) {
          if (!claimAttempted) {
            this.sourceUploads.markFinalization(f.custody, "ROLLBACK");
            rolledBack = true;
          }
          throw e;
        }
      },
      registerClaim: (
        claim: AttachmentPutClaim,
        handle: AttachmentPutSupervision,
      ) => {
        check();
        if (
          !confirmed ||
          registered ||
          claim.attachmentId !== h.attachmentId ||
          claim.leaseOwner !== ids.processingOwner ||
          claim.objectId !== ids.objectId ||
          claim.claimId !== ids.claimId ||
          claim.manifest.locator.kind !== "normalized" ||
          claim.manifest.locator.attemptId !== ids.attemptId ||
          claim.manifest.sizeBytes < 1 ||
          claim.manifest.sizeBytes > 65536 ||
          supervisionIdentity(handle, claim.manifest.locator) !==
            ids.supervisionId
        )
          return fail();
        registered = { claim: structuredClone(claim), handle };
      },
      publish: async <R>(
        proof: ProcessingQuiescence,
        callback: (c: PoolClient, ensure: () => Promise<void>) => Promise<R>,
      ): Promise<R> => {
        if (
          !confirmed ||
          !registered ||
          !verifyProcessingQuiescence(proof, scope, owner, "SUCCESS")
        )
          return fail();
        return stage(async (c) => {
          let ensured = false;
          const result = await callback(c, async () => {
            await this.sourceUploads.verifyFinalizationSource(
              f.custody,
              c,
              true,
            );
            await ensureSource(c, "FINALIZE_SOURCE_ORPHAN");
            ensured = true;
          });
          const row = (
            await c.query("SELECT * FROM attachments WHERE id=$1 FOR UPDATE", [
              h.attachmentId,
            ])
          ).rows[0];
          if (
            !ensured ||
            !row ||
            row.state !== "READY" ||
            row.source_object_id !== f.source.locator.objectId ||
            row.normalized_object_id !== ids.objectId ||
            row.thumbnail_object_id !== null ||
            row.pending_slot_held ||
            row.upload_slot_held ||
            row.lease_owner !== null
          )
            return fail();
          return result;
        });
      },
      retire: async (
        proof: ProcessingQuiescence,
        rejection: Parameters<TextFinalizationAccess["retire"]>[1],
        closed: () => Promise<void>,
      ) => {
        if (!verifyProcessingQuiescence(proof, scope, owner, "RETIREMENT"))
          return fail();
        await closed();
        if (registered && !registered.proof) {
          const closure = await createPutLocalClosure(
            registered.claim,
            registered.handle,
            closed,
          );
          let certificate:
              ReturnType<AttachmentPutSupervision["retireUnsent"]> | undefined,
            kind: "UNSENT" | "SETTLED";
          try {
            certificate = registered.handle.retireUnsent();
            if (
              !verifyUnsentProof(
                registered.claim,
                ids.supervisionId,
                certificate,
                closure,
              )
            )
              return fail();
            kind = "UNSENT";
          } catch {
            await originalPutSettlement(
              registered.handle,
              registered.claim.manifest.locator,
            ).actual;
            if (
              !verifyPutLocalClosure(
                registered.claim,
                registered.handle,
                closure,
              )
            )
              return fail();
            kind = "SETTLED";
          }
          registered.proof = { kind, closure, certificate };
        }
        const c = await this.pool.connect();
        try {
          await c.query("BEGIN");
          await c.query("SET LOCAL statement_timeout='3000ms'");
          await c.query("SET LOCAL lock_timeout='2000ms'");
          await locks(c, true);
          const planned = await entries(c);
          const lifecycle = new AttachmentLifecycleLedger();
          await lifecycle.lockForTerminalRetention(c, h.attachmentId);
          let a = (
            await c.query("SELECT * FROM attachments WHERE id=$1 FOR UPDATE", [
              h.attachmentId,
            ])
          ).rows[0];
          if (a?.state === "READY") {
            if (
              !registered ||
              !verifyProcessingQuiescence(proof, scope, owner, "SUCCESS") ||
              a.init_fingerprint !== f.fingerprint ||
              a.source_object_id !== f.source.locator.objectId ||
              a.normalized_object_id !== ids.objectId ||
              a.thumbnail_object_id !== null ||
              a.pending_slot_held ||
              a.upload_slot_held ||
              a.lease_owner !== null ||
              planned.source.state !== "BOUND" ||
              planned.source.slot_state !== "BURNED" ||
              planned.source.retirement_purpose !== "FINALIZE_SOURCE_ORPHAN" ||
              planned.source.executing_operation_key !== h.operationKey ||
              planned.normalized.state !== "AVAILABLE"
            )
              return fail();
            const source = await object(c, f.source.locator.objectId),
              normalized = await object(c, ids.objectId),
              observed = originalPutReceipt(registered.handle),
              jobs = (
                await c.query(
                  "SELECT id,reason,completed_at FROM attachment_cleanup_jobs WHERE object_id=$1 ORDER BY created_at FOR UPDATE",
                  [planned.source.object_id],
                )
              ).rows;
            if (
              !source ||
              source.put_claim !== planned.source.claim_id ||
              source.put_supervision_id !== planned.source.supervision_id ||
              source.attempt_id !== f.source.locator.attemptId ||
              source.sha256 !== f.source.sha256 ||
              Number(source.byte_count) !== f.source.sizeBytes ||
              source.etag !== f.source.version ||
              source.status !== "WRITTEN" ||
              !source.put_settled_at ||
              source.put_uncertain ||
              !normalized ||
              normalized.attempt_id !== ids.attemptId ||
              normalized.put_claim !== ids.claimId ||
              normalized.put_supervision_id !== ids.supervisionId ||
              normalized.sha256 !== registered.claim.manifest.sha256 ||
              Number(normalized.byte_count) !==
                registered.claim.manifest.sizeBytes ||
              !observed ||
              normalized.etag !== observed.version ||
              normalized.status !== "WRITTEN" ||
              !normalized.put_settled_at ||
              normalized.put_uncertain ||
              jobs.length !== 1 ||
              jobs[0].id !== planned.source.job_id ||
              jobs[0].reason !== "ORPHAN" ||
              jobs[0].completed_at
            )
              return fail();
            await c.query("COMMIT");
            return;
          }
          if (
            a?.state === "PENDING" &&
            a.lease_owner === null &&
            claimAttempted &&
            !confirmed
          ) {
            if (
              registered ||
              !verifyProcessingQuiescence(
                proof,
                scope,
                owner,
                "NEVER_DISPATCHED",
              ) ||
              a.normalized_object_id !== null ||
              a.thumbnail_object_id !== null
            )
              return fail();
            const singleton = (
              await c.query(
                "SELECT owner,attachment_id,expires_at FROM attachment_processing_lease WHERE singleton FOR UPDATE",
              )
            ).rows[0];
            if (
              !singleton ||
              singleton.owner !== null ||
              singleton.attachment_id !== null ||
              singleton.expires_at !== null
            )
              return fail();
            await this.sourceUploads.verifyFinalizationSource(
              f.custody,
              c,
              false,
            );
            await c.query("COMMIT");
            this.sourceUploads.markFinalization(f.custody, "UNFINALIZED_ONLY");
            return;
          }
          if (
            a?.state === "PENDING" &&
            a.lease_owner === null &&
            !claimAttempted
          ) {
            await c.query("COMMIT");
            return;
          }
          if (
            !a ||
            !["PENDING", "REJECTED"].includes(a.state) ||
            a.lease_owner !== ids.processingOwner
          )
            return fail();
          await lifecycle.rejectProcessing(
            c,
            h.attachmentId,
            ids.processingOwner,
            rejection,
            [f.source.locator.objectId, ids.objectId],
          );
          await ensureSource(c, "FINALIZE_FAILURE");
          const o = await object(c, ids.objectId);
          if (o) {
            if (
              !registered?.proof ||
              o.put_claim !== ids.claimId ||
              o.put_supervision_id !== ids.supervisionId ||
              o.attempt_id !== ids.attemptId ||
              o.sha256 !== registered.claim.manifest.sha256 ||
              Number(o.byte_count) !== registered.claim.manifest.sizeBytes
            )
              return fail();
            const rp = registered.proof;
            const ensure = {
              ensure: async (
                client: PoolClient,
                attachmentId: string,
                objectId: string,
                reason: "REJECTED" | "LATE_WRITE",
              ) => {
                if (
                  client !== c ||
                  attachmentId !== h.attachmentId ||
                  objectId !== ids.objectId
                )
                  return fail();
                const current = await object(c, ids.objectId);
                const row = (
                  await c.query(
                    "SELECT version FROM attachments WHERE id=$1 FOR UPDATE",
                    [h.attachmentId],
                  )
                ).rows[0];
                await ensureControlledCleanupJob(c, planned.normalized, {
                  operationKey: h.operationKey,
                  owner: ids.processingOwner,
                  proof: rp.kind,
                  purpose: "FINALIZE_FAILURE",
                  attachmentVersion: Number(row.version),
                  objectVersion: Number(current.object_version),
                  sha256: current.sha256,
                  bytes: Number(current.byte_count),
                  reason,
                });
              },
            };
            const ledger = new AttachmentObjectLedger(),
              receipt = originalPutReceipt(registered.handle);
            if (rp.kind === "UNSENT")
              await ledger.abandonUnsent(
                c,
                registered.claim,
                rp.certificate!,
                rp.closure,
                ensure,
              );
            else if (receipt)
              await ledger.recordPutResult(
                c,
                registered.claim,
                receipt,
                ensure,
              );
            await ensure.ensure(
              c,
              h.attachmentId,
              ids.objectId,
              receipt ? "LATE_WRITE" : "REJECTED",
            );
          }
          await lifecycle.settleProcessing(
            c,
            h.attachmentId,
            ids.processingOwner,
            { producerQuiesced: true },
          );
          await c.query("COMMIT");
        } catch {
          await c.query("ROLLBACK").catch(() => undefined);
          return fail();
        } finally {
          c.release();
        }
      },
    });
    try {
      const result = await work(access);
      check();
      return result;
    } catch (error) {
      if (!failureRegistered && claimAttempted)
        await access.failure(
          "PROCESSING_FAILED",
          async () => {},
          () => {},
        );
      else if (!failureRegistered && !claimAttempted && !rolledBack) {
        this.sourceUploads.markFinalization(f.custody, "ROLLBACK");
        rolledBack = true;
      }
      throw error;
    } finally {
      open = false;
      clearTimeout(expiryTimer);
      scope.release();
      if (!this.retirements.has(owner)) this.liveOwners.delete(owner);
    }
  }
}
