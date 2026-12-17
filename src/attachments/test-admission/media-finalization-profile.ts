import {diagnosticDeploymentProfile} from './diagnostic-runtime-identity';
import { isDeepStrictEqual } from "node:util";
import type { PinnedDeclarations } from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
import type {
  RequestCandidate,
  SourceCleanupPreparation,
  NormalizedCleanupPreparation,
  ThumbnailCleanupPreparation,
} from "./run-ledger";
import type { ControlTuple } from "./activation-control";
type Frozen<T> = T extends object
  ? { readonly [K in keyof T]: Frozen<T[K]> }
  : T;
export interface MediaFinalizationArtifactProfile {
  readonly objectId: string;
  readonly attemptId: string;
  readonly claimId: string;
  readonly supervisionId: string;
  readonly cleanup: Frozen<
    NormalizedCleanupPreparation | ThumbnailCleanupPreparation
  >;
}
export type MediaFinalizationFormat = "IMAGE" | "VIDEO";
export interface MediaFinalizationProfile<F extends MediaFinalizationFormat> {
  readonly format: F;
  readonly operationKey: string;
  readonly policyKey: string;
  readonly policyAttemptKey: string;
  readonly attachmentId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly initiationFingerprint: string;
  readonly candidate: Readonly<RequestCandidate>;
  readonly requestAttemptKeys: readonly string[];
  readonly processingOwner: string;
  readonly attemptId: string;
  readonly source: Readonly<{
    objectId: string;
    attemptId: string;
    claimId: string;
    supervisionId: string;
    sha256: string;
    sizeBytes: number;
    creatorOperationKey: string;
  }>;
  readonly sourceCleanup: Frozen<SourceCleanupPreparation>;
  readonly normalized: MediaFinalizationArtifactProfile;
  readonly thumbnail: MediaFinalizationArtifactProfile;
}
export interface ResolvedMediaFinalizationData<F extends MediaFinalizationFormat> {
  readonly anchor: Readonly<Omit<ControlTuple, "bootId">>;
  readonly entries: readonly MediaFinalizationProfile<F>[];
}
const fail = (): never => {
  throw Error("TEST_ADMISSION_MEDIA_PROFILE");
};
/** Bounded plain own-DATA snapshot. Accessors are rejected, never evaluated. */
export function snapshotFinalizationData<T>(input: T): T {
  let nodes = 0;
  const ancestors = new Set<object>();
  function visit(value: unknown, depth: number): unknown {
    if (++nodes > 100000 || depth > 32) return fail();
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") {
      if (value.length > 65536) return fail();
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return fail();
      return value;
    }
    if (!value || typeof value !== "object" || ancestors.has(value))
      return fail();
    const array = Array.isArray(value);
    if (
      ![array ? Array.prototype : Object.prototype, null].includes(
        Object.getPrototypeOf(value),
      )
    )
      return fail();
    const keys = Reflect.ownKeys(value);
    if (keys.length > 1024) return fail();
    ancestors.add(value);
    try {
      if (array) {
        const length = Object.getOwnPropertyDescriptor(value, "length");
        if (
          !length ||
          !("value" in length) ||
          !Number.isSafeInteger(length.value) ||
          length.value < 0 ||
          length.value > 1024 ||
          keys.length !== length.value + 1
        )
          return fail();
        const out: unknown[] = [];
        for (let i = 0; i < length.value; i++) {
          const d = Object.getOwnPropertyDescriptor(value, String(i));
          if (!d || !d.enumerable || !("value" in d)) return fail();
          out.push(visit(d.value, depth + 1));
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const key of keys) {
        if (typeof key !== "string" || key === "__proto__") return fail();
        const d = Object.getOwnPropertyDescriptor(value, key);
        if (!d || !d.enumerable || !("value" in d)) return fail();
        Object.defineProperty(out, key, {
          value: visit(d.value, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  return visit(input, 0) as T;
}
function freeze<T>(data: T): Frozen<T> {
  if (data && typeof data === "object") {
    for (const value of Object.values(data)) freeze(value);
    Object.freeze(data);
  }
  return data as Frozen<T>;
}
const one = <T>(values: readonly T[]): T =>
  values.length === 1 ? values[0] : fail();
/** Pure configured correlation only. Typed declarations remain a trusted validation
 * boundary; no boot, custody, ACL, SQL freshness, native or provider authority. */
export function resolveMediaFinalizationData<F extends MediaFinalizationFormat>(
  declarations: PinnedDeclarations,
  lowered: LoweredRequestPlan,
  format: F,
): ResolvedMediaFinalizationData<F> {
  try {
    const d = snapshotFinalizationData(declarations),
      p = snapshotFinalizationData(lowered);
    if (format !== "IMAGE" && format !== "VIDEO") return fail();
    const expected = lowerPinnedRequestPlan(d);
    if (!isDeepStrictEqual(p, snapshotFinalizationData(expected))) return fail();
    const anchor = freeze({
      runId: d.envelope.runId,
      activationId: d.envelope.activationId,
      sourceSha: d.sourceSha,
      manifestSha256: d.manifestSha256,
      service: diagnosticDeploymentProfile(d.deploymentId).service,
      branch: "dev",
      deploymentId: d.deploymentId,
      notBefore: d.envelope.notBefore,
      expiresAt: d.envelope.expiresAt,
    });
    const entries: MediaFinalizationProfile<F>[] = [];
    for (const policy of p.policies) {
      const producers = policy.instances.filter(
        (i) =>
          i.finalizationMode === "PRODUCER" &&
          p.prepared.bindings!.operations.some(
            (o) => o.key === i.instanceKey && o.finalizationFormat === format,
          ),
      );
      if (producers.length === 0) continue;
      const producer = one(producers),
        op = one(
          p.prepared.bindings!.operations.filter(
            (o) => o.key === producer.instanceKey,
          ),
        ),
        declaration = one(
          d.operations.filter((o) => o.key === policy.policyKey),
        ),
        fixture = one(
          d.inventory.attachments.filter((a) => a.id === op.attachmentId),
        );
      if (
        declaration.kind !== "FINALIZE" ||
        declaration.principal.kind !== "ACTOR" ||
        fixture.initiation.format !== format ||
        declaration.attachmentId !== fixture.id ||
        declaration.principal.actorId !== fixture.ownerId ||
        op.policyKey !== declaration.key ||
        op.policyAttemptKey !== producer.policyAttemptKey ||
        op.finalizationFormat !== format ||
        op.finalizationMode !== "PRODUCER" ||
        op.processingAttempts !== 1 ||
        op.ingressBytes !== 0 ||
        op.egressBytes !== 0
      )
        return fail();
      const principal = declaration.principal,
        actor = one(
          d.inventory.actors.filter((a) => a.id === principal.actorId),
        );
      if (!actor.sessionIds.includes(principal.sessionId)) return fail();
      const candidate = one(
        p.prepared.requests!.candidates.filter(
          (c) => c.key === policy.candidateKey,
        ),
      );
      if (
        candidate.method !== "POST" ||
        candidate.authClass !== "AUTH" ||
        candidate.path !== "/api/v1/attachments/" + fixture.id + "/finalize" ||
        candidate.ingressBytes !== 0 ||
        candidate.egressBytes !== 0
      )
        return fail();
      const requestAttemptKeys = p.prepared
        .bindings!.edges.filter((e) => e.operationKey === op.key)
        .map((e) => e.attemptKey);
      if (
        requestAttemptKeys.length < 1 ||
        new Set(requestAttemptKeys).size !== requestAttemptKeys.length ||
        requestAttemptKeys.some(
          (k) =>
            !p.prepared.requests!.attempts.some(
              (a) => a.key === k && a.candidateKey === candidate.key,
            ),
        )
      )
        return fail();
      const slots = op.slotKeys.map((k) =>
          one(p.prepared.slots.filter((s) => s.key === k)),
        ),
        roles = [
          "PROCESSING_OWNER",
          "DERIVATIVE_ATTEMPT",
          "NORMALIZED_OBJECT",
          "THUMBNAIL_OBJECT",
          "PUT_CLAIM",
          "PUT_SUPERVISION",
        ];
      if (
        slots.length !== 8 ||
        new Set(slots.map((s) => s.id)).size !== 8 ||
        slots.some(
          (s) => s.operationKey !== op.key || s.attachmentId !== fixture.id,
        ) ||
        roles.some(
          (r) =>
            slots.filter((s) => s.role === r).length !==
            (["PUT_CLAIM", "PUT_SUPERVISION"].includes(r) ? 2 : 1),
        )
      )
        return fail();
      const processingOwner = one(
          slots.filter((s) => s.role === "PROCESSING_OWNER"),
        ).id,
        attemptId = one(
          slots.filter((s) => s.role === "DERIVATIVE_ATTEMPT"),
        ).id;
      const normalized = one(
          d.objectIdentities.filter(
            (o) =>
              o.variant === "normalized" &&
              o.operationKey === declaration.key &&
              o.attachmentId === fixture.id,
          ),
        ),
        thumbnail = one(
          d.objectIdentities.filter(
            (o) =>
              o.variant === "thumbnail" &&
              o.operationKey === declaration.key &&
              o.attachmentId === fixture.id,
          ),
        );
      const sourceCleanup = one(
        (p.prepared.internalCleanup ?? []).filter(
          (e): e is SourceCleanupPreparation =>
            "kind" in e &&
            e.kind === "SOURCE" &&
            e.retirementOperationKey === op.key &&
            e.attachmentId === fixture.id,
        ),
      );
      const sourceTuple = one(
          d.objectIdentities.filter(
            (o) =>
              o.variant === "source" &&
              o.attachmentId === fixture.id &&
              o.objectId === sourceCleanup.objectId,
          ),
        ),
        sourceDeclaration = one(
          d.operations.filter((o) => o.key === sourceTuple.operationKey),
        ),
        sourcePolicy = one(
          p.policies.filter((o) => o.policyKey === sourceTuple.operationKey),
        ),
        sourceInstance = one(
          sourcePolicy.instances.filter(
            (i) =>
              i.sourceUploadMode === "CREATE_SOURCE" ||
              (i.sourceUploadMode === undefined &&
                sourcePolicy.instances.length === 1),
          ),
        ),
        sourceOperation = one(
          p.prepared.bindings!.operations.filter(
            (o) => o.key === sourceInstance.instanceKey,
          ),
        );
      if (
        sourceDeclaration.kind !== "UPLOAD" ||
        sourceDeclaration.case !== "COMPLETE" ||
        sourceDeclaration.principal.kind !== "ACTOR" ||
        sourceDeclaration.principal.actorId !== fixture.ownerId ||
        sourceDeclaration.inputSha256 !== fixture.sourceSha256 ||
        sourceDeclaration.contentLength !== fixture.initiation.bytes ||
        sourceCleanup.creatorOperationKey !== sourceOperation.key ||
        sourceOperation.slotKeys.length !== 5 ||
        sourceOperation.processingAttempts !== 0 ||
        sourceCleanup.attemptId !== sourceTuple.attemptId ||
        sourceCleanup.claimId !== sourceTuple.putClaimId ||
        sourceCleanup.supervisionId !== sourceTuple.supervisionId ||
        sourceCleanup.sha256 !== fixture.sourceSha256 ||
        sourceCleanup.byteCount !== fixture.initiation.bytes
      )
        return fail();
      const artifact = (
        tuple: typeof normalized,
        kind: "normalized" | "thumbnail",
      ): MediaFinalizationArtifactProfile => {
        if (
          tuple.attemptId !== attemptId ||
          !slots.some(
            (s) =>
              s.role ===
                (kind === "normalized"
                  ? "NORMALIZED_OBJECT"
                  : "THUMBNAIL_OBJECT") && s.id === tuple.objectId,
          ) ||
          !slots.some(
            (s) => s.role === "PUT_CLAIM" && s.id === tuple.putClaimId,
          ) ||
          !slots.some(
            (s) => s.role === "PUT_SUPERVISION" && s.id === tuple.supervisionId,
          )
        )
          return fail();
        const cleanup = one(
          (p.prepared.internalCleanup ?? []).filter(
            (
              e,
            ): e is
              NormalizedCleanupPreparation | ThumbnailCleanupPreparation =>
              "kind" in e &&
              e.kind === (kind === "normalized" ? "NORMALIZED" : "THUMBNAIL") &&
              e.creatorOperationKey === op.key &&
              e.attachmentId === fixture.id,
          ),
        );
        if (
          cleanup.format !== format ||
          cleanup.objectId !== tuple.objectId ||
          cleanup.attemptId !== tuple.attemptId ||
          cleanup.claimId !== tuple.putClaimId ||
          cleanup.supervisionId !== tuple.supervisionId
        )
          return fail();
        return {
          objectId: tuple.objectId,
          attemptId: tuple.attemptId,
          claimId: tuple.putClaimId,
          supervisionId: tuple.supervisionId,
          cleanup,
        };
      };
      const entry = freeze({
        format,
        operationKey: op.key,
        policyKey: policy.policyKey,
        policyAttemptKey: producer.policyAttemptKey,
        attachmentId: fixture.id,
        actorId: principal.actorId,
        sessionId: principal.sessionId,
        initiationFingerprint: fixture.initiation.fingerprint,
        candidate,
        requestAttemptKeys,
        processingOwner,
        attemptId,
        normalized: artifact(normalized, "normalized"),
        thumbnail: artifact(thumbnail, "thumbnail"),
        sourceCleanup,
        source: {
          objectId: sourceTuple.objectId,
          attemptId: sourceTuple.attemptId,
          claimId: sourceTuple.putClaimId,
          supervisionId: sourceTuple.supervisionId,
          sha256: fixture.sourceSha256,
          sizeBytes: fixture.initiation.bytes,
          creatorOperationKey: sourceOperation.key,
        },
      });
      entries.push(entry as MediaFinalizationProfile<F>);
    }
    if (entries.length < 1 || entries.length > (format === "VIDEO" ? 1 : 4)) return fail();
    return Object.freeze({
      anchor,
      entries: Object.freeze(entries),
    });
  } catch {
    return fail();
  }
}
