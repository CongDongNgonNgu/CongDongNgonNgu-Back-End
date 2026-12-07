import { createVideoForwardGateProfiles, type ParentObservedProfile } from '../video-processing/diagnostic-parent-profile';
import { isDeepStrictEqual } from "node:util";
import { parseControlTuple } from "./activation-control";
import {
  resolveImageFinalizationProfiles,
  type ImageFinalizationProfile,
  type ResolvedImageFinalizationProfiles,
} from "./image-finalization-profile";
import { resolveVideoFinalizationProfiles, type VideoFinalizationProfile, type ResolvedVideoFinalizationProfiles } from "./video-finalization-profile";
import type { ControlledVideoProcessor } from "../video-processing/controlled-video-processor";
import type { VideoProcessingObservationScope } from "../storage/processing-quiescence-proof";
import { createVideoProcessingObservationScope } from "../storage/processing-quiescence-proof";
import type { PinnedDeclarations } from "./pinned-declarations";
import type { LoweredRequestPlan } from "./request-plan-lowering";
import type { ImageProcessor } from "../processing/image-processor";
import { SessionFailure } from "../../auth/session/session.service";
import { AttachmentAuthorizationError } from "../authorization/attachment-authorization";
import { AttachmentQuotaError } from "../attachment-quota-ledger";
import { AttachmentValidationError } from "../validation/validation-error";
import { AttachmentDraftConflict } from "../initiation/attachment-draft-repository";
import { AttachmentFinalizationError } from "../finalization/attachment-finalization-ledger";
import { lockAuthorizedDraft } from "../initiation/attachment-draft-repository";
import type { SqlPool, SqlClient } from "../../common/sql.port";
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
  createImageProcessingObservationScope,
  verifyProcessingQuiescence,
} from "../storage/processing-quiescence-proof";
import { AttachmentLifecycleLedger } from "../lifecycle/attachment-lifecycle-ledger";
import { AttachmentObjectLedger } from "../attachment-object-ledger";
import { ensureControlledCleanupJob } from "./controlled-cleanup-job";
import type { PlannedPutSupervisionIdentity } from "../storage/put-supervision-proof";
import type {
  ImageProcessingObservationScope,
  ProcessingObservationScope,
  ProcessingQuiescence,
} from "../storage/processing-quiescence-proof";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-error";
declare const brand: unique symbol;
export interface ControlledTextFinalizationContext {
  readonly [brand]: true;
}
declare const imageBrand: unique symbol;
export interface ControlledImageFinalizationContext {
  readonly [imageBrand]: true;
}
declare const videoBrand: unique symbol;
export interface ControlledVideoFinalizationContext { readonly [videoBrand]: true }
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
  admitPut(variant?: "normalized" | "thumbnail"): Promise<void>;
  stage<T>(
    work: (client: SqlClient) => Promise<T>,
    beforeCommit?: () => void,
  ): Promise<T>;
  claim<T>(work: (client: SqlClient) => Promise<T>): Promise<T>;
  publish<T>(
    proof: ProcessingQuiescence,
    work: (client: SqlClient, ensureSource: () => Promise<void>) => Promise<T>,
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
export interface ImageFinalizationAccess extends TextFinalizationAccess {
  readonly format: "IMAGE";
  readonly scope: ImageProcessingObservationScope;
  readonly artifacts: Readonly<{
    normalized: Readonly<{
      objectId: string;
      attemptId: string;
      claimId: string;
      supervisionId: string;
      supervisionIdentity: PlannedPutSupervisionIdentity;
    }>;
    thumbnail: Readonly<{
      objectId: string;
      attemptId: string;
      claimId: string;
      supervisionId: string;
      supervisionIdentity: PlannedPutSupervisionIdentity;
    }>;
  }>;
}
export interface VideoFinalizationAccess extends Omit<ImageFinalizationAccess, "format" | "scope"> {
  readonly format: "VIDEO"; readonly scope: VideoProcessingObservationScope;
}
type MediaProfiles = ResolvedImageFinalizationProfiles | ResolvedVideoFinalizationProfiles;
const fail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
interface Facts {
  media?: ImageFinalizationProfile | VideoFinalizationProfile;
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
class ControlledFinalizationContinuation<
  C extends object,
  A extends TextFinalizationAccess = TextFinalizationAccess,
> {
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
  private readonly owned = new WeakSet<C>();
  owns(context: unknown): context is C {
    return (
      !!context && typeof context === "object" && this.owned.has(context as C)
    );
  }
  private readonly issued = new WeakSet<MatchedBoundOperation>();
  private readonly contexts = new WeakMap<C, Facts>();
  constructor(
    private readonly pool: SqlPool,
    private readonly sourceUploads: ControlledSourceUploads,
    private readonly original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
    private readonly mediaProfiles?: MediaProfiles,
  ) {}
  issue(
    input: BoundOperation,
    value: {
      actorId: string;
      sessionId: string;
      initiationFingerprint: string;
    },
    signal: AbortSignal,
  ): C {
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
    const media = this.mediaProfiles?.entries.find(
      (e) => e.operationKey === handle.operationKey,
    );
    if (this.mediaProfiles) {
      if (!media) return fail();
      const a = this.mediaProfiles.anchor;
      const tuple = parseControlTuple({
        runId: active.runId,
        activationId: active.activationId,
        sourceSha: active.sourceSha,
        manifestSha256: active.manifestSha256,
        service: active.service,
        branch: active.branch,
        deploymentId: active.deploymentId,
        bootId: active.bootId,
        notBefore: active.notBefore,
        expiresAt: active.expiresAt,
      });
      const expected = [
        ["PROCESSING_OWNER", media.processingOwner],
        ["DERIVATIVE_ATTEMPT", media.attemptId],
        ["NORMALIZED_OBJECT", media.normalized.objectId],
        ["THUMBNAIL_OBJECT", media.thumbnail.objectId],
        ["PUT_CLAIM", media.normalized.claimId],
        ["PUT_CLAIM", media.thumbnail.claimId],
        ["PUT_SUPERVISION", media.normalized.supervisionId],
        ["PUT_SUPERVISION", media.thumbnail.supervisionId],
      ]
        .map(([role, id]) => JSON.stringify([role, id]))
        .sort();
      if (
        active.mode !== "CONTROLLED" ||
        Object.keys(a).some(
          (k) => tuple[k as keyof typeof tuple] !== a[k as keyof typeof a],
        ) ||
        handle.runId !== a.runId ||
        handle.policyKey !== media.policyKey ||
        handle.policyAttemptKey !== media.policyAttemptKey ||
        handle.attachmentId !== media.attachmentId ||
        !media.requestAttemptKeys.includes(handle.attemptKey) ||
        handle.candidateKey !== media.candidate.key ||
        !isDeepStrictEqual(handle.candidate, media.candidate) ||
        f.actorId !== media.actorId ||
        f.sessionId !== media.sessionId ||
        f.initiationFingerprint !== media.initiationFingerprint ||
        handle.slots.some(
          (s) =>
            s.operationKey !== media.operationKey ||
            s.attachmentId !== media.attachmentId,
        ) ||
        !isDeepStrictEqual(
          handle.slots.map((s) => JSON.stringify([s.role, s.id])).sort(),
          expected,
        )
      )
        return fail();
    }
    const custody = media
      ? this.sourceUploads.reserveFinalization(handle, {
          normalized: {
            objectId: media.normalized.objectId,
            attemptId: media.attemptId,
            claimId: media.normalized.claimId,
            supervisionId: media.normalized.supervisionId,
          },
          thumbnail: {
            objectId: media.thumbnail.objectId,
            attemptId: media.attemptId,
            claimId: media.thumbnail.claimId,
            supervisionId: media.thumbnail.supervisionId,
          },
        })
      : this.sourceUploads.reserveFinalization(handle);
    let source: AttachmentStoredObject;
    try {
      source = this.sourceUploads.finalizationSource(custody);
      if (
        media
          ? source.locator.attachmentId !== media.attachmentId ||
            source.locator.kind !== "source" ||
            source.locator.objectId !== media.source.objectId ||
            source.locator.attemptId !== media.source.attemptId ||
            source.sha256 !== media.source.sha256 ||
            source.sizeBytes !== media.source.sizeBytes
          : source.sizeBytes > 65536
      )
        return fail();
    } catch {
      this.sourceUploads.markFinalization(custody, "ROLLBACK");
      return fail();
    }
    const ctx = Object.freeze({}) as C,
      stop = () => {
        if (this.contexts.has(ctx)) {
          this.contexts.delete(ctx);
          this.sourceUploads.markFinalization(custody, "ROLLBACK");
        }
      };
    signal.addEventListener("abort", stop, { once: true });
    this.owned.add(ctx);
    this.contexts.set(ctx, {
      media,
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
  /** Local unused original-context correlation only, not an invocation grant. */
  inspectDiagnosticContext(context: unknown, active: ControlledActiveRun) {
    const f = this.contexts.get(context as C);
    if (!f || f.active !== active || f.signal.aborted) return fail();
    return Object.freeze({
      attachmentId: f.handle.attachmentId,
      policyKey: f.handle.policyKey,
      policyAttemptKey: f.handle.policyAttemptKey,
      mode: "PRODUCER" as const,
      actorId: f.actorId,
      sessionId: f.sessionId,
      initiationFingerprint: f.fingerprint,
      format: f.media?.format ?? ("TEXT" as const),
    });
  }
  async run<T>(
    context: C,
    identity: { actorId: string; attachmentId: string },
    refresh: () => Promise<void>,
    work: (a: A) => Promise<T>,
    restrictiveSignal?: AbortSignal,
  ): Promise<T> {
    const original = this.contexts.get(context);
    this.contexts.delete(context);
    const f=original && (restrictiveSignal?{...original,signal:AbortSignal.any([original.signal,restrictiveSignal])}:original);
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
    const media = f.media;
    const format = media?.format ?? "TEXT";
    const h = f.handle,
      owner = Object.freeze({}),
      id = (role: string) => h.slots.find((s) => s.role === role)!.id,
      ids = Object.freeze({
        processingOwner: id("PROCESSING_OWNER"),
        objectId: id("NORMALIZED_OBJECT"),
        attemptId: id("DERIVATIVE_ATTEMPT"),
        claimId: media?.normalized.claimId ?? id("PUT_CLAIM"),
        supervisionId: media?.normalized.supervisionId ?? id("PUT_SUPERVISION"),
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
    type Registration = {
      claim: AttachmentPutClaim;
      handle: AttachmentPutSupervision;
      proof?: {
        kind: "UNSENT" | "SETTLED";
        closure: Awaited<ReturnType<typeof createPutLocalClosure>>;
        certificate?: ReturnType<AttachmentPutSupervision["retireUnsent"]>;
      };
    };
    const registered = new Map<"normalized" | "thumbnail", Registration>();
    const artifactIds = media
      ? [
          { kind: "normalized" as const, ...media.normalized },
          { kind: "thumbnail" as const, ...media.thumbnail },
        ]
      : [{ kind: "normalized" as const, ...ids }];
    const check = () => {
      if (!open || signal.aborted || performance.now() >= deadline)
        return fail();
    };
    const locks = async (c: SqlClient, cleanup = false) => {
      const r = (
        await c.query(
          "SELECT * FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND activation_control_required AND preparation_sealed AND state " +
            (cleanup ? "IN ('ACTIVE','CLOSED','EXPIRED')" : "='ACTIVE'") +
            " FOR UPDATE",
          [h.runId, f.active.activationId, f.active.bootId],
        )
      ).rows[0];
      if (!r) return fail();
      if (media) {
        const a = f.active;
        const date = (v: unknown, s: string) =>
          v instanceof Date &&
          Number.isFinite(v.getTime()) &&
          v.toISOString() === s;
        if (
          r.activation_id !== a.activationId ||
          r.source_sha !== a.sourceSha ||
          r.manifest_sha256 !== a.manifestSha256 ||
          r.service_id !== a.service ||
          r.boot_id !== a.bootId ||
          r.activation_control_required !== true ||
          r.preparation_sealed !== true ||
          !date(r.not_before, a.notBefore) ||
          !date(r.expires_at, a.expiresAt)
        )
          return fail();
        const control = (
          await c.query(
            "SELECT * FROM phase30_test_execution.activation_controls WHERE run_id=$1 FOR UPDATE",
            [h.runId],
          )
        ).rows[0];
        if (
          !control ||
          control.state !== "CONSUMED" ||
          control.activation_id !== a.activationId ||
          control.source_sha !== a.sourceSha ||
          control.manifest_sha256 !== a.manifestSha256 ||
          control.service_id !== a.service ||
          control.branch !== a.branch ||
          control.deployment_id !== a.deploymentId ||
          control.boot_id !== a.bootId ||
          !date(control.not_before, a.notBefore) ||
          !date(control.expires_at, a.expiresAt)
        )
          return fail();
        const request = (
          await c.query(
            "SELECT a.*,c.method,c.path,c.auth_class,c.ingress_bytes,c.egress_bytes FROM phase30_test_execution.request_attempts a JOIN phase30_test_execution.request_candidates c USING(run_id,candidate_key) WHERE a.run_id=$1 AND a.attempt_key=$2 FOR UPDATE OF a",
            [h.runId, h.attemptKey],
          )
        ).rows[0];
        if (
          !request ||
          request.state !== "BOUND" ||
          request.bound_operation_key !== h.operationKey ||
          request.boot_id !== a.bootId ||
          request.candidate_key !== media.candidate.key ||
          request.method !== media.candidate.method ||
          request.path !== media.candidate.path ||
          request.auth_class !== "AUTH" ||
          Number(request.ingress_bytes) !== 0 ||
          Number(request.egress_bytes) !== 0
        )
          return fail();
        const operation = (
          await c.query(
            "SELECT * FROM phase30_test_execution.bound_operations WHERE run_id=$1 AND operation_key=$2 FOR UPDATE",
            [h.runId, h.operationKey],
          )
        ).rows[0];
        if (
          !operation ||
          operation.state !== "BOUND" ||
          operation.bound_attempt_key !== h.attemptKey ||
          operation.attachment_id !== h.attachmentId ||
          operation.policy_key !== h.policyKey ||
          operation.policy_attempt_key !== h.policyAttemptKey ||
          operation.slot_count !== 8 ||
          operation.processing_attempts !== 1 ||
          operation.finalization_mode !== "PRODUCER" ||
          operation.finalization_format !== format ||
          operation.source_upload_mode !== null ||
          Number(operation.ingress_bytes) !== 0 ||
          Number(operation.egress_bytes) !== 0
        )
          return fail();
        const slots = (
          await c.query(
            "SELECT s.* FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=$1 AND m.operation_key=$2 FOR UPDATE OF s",
            [h.runId, h.operationKey],
          )
        ).rows;
        if (
          slots.length !== 8 ||
          slots.some(
            (s) =>
              s.state !== "BURNED" ||
              s.operation_key !== h.operationKey ||
              s.attachment_id !== h.attachmentId ||
              !h.slots.some(
                (o) =>
                  o.key === s.slot_key && o.role === s.role && o.id === s.id,
              ),
          )
        )
          return fail();
        return;
      }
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
    const entries = async (c: SqlClient) => {
      const rows = (
        await c.query(
          "SELECT i.*,s.id AS job_id,s.state AS slot_state FROM phase30_test_execution.internal_cleanup_entries i JOIN phase30_test_execution.slots s ON s.run_id=i.run_id AND s.slot_key=i.job_slot_key WHERE i.run_id=$1 AND (i.retirement_operation_key=$2 OR i.creator_operation_key=$2) ORDER BY i.entry_key FOR UPDATE OF i,s",
          [h.runId, h.operationKey],
        )
      ).rows;
      const source = rows.find((r) => r.kind === "SOURCE"),
        normalized = rows.find((r) => r.kind === "NORMALIZED"),
        thumbnail = rows.find((r) => r.kind === "THUMBNAIL");
      if (
        rows.length !== (media ? 3 : 2) ||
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
        normalized.supervision_id !== ids.supervisionId ||
        (media &&
          (normalized.format !== format ||
            source.creator_operation_key !== media.source.creatorOperationKey ||
            source.attempt_id !== media.source.attemptId ||
            source.claim_id !== media.source.claimId ||
            source.supervision_id !== media.source.supervisionId ||
            source.sha256 !== media.source.sha256 ||
            Number(source.byte_count) !== media.source.sizeBytes ||
            !thumbnail ||
            thumbnail.format !== format ||
            thumbnail.creator_operation_key !== h.operationKey ||
            thumbnail.attachment_id !== h.attachmentId ||
            thumbnail.object_id !== media.thumbnail.objectId ||
            thumbnail.attempt_id !== media.attemptId ||
            thumbnail.claim_id !== media.thumbnail.claimId ||
            thumbnail.supervision_id !== media.thumbnail.supervisionId))
      )
        return fail();
      return { source, normalized, thumbnail };
    };
    const stage = async <R>(
      callback: (c: SqlClient) => Promise<R>,
      beforeCommit?: () => void,
      afterCommit?: () => void,
      profile?: ParentObservedProfile,
    ): Promise<R> => {
      profile?.phase("PG_CONNECTION_SETUP");
      check();
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='3000ms'");
        await c.query("SET LOCAL lock_timeout='2000ms'");
        profile?.phase("PIN_LOCKS_ENTRIES_AND_FRESHNESS");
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
        profile?.phase("DRAFT_AUTH_AND_LEASE");
        const result = await callback(c);
        profile?.phase("FINAL_FRESHNESS_COMMIT");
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
    const gateProfiles = media?.format === "VIDEO" ? createVideoForwardGateProfiles() : undefined;
    const admitForward = async (profile?: ParentObservedProfile) => {
      profile?.phase("SESSION_BOOT_REFRESH");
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
          a.format !== format ||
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
      }, undefined, undefined, profile);
      check();
      if (scope.signal.aborted) return fail();
    };
    const scopeOptions = {
      owner,
      source: f.source,
      deadline,
      signal,
      admit: () => admitForward(),
    };
    scope = media?.format === "VIDEO"
      ? createVideoProcessingObservationScope({ ...scopeOptions, processor: (this.mediaProfiles as ResolvedVideoFinalizationProfiles).processor,
          admitNative: async gate => { const profile=gateProfiles!(gate);let success=false;try{await admitForward(profile);const limit=Math.min(deadline,gate.deadline);success=true;return limit;}finally{profile.finish(success?"GATE_CALLBACK_SUCCESS":"FOREGROUND_FAILURE",false);} } })
      : media
        ? createImageProcessingObservationScope({ ...scopeOptions, processor: (this.mediaProfiles as ResolvedImageFinalizationProfiles).processor,
            admitNative: async () => { await admitForward(); return deadline; } })
        : createProcessingObservationScope(scopeOptions);
    const object = async (c: SqlClient, objectId: string) =>
      (
        await c.query(
          "SELECT * FROM attachment_objects WHERE attachment_id=$1 AND id=$2 FOR UPDATE",
          [h.attachmentId, objectId],
        )
      ).rows[0];
    const ensureSource = async (
      c: SqlClient,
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
    const normalizedIdentity = createPlannedPutSupervisionIdentity(
      ids.supervisionId,
    );
    const access: TextFinalizationAccess = Object.freeze({
      ids,
      ...(media
        ? {
            format: media.format,
            artifacts: Object.freeze({
              normalized: Object.freeze({
                ...media.normalized,
                supervisionIdentity: normalizedIdentity,
              }),
              thumbnail: Object.freeze({
                ...media.thumbnail,
                supervisionIdentity: createPlannedPutSupervisionIdentity(
                  media.thumbnail.supervisionId,
                ),
              }),
            }),
          }
        : {}),
      source: structuredClone(f.source),
      scope,
      signal: scope.signal,
      supervisionIdentity: normalizedIdentity,
      stage,
      admitPut: async (variant: "normalized" | "thumbnail" = "normalized") => {
        const current = registered.get(variant);
        check();
        if (
          !confirmed ||
          failureRegistered ||
          !current ||
          originalPutState(current.handle) !== "ISSUED" ||
          scope.signal.aborted
        )
          return fail();
        await admitForward();
        check();
        if (
          scope.signal.aborted ||
          originalPutState(current.handle) !== "ISSUED"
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
            [...registered.values()].some(
              (r) => originalPutState(r.handle) === "STARTED",
            ),
          quiet = scope.seal(closed);
        const e = {
          retry: async () => {
            if (
              media &&
              !(
                scope as ImageProcessingObservationScope
              ).retryNativeRetirement()
            )
              return fail();
            const proof = await quiet;
            await access.retire(proof, rejection, closed);
            acknowledged();
          },
        };
        this.retirements.set(owner, e);
        const task = this.startRetirement(owner, e);
        if (!pending) await task;
      },
      claim: async <R>(callback: (c: SqlClient) => Promise<R>): Promise<R> => {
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
                a.format !== format ||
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
        const planned = artifactIds.find((a) => a.objectId === claim.objectId);
        if (
          !confirmed ||
          !planned ||
          registered.has(planned.kind) ||
          claim.attachmentId !== h.attachmentId ||
          claim.leaseOwner !== ids.processingOwner ||
          claim.objectId !== planned.objectId ||
          claim.claimId !== planned.claimId ||
          claim.manifest.locator.attachmentId !== h.attachmentId ||
          claim.manifest.locator.objectId !== planned.objectId ||
          claim.manifest.locator.kind !== planned.kind ||
          claim.manifest.locator.attemptId !== planned.attemptId ||
          claim.manifest.sizeBytes < 1 ||
          claim.manifest.sizeBytes >
            (media
              ? planned.kind === "thumbnail"
                ? 262144
                : media.format === "VIDEO" ? 3145728 : 4194304
              : 65536) ||
          supervisionIdentity(handle, claim.manifest.locator) !==
            planned.supervisionId
        )
          return fail();
        if ([...registered.values()].some((r) => r.handle === handle))
          return fail();
        registered.set(planned.kind, { claim: structuredClone(claim), handle });
      },
      publish: async <R>(
        proof: ProcessingQuiescence,
        callback: (c: SqlClient, ensure: () => Promise<void>) => Promise<R>,
      ): Promise<R> => {
        if (
          !confirmed ||
          registered.size !== artifactIds.length ||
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
            row.thumbnail_object_id !== (media?.thumbnail.objectId ?? null) ||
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
        for (const planned of artifactIds) {
          const current = registered.get(planned.kind);
          if (!current || current.proof) continue;
          const closure = await createPutLocalClosure(
            current.claim,
            current.handle,
            closed,
          );
          let certificate:
              ReturnType<AttachmentPutSupervision["retireUnsent"]> | undefined,
            kind: "UNSENT" | "SETTLED";
          try {
            certificate = current.handle.retireUnsent();
            if (
              !verifyUnsentProof(
                current.claim,
                planned.supervisionId,
                certificate,
                closure,
              )
            )
              return fail();
            kind = "UNSENT";
          } catch {
            await originalPutSettlement(
              current.handle,
              current.claim.manifest.locator,
            ).actual;
            if (!verifyPutLocalClosure(current.claim, current.handle, closure))
              return fail();
            kind = "SETTLED";
          }
          current.proof = { kind, closure, certificate };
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
              registered.size !== artifactIds.length ||
              !verifyProcessingQuiescence(proof, scope, owner, "SUCCESS") ||
              a.init_fingerprint !== f.fingerprint ||
              a.source_object_id !== f.source.locator.objectId ||
              a.normalized_object_id !== ids.objectId ||
              a.thumbnail_object_id !== (media?.thumbnail.objectId ?? null) ||
              a.pending_slot_held ||
              a.upload_slot_held ||
              a.lease_owner !== null ||
              planned.source.state !== "BOUND" ||
              planned.source.slot_state !== "BURNED" ||
              planned.source.retirement_purpose !== "FINALIZE_SOURCE_ORPHAN" ||
              planned.source.executing_operation_key !== h.operationKey ||
              planned.normalized.state !== "AVAILABLE" ||
              (media && planned.thumbnail.state !== "AVAILABLE")
            )
              return fail();
            const source = await object(c, f.source.locator.objectId),
              normalized = await object(c, ids.objectId),
              current = registered.get("normalized")!,
              observed = originalPutReceipt(current.handle),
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
              normalized.sha256 !== current.claim.manifest.sha256 ||
              Number(normalized.byte_count) !==
                current.claim.manifest.sizeBytes ||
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
            for (const derivative of artifactIds) {
              const r = registered.get(derivative.kind)!,
                o = await object(c, derivative.objectId),
                receipt = originalPutReceipt(r.handle);
              if (
                !o ||
                o.attempt_id !== derivative.attemptId ||
                o.put_claim !== derivative.claimId ||
                o.put_supervision_id !== derivative.supervisionId ||
                o.sha256 !== r.claim.manifest.sha256 ||
                Number(o.byte_count) !== r.claim.manifest.sizeBytes ||
                !receipt ||
                o.etag !== receipt.version ||
                o.status !== "WRITTEN" ||
                !o.put_settled_at ||
                o.put_uncertain
              )
                return fail();
            }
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
              registered.size !== 0 ||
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
            [f.source.locator.objectId, ...artifactIds.map((a) => a.objectId)],
          );
          await ensureSource(c, "FINALIZE_FAILURE");
          for (const derivative of artifactIds) {
            const current = registered.get(derivative.kind);
            const o = await object(c, derivative.objectId);
            if (o) {
              if (
                !current?.proof ||
                o.put_claim !== derivative.claimId ||
                o.put_supervision_id !== derivative.supervisionId ||
                o.attempt_id !== derivative.attemptId ||
                o.sha256 !== current.claim.manifest.sha256 ||
                Number(o.byte_count) !== current.claim.manifest.sizeBytes
              )
                return fail();
              const rp = current.proof;
              const ensure = {
                ensure: async (
                  client: SqlClient,
                  attachmentId: string,
                  objectId: string,
                  reason: "REJECTED" | "LATE_WRITE",
                ) => {
                  if (
                    client !== c ||
                    attachmentId !== h.attachmentId ||
                    objectId !== derivative.objectId
                  )
                    return fail();
                  const current = await object(c, derivative.objectId);
                  const row = (
                    await c.query(
                      "SELECT version FROM attachments WHERE id=$1 FOR UPDATE",
                      [h.attachmentId],
                    )
                  ).rows[0];
                  await ensureControlledCleanupJob(
                    c,
                    planned[derivative.kind],
                    {
                      operationKey: h.operationKey,
                      owner: ids.processingOwner,
                      proof: rp.kind,
                      purpose: "FINALIZE_FAILURE",
                      attachmentVersion: Number(row.version),
                      objectVersion: Number(current.object_version),
                      sha256: current.sha256,
                      bytes: Number(current.byte_count),
                      reason,
                    },
                  );
                },
              };
              const ledger = new AttachmentObjectLedger(),
                receipt = originalPutReceipt(current.handle);
              if (rp.kind === "UNSENT")
                await ledger.abandonUnsent(
                  c,
                  current.claim,
                  rp.certificate!,
                  rp.closure,
                  ensure,
                );
              else if (receipt)
                await ledger.recordPutResult(c, current.claim, receipt, ensure);
              await ensure.ensure(
                c,
                h.attachmentId,
                derivative.objectId,
                receipt ? "LATE_WRITE" : "REJECTED",
              );
            }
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
      const result = await work(access as A);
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

/** Compatibility facade; all existing TEXT construction and context contracts remain unchanged. */
export class ControlledTextFinalizations extends ControlledFinalizationContinuation<ControlledTextFinalizationContext> {
  constructor(
    pool: SqlPool,
    source: ControlledSourceUploads,
    original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
  ) {
    super(pool, source, original);
  }
}
/** Configured IMAGE facade; no raw format switch or caller-supplied tuple grant. */
export class ControlledImageFinalizations extends ControlledFinalizationContinuation<
  ControlledImageFinalizationContext,
  ImageFinalizationAccess
> {
  constructor(
    pool: SqlPool,
    declarations: PinnedDeclarations,
    lowered: LoweredRequestPlan,
    processor: ImageProcessor,
    source: ControlledSourceUploads,
    original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
  ) {
    super(
      pool,
      source,
      original,
      resolveImageFinalizationProfiles(declarations, lowered, processor),
    );
  }
}

/** Configured VIDEO facade; resolved full tuple and artifact plan select the format. */
export class ControlledVideoFinalizations extends ControlledFinalizationContinuation<ControlledVideoFinalizationContext, VideoFinalizationAccess> {
  constructor(pool: SqlPool, declarations: PinnedDeclarations, lowered: LoweredRequestPlan, processor: ControlledVideoProcessor, source: ControlledSourceUploads, original: (h: BoundOperation) => { handle: MatchedBoundOperation; active: ControlledActiveRun }) {
    super(pool, source, original, resolveVideoFinalizationProfiles(declarations, lowered, processor));
  }
}
