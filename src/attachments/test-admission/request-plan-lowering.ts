import { DIAGNOSTIC_JSON_INGRESS_CAP } from "./diagnostic-ingress-policy";
import type { StructuralPinnedDeclarations } from "./pinned-declarations";
import type {
  PreparedRun,
  BindingOperation,
  BindingEdge,
  RunSlot,
  CanonicalCleanupPreparation,
} from "./run-ledger";
import { RUN_LIMITS } from "./run-ledger-schema";
import {
  compileCoarseRequestPlan,
  type CoarseRequestPlan,
} from "./coarse-request-plan";
export interface LoweredPolicy {
  readonly policyKey: string;
  readonly candidateKey: string;
  readonly instances: readonly {
    readonly instanceKey: string;
    readonly policyAttemptKey: string;
    readonly initiationMode?: "CREATE_ALLOWED" | "REPLAY_ONLY";
    /** Declared correlation only; zero slots do not confer STATUS authority. */
    readonly sourceUploadMode?: "CREATE_SOURCE" | "COMPLETED_REPLAY";
    readonly finalizationFormat?: "IMAGE" | "VIDEO";
    readonly finalizationMode?: "PRODUCER" | "STATUS_ONLY";
  }[];
}
export interface LoweredRequestPlan {
  prepared: PreparedRun;
  coarse: CoarseRequestPlan;
  policies: readonly LoweredPolicy[];
}
const fail = (): never => {
  throw Error("TEST_ADMISSION_REQUEST_LOWERING");
};
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Consistency lowering from one trusted pinned declaration snapshot only.
 * Preserves literal identity and declared UUIDs. Complete Cartesian compatibility
 * is capped at the existing140edges; allocating retries lack distinct ownership
 * in the current schema and are rejected. No UUID generation, role-cardinality
 * completion, provider ownership, matcher, activation or executable-manifest grant.
 * Original object creator policy keys remain unchanged in pinned declarations. */
export function lowerPinnedRequestPlan(
  declarations: StructuralPinnedDeclarations,
): LoweredRequestPlan {
  try {
    const coarse = compileCoarseRequestPlan(
      declarations.catalogue,
      declarations.envelope,
    );
    const operations: BindingOperation[] = [],
      edges: BindingEdge[] = [],
      slots: RunSlot[] = [],
      policies: LoweredPolicy[] = [];
    const transferred = new Set<string>(),
      seenPolicies = new Set<string>();
    const sourceSlots = new Map(
      declarations.allocations.slots.map((s) => [s.key, s]),
    );
    if (
      sourceSlots.size !== declarations.allocations.slots.length ||
      sourceSlots.size < 1 ||
      sourceSlots.size > 256
    )
      return fail();
    for (const policy of [...declarations.operations].sort((a, b) =>
      compare(a.key, b.key),
    )) {
      if (
        (["INITIATE", "PATCH_METADATA"].includes(policy.kind) &&
          policy.charges.ingressBytes < DIAGNOSTIC_JSON_INGRESS_CAP) ||
        seenPolicies.has(policy.key) ||
        policy.attemptKeys.length < 1 ||
        policy.attemptKeys.length > 140 ||
        (policy.slotKeys.length > 0 &&
          policy.attemptKeys.length !== 1 &&
          !(
            (["INITIATE","UPLOAD"].includes(policy.kind) &&
              "creatorAttemptKey" in policy && policy.creatorAttemptKey !== undefined) ||
            (policy.kind === "FINALIZE" &&
              policy.producerAttemptKey !== undefined)
          ))
      )
        return fail();
      if (policy.kind === "INITIATE") {
        if (
          policy.creatorAttemptKey !== undefined &&
          !policy.attemptKeys.includes(policy.creatorAttemptKey)
        )
          return fail();
        const slot =
          policy.slotKeys.length === 1
            ? sourceSlots.get(policy.slotKeys[0])
            : undefined;
        if (
          !slot ||
          slot.role !== "ATTACHMENT" ||
          slot.id !== policy.attachmentId ||
          slot.attachmentId !== policy.attachmentId ||
          slot.operationKey !== policy.key
        )
          return fail();
      }
      seenPolicies.add(policy.key);
      const groups = coarse.candidates.filter((c) =>
        c.policyKeys.includes(policy.key),
      );
      if (groups.length !== 1) return fail();
      // Legacy single IMAGE/VIDEO declarations remain inert unless a controlled family
      // or linked cleanup declaration explicitly selects the complete profile.
      const declaredFormat = declarations.inventory.attachments.find(a => a.id === policy.attachmentId)?.initiation.format,mediaFormat=declaredFormat==='VIDEO'?'VIDEO' as const:'IMAGE' as const;
      const media = policy.kind === 'FINALIZE' &&
        ['IMAGE','VIDEO'].includes(declaredFormat ?? '') && (
          policy.producerAttemptKey !== undefined ||
          (declarations.internalCleanup ?? []).some(e => e.retirementOperationKey === policy.key) ||
          (declarations.normalizedCleanup ?? []).some(e => e.creatorOperationKey === policy.key) ||
          (declarations.thumbnailCleanup ?? []).some(e => e.creatorOperationKey === policy.key)
        );
      if (media) {
        const sources = (declarations.internalCleanup ?? []).filter(e => e.retirementOperationKey === policy.key && e.attachmentId === policy.attachmentId),
          normal = (declarations.normalizedCleanup ?? []).filter(e => e.creatorOperationKey === policy.key && e.attachmentId === policy.attachmentId),
          thumb = (declarations.thumbnailCleanup ?? []).filter(e => e.creatorOperationKey === policy.key && e.attachmentId === policy.attachmentId),
          mapped = policy.slotKeys.map(k => sourceSlots.get(k)),
          roles = ['PROCESSING_OWNER', 'DERIVATIVE_ATTEMPT', 'NORMALIZED_OBJECT', 'THUMBNAIL_OBJECT', 'PUT_CLAIM', 'PUT_SUPERVISION'];
        if (sources.length !== 1 || normal.length !== 1 || thumb.length !== 1 ||
          mapped.length !== 8 || mapped.some(s => !s) ||
          roles.some(role => mapped.filter(s => s!.role === role).length !== (['PUT_CLAIM', 'PUT_SUPERVISION'].includes(role) ? 2 : 1))) return fail();
      }
      const candidateKey = groups[0].candidateKey;
      const creator =
        (policy.kind === "INITIATE" || policy.kind === "UPLOAD")
          ? (policy.creatorAttemptKey ?? (policy.kind === "INITIATE" ? policy.attemptKeys[0] : undefined))
          : policy.kind === "FINALIZE"
            ? (policy.producerAttemptKey ?? (media?policy.attemptKeys[0]:undefined))
            : undefined;
      const ordered = [...policy.attemptKeys].sort(compare);
      if (creator !== undefined)
        ordered.sort((a, b) =>
          a === creator ? -1 : b === creator ? 1 : compare(a, b),
        );
      const instances = ordered.map((policyAttemptKey) => {
        if (operations.length >= 140) return fail();
        const instanceKey =
          "policy-i" + String(operations.length).padStart(3, "0");
        if(policy.kind==='UPLOAD'&&policy.creatorAttemptKey!==undefined){const owners=policy.replayOwners!,mapped=policy.slotKeys.map(k=>sourceSlots.get(k)),creatorSlots=mapped.filter(s=>s&&!owners.some(r=>r.slotKey===s.key)),roles=['UPLOAD_OWNER','SOURCE_OBJECT','SOURCE_ATTEMPT','PUT_CLAIM','PUT_SUPERVISION'];if(!owners||mapped.some(s=>!s)||creatorSlots.length!==5||roles.some(r=>creatorSlots.filter(s=>s!.role===r).length!==1)||owners.some(r=>sourceSlots.get(r.slotKey)?.role!=='REPLAY_OWNER'))return fail();}
        const slotKeys = policy.kind==='UPLOAD'&&policy.creatorAttemptKey!==undefined
          ? (policyAttemptKey===creator?policy.slotKeys.filter(k=>!policy.replayOwners!.some(r=>r.slotKey===k)):[policy.replayOwners!.find(r=>r.attemptKey===policyAttemptKey)!.slotKey]).sort(compare)
          : (policy.kind === "INITIATE" ||
            (policy.kind === "FINALIZE" &&
              policy.producerAttemptKey !== undefined)) &&
          policyAttemptKey !== creator
            ? []
            : [...policy.slotKeys].sort(compare);
        for (const slotKey of slotKeys) {
          const s = sourceSlots.get(slotKey);
          if (
            !s ||
            transferred.has(slotKey) ||
            s.operationKey !== policy.key ||
            s.attachmentId !== policy.attachmentId
          )
            return fail();
          transferred.add(slotKey);
          slots.push({ ...s, operationKey: instanceKey });
        }
        const charges =
          policy.kind === "FINALIZE" &&
          policy.producerAttemptKey !== undefined &&
          policyAttemptKey !== creator
            ? policy.statusCharges!
            : policy.charges;
        operations.push({
          key: instanceKey,
          policyKey: policy.key,
          policyAttemptKey,
          attachmentId: policy.attachmentId,
          ingressBytes: charges.ingressBytes,
          egressBytes:
            charges[
              policy.principal.kind === "ANON"
                ? "anonymousEgressBytes"
                : "authenticatedEgressBytes"
            ],
          processingAttempts: charges.processingAttempts,
          slotKeys,
          ...(media?{finalizationFormat:mediaFormat}:{}),
          ...(policy.kind==='UPLOAD'&&policy.creatorAttemptKey!==undefined?{sourceUploadMode:policyAttemptKey===creator?('CREATE_SOURCE' as const):('COMPLETED_REPLAY' as const)}:{}),
          ...(policy.kind==='FINALIZE'&&(policy.producerAttemptKey!==undefined||media)?{finalizationMode:policyAttemptKey===creator?('PRODUCER' as const):('STATUS_ONLY' as const)}:{}),
        });
        return Object.freeze({
          instanceKey,
          policyAttemptKey,
          ...(policy.kind==='UPLOAD'&&policy.creatorAttemptKey!==undefined?{sourceUploadMode:policyAttemptKey===creator?('CREATE_SOURCE' as const):('COMPLETED_REPLAY' as const)}:{}),
          ...(policy.kind === "FINALIZE"
            ? {
                finalizationMode:
                  policy.producerAttemptKey === undefined ||
                  policyAttemptKey === creator
                    ? ("PRODUCER" as const)
                    : ("STATUS_ONLY" as const),
              }
            : {}),
          ...(policy.kind === "INITIATE"
            ? {
                initiationMode:
                  policyAttemptKey === creator
                    ? ("CREATE_ALLOWED" as const)
                    : ("REPLAY_ONLY" as const),
              }
            : {}),
        });
      });
      policies.push(
        Object.freeze({
          policyKey: policy.key,
          candidateKey,
          instances: Object.freeze(instances),
        }),
      );
    }
    const internalCleanup: CanonicalCleanupPreparation[] = [];
    for (const entry of declarations.internalCleanup ?? []) {
      const policy = policies.find(
          (p) => p.policyKey === entry.sourceOperationKey,
        ),
        source = declarations.objectIdentities.find(
          (o) =>
            o.operationKey === entry.sourceOperationKey &&
            o.variant === "source" &&
            o.attachmentId === entry.attachmentId,
        ),
        fixture = declarations.inventory.attachments.find(
          (a) => a.id === entry.attachmentId,
        ),
        slot = sourceSlots.get(entry.jobSlotKey);
      if (
        !policy ||
        policy.instances.filter(i=>i.sourceUploadMode==='CREATE_SOURCE'||i.sourceUploadMode===undefined).length !== 1 ||
        !source ||
        source.objectId !== entry.objectId ||
        !fixture ||
        !slot ||
        slot.role !== "CLEANUP_JOB" ||
        slot.operationKey !== entry.key ||
        slot.attachmentId !== entry.attachmentId ||
        transferred.has(slot.key)
      )
        return fail();
      const operation = operations.find(
          (o) => o.key === policy.instances.find(i=>i.sourceUploadMode==='CREATE_SOURCE'||i.sourceUploadMode===undefined)!.instanceKey,
        )!,
        mapped = slots.filter((s) => s.operationKey === operation.key),
        roles = [
          "UPLOAD_OWNER",
          "SOURCE_OBJECT",
          "SOURCE_ATTEMPT",
          "PUT_CLAIM",
          "PUT_SUPERVISION",
        ];
      if (
        mapped.length !== 5 ||
        roles.some(
          (role) => mapped.filter((s) => s.role === role).length !== 1,
        ) ||
        mapped.find((s) => s.role === "SOURCE_OBJECT")?.id !==
          source.objectId ||
        mapped.find((s) => s.role === "SOURCE_ATTEMPT")?.id !==
          source.attemptId ||
        mapped.find((s) => s.role === "PUT_CLAIM")?.id !== source.putClaimId ||
        mapped.find((s) => s.role === "PUT_SUPERVISION")?.id !==
          source.supervisionId
      )
        return fail();
      transferred.add(slot.key);
      slots.push({ ...slot });
      internalCleanup.push({
        kind: "SOURCE",
        key: entry.key,
        attachmentId: entry.attachmentId,
        objectId: entry.objectId,
        jobSlotKey: entry.jobSlotKey,
        creatorOperationKey: operation.key,
        ...(entry.retirementOperationKey
          ? {
              retirementOperationKey: (() => {
                const target = policies.find(
                  (p) => p.policyKey === entry.retirementOperationKey,
                );
                const producers = target?.instances.filter(
                  (i) => i.finalizationMode === "PRODUCER",
                );
                if (!producers || producers.length !== 1) return fail();
                return producers[0].instanceKey;
              })(),
            }
          : {}),
        attemptId: source.attemptId,
        claimId: source.putClaimId,
        supervisionId: source.supervisionId,
        sha256: fixture.sourceSha256,
        byteCount: fixture.initiation.bytes,
      });
    }
    for (const entry of [...(declarations.normalizedCleanup??[]),...(declarations.thumbnailCleanup??[])]) {
      const thumbnail=(declarations.thumbnailCleanup??[]).includes(entry),declaredFormat=declarations.inventory.attachments.find(a=>a.id===entry.attachmentId)?.initiation.format,media=declaredFormat==='IMAGE'||declaredFormat==='VIDEO',mediaFormat=declaredFormat==='VIDEO'?'VIDEO' as const:'IMAGE' as const;
      const policy = policies.find(
          (p) => p.policyKey === entry.creatorOperationKey,
        ),
        object = declarations.objectIdentities.find(
          (o) =>
            o.operationKey === entry.creatorOperationKey &&
            o.variant === (thumbnail?"thumbnail":"normalized") &&
            o.attachmentId === entry.attachmentId,
        ),
        slot = sourceSlots.get(entry.jobSlotKey),
        producer = policy?.instances.filter(
          (i) => i.finalizationMode === "PRODUCER",
        );
      if (
        !policy ||
        !producer ||
        producer.length !== 1 ||
        !object ||
        object.objectId !== entry.objectId ||
        !slot ||
        slot.role !== "CLEANUP_JOB" ||
        slot.operationKey !== entry.key ||
        slot.attachmentId !== entry.attachmentId ||
        transferred.has(slot.key)
      )
        return fail();
      const operation = operations.find(
          (o) => o.key === producer[0].instanceKey,
        )!,
        mapped = slots.filter((s) => s.operationKey === operation.key),
        roles = [
          "PROCESSING_OWNER",
          "DERIVATIVE_ATTEMPT",
          "NORMALIZED_OBJECT",
          "PUT_CLAIM",
          "PUT_SUPERVISION",
        ];
      if (
        mapped.length !== (media?8:5) ||
        roles.some((r) => mapped.filter((s) => s.role === r).length !== (media&&["PUT_CLAIM","PUT_SUPERVISION"].includes(r)?2:1)) ||
        (media && mapped.filter(s=>s.role==='THUMBNAIL_OBJECT').length!==1) ||
        mapped.find((s) => s.role === (thumbnail?"THUMBNAIL_OBJECT":"NORMALIZED_OBJECT"))?.id !==
          object.objectId ||
        mapped.find((s) => s.role === "DERIVATIVE_ATTEMPT")?.id !==
          object.attemptId ||
        !mapped.some((s) => s.role === "PUT_CLAIM"&&s.id===object.putClaimId) ||
        !mapped.some((s) => s.role === "PUT_SUPERVISION"&&s.id===object.supervisionId)
      )
        return fail();
      transferred.add(slot.key);
      slots.push({ ...slot });
      internalCleanup.push({
        ...(thumbnail ? {kind:"THUMBNAIL" as const,format:mediaFormat} : {kind:"NORMALIZED" as const,format:media?mediaFormat:("TEXT" as const)}),
        key: entry.key,
        creatorOperationKey: operation.key,
        attachmentId: entry.attachmentId,
        objectId: entry.objectId,
        attemptId: object.attemptId,
        claimId: object.putClaimId,
        supervisionId: object.supervisionId,
        jobSlotKey: entry.jobSlotKey,
      });
    }
    if (
      transferred.size !== sourceSlots.size ||
      coarse.candidates.some((c) =>
        c.policyKeys.some((k) => !seenPolicies.has(k)),
      )
    )
      return fail();
    for (const group of coarse.candidates) {
      const attempts = coarse.requests.attempts.filter(
        (a) => a.candidateKey === group.candidateKey,
      );
      const instances = policies
        .filter((p) => p.candidateKey === group.candidateKey)
        .flatMap((p) => p.instances);
      if (
        attempts.length !== group.attemptCount ||
        instances.length !== group.attemptCount ||
        edges.length + attempts.length * instances.length > 140
      )
        return fail();
      for (const a of attempts)
        for (const i of instances)
          edges.push({ attemptKey: a.key, operationKey: i.instanceKey });
    }
    if (operations.length < 1 || edges.length < 1) return fail();
    const limits = Object.fromEntries(
      Object.keys(RUN_LIMITS).map((k) => {
        const axis = k as keyof typeof RUN_LIMITS,
          value = declarations.envelope.budgets[axis];
        if (
          !Number.isSafeInteger(value) ||
          value < 1 ||
          value > RUN_LIMITS[axis]
        )
          return fail();
        return [axis, value];
      }),
    ) as PreparedRun["limits"];
    const maxByAttempt = new Map<string, number>();
    for (const edge of edges) {
      const operation = operations.find((o) => o.key === edge.operationKey)!;
      maxByAttempt.set(
        edge.attemptKey,
        Math.max(
          maxByAttempt.get(edge.attemptKey) ?? 0,
          operation.processingAttempts,
        ),
      );
    }
    if (
      [...maxByAttempt.values()].reduce((sum, n) => sum + n, 0) >
      limits.processingAttempts
    )
      return fail();
    const prepared: PreparedRun = {
      runId: declarations.envelope.runId,
      activationId: declarations.envelope.activationId,
      sourceSha: declarations.sourceSha,
      ...(declarations.runtimeIdentity?{service:declarations.runtimeIdentity.service}:{}),
      manifestSha256: declarations.manifestSha256,
      notBefore: declarations.envelope.notBefore,
      expiresAt: declarations.envelope.expiresAt,
      limits,
      slots: slots.sort((a, b) => compare(a.key, b.key)),
      requests: coarse.requests,
      bindings: {
        operations,
        edges: edges.sort(
          (a, b) =>
            compare(a.attemptKey, b.attemptKey) ||
            compare(a.operationKey, b.operationKey),
        ),
      },
      activationControlRequired: true,
      ...(internalCleanup.length ? { internalCleanup } : {}),
    };
    return { prepared, coarse, policies: Object.freeze(policies) };
  } catch {
    return fail();
  }
}
