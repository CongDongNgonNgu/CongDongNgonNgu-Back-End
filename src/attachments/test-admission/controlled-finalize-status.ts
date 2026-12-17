import {diagnosticDeploymentProfile} from './diagnostic-runtime-identity';
import { isDeepStrictEqual } from "node:util";
import type { SqlPool, SqlClient } from "../../common/sql.port";
import { SessionFailure } from "../../auth/session/session.service";
import { AttachmentAuthorizationError } from "../authorization/attachment-authorization";
import {
  AttachmentQuotaLedger,
  AttachmentQuotaError,
} from "../attachment-quota-ledger";
import { AttachmentFinalizationError } from "../finalization/attachment-finalization-ledger";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-error";
import {
  lockAuthorizedDraft,
  readDraftStatus,
  AttachmentDraftConflict,
  type AttachmentDraftStatus,
} from "../initiation/attachment-draft-repository";
import { AttachmentValidationError } from "../validation/validation-error";
import { parseControlTuple } from "./activation-control";
import type { PinnedDeclarations } from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
import type {
  BoundOperation,
  MatchedBoundOperation,
  ControlledActiveRun,
  RequestCandidate,
} from "./run-ledger";
declare const statusContext: unique symbol;
export interface ControlledFinalizeStatusContext {
  readonly [statusContext]: true;
}
interface Entry {
  readonly format: "TEXT" | "IMAGE" | "VIDEO";
  readonly operationKey: string;
  readonly policyKey: string;
  readonly policyAttemptKey: string;
  readonly attachmentId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly candidate: Readonly<RequestCandidate>;
}
interface Facts {
  readonly originalActive: ControlledActiveRun;
  readonly entry: Entry;
  readonly active: ControlledActiveRun;
  readonly attemptKey: string;
  readonly signal: AbortSignal;
  readonly detach: () => void;
}
const fail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
/** Bounded plain own-DATA snapshot. Accessors are rejected, never evaluated. */
function snapshot<T>(input: T): T {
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

const tupleFields = [
  "runId",
  "activationId",
  "sourceSha",
  "manifestSha256",
  "service",
  "branch",
  "deploymentId",
  "notBefore",
  "expiresAt",
] as const;
function identity(
  value: unknown,
  names: readonly string[] = ["actorId", "sessionId"],
): Record<string, string> {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== names.length
  )
    return fail();
  const out: Record<string, string> = {};
  for (const key of names) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !d.enumerable || !("value" in d) || typeof d.value !== "string")
      return fail();
    out[key] = d.value;
  }
  return out;
}
const productError = (e: unknown) =>
  e instanceof AttachmentAuthorizationError ||
  e instanceof AttachmentQuotaError ||
  e instanceof AttachmentFinalizationError ||
  e instanceof AttachmentValidationError ||
  e instanceof AttachmentDraftConflict;
/** Configured only from one trusted validated pinned snapshot and its lowering.
 * Recomputing lowering checks correlation, not raw-manifest or actual boot identity.
 * Local contexts grant only this finite STATUS continuation, never producer/provider authority. */
export class ControlledFinalizeStatuses {
  private readonly entries = new Map<string, Entry>();
  private readonly issued = new WeakSet<MatchedBoundOperation>();
  private readonly owned = new WeakSet<ControlledFinalizeStatusContext>();
  private readonly contexts = new WeakMap<
    ControlledFinalizeStatusContext,
    Facts
  >();
  private readonly formats = new WeakMap<
    ControlledFinalizeStatusContext,
    "TEXT" | "IMAGE" | "VIDEO"
  >();
  private readonly anchor!: Omit<ControlledActiveRun, "mode" | "bootId">;
  private readonly quotas = new AttachmentQuotaLedger();
  constructor(
    private readonly pool: SqlPool,
    declarations: PinnedDeclarations,
    lowered: LoweredRequestPlan,
    private readonly original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
  ) {
    try {
      const d = snapshot(declarations),
        p = snapshot(lowered),
        expected = lowerPinnedRequestPlan(d);
      if (!isDeepStrictEqual(p, snapshot(expected))) return fail();
      this.anchor = Object.freeze({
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
      for (const op of d.operations) {
        if (op.kind !== "FINALIZE" || op.producerAttemptKey === undefined)
          continue;
        const family = p.policies.find((f) => f.policyKey === op.key),
          fixture = d.inventory.attachments.find(
            (a) => a.id === op.attachmentId,
          );
        if (
          op.principal.kind !== "ACTOR" ||
          (fixture?.initiation.format !== "TEXT" &&
            fixture?.initiation.format !== "IMAGE" && fixture?.initiation.format !== "VIDEO") ||
          !family ||
          family.instances.length !== op.attemptKeys.length
        )
          return fail();
        const format = fixture!.initiation.format as "TEXT" | "IMAGE" | "VIDEO";
        // Lowering proves the complete configured IMAGE graph; STATUS owns none
        // of its producer resources or source-custody facts.
        if (format !== "TEXT") {
          const producer = family.instances.filter(
            (i) => i.finalizationMode === "PRODUCER",
          );
          const operation =
            producer.length === 1
              ? p.prepared.bindings!.operations.find(
                  (o) => o.key === producer[0].instanceKey,
                )
              : undefined;
          const cleanup = p.prepared.internalCleanup ?? [];
          if (
            !operation ||
            operation.finalizationFormat !== format ||
            operation.finalizationMode !== "PRODUCER" ||
            operation.slotKeys.length !== 8 ||
            cleanup.filter(
              (e) =>
                "kind" in e &&
                e.kind === "SOURCE" &&
                e.retirementOperationKey === operation.key &&
                e.attachmentId === op.attachmentId,
            ).length !== 1 ||
            cleanup.filter(
              (e) =>
                "kind" in e &&
                e.kind === "NORMALIZED" &&
                e.format === format &&
                e.creatorOperationKey === operation.key &&
                e.attachmentId === op.attachmentId,
            ).length !== 1 ||
            cleanup.filter(
              (e) =>
                "kind" in e &&
                e.kind === "THUMBNAIL" &&
                e.format === format &&
                e.creatorOperationKey === operation.key &&
                e.attachmentId === op.attachmentId,
            ).length !== 1
          )
            return fail();
        }
        for (const instance of family.instances) {
          if (instance.finalizationMode !== "STATUS_ONLY") continue;
          const operation = p.prepared.bindings!.operations.find(
              (o) => o.key === instance.instanceKey,
            ),
            candidate = p.prepared.requests!.candidates.find(
              (c) => c.key === family.candidateKey,
            );
          if (
            !operation ||
            operation.policyKey !== op.key ||
            operation.finalizationMode !== "STATUS_ONLY" ||
            operation.finalizationFormat !==
              (format !== "TEXT" ? format : undefined) ||
            operation.policyAttemptKey !== instance.policyAttemptKey ||
            operation.attachmentId !== op.attachmentId ||
            operation.slotKeys.length !== 0 ||
            operation.processingAttempts !== 0 ||
            operation.ingressBytes !== 0 ||
            operation.egressBytes !== 0 ||
            !candidate ||
            candidate.method !== "POST" ||
            candidate.path !==
              "/api/v1/attachments/" + op.attachmentId + "/finalize" ||
            candidate.authClass !== "AUTH" ||
            candidate.ingressBytes !== 0 ||
            candidate.egressBytes !== 0
          )
            return fail();
          this.entries.set(
            instance.instanceKey,
            Object.freeze({
              format,
              operationKey: instance.instanceKey,
              policyKey: op.key,
              policyAttemptKey: instance.policyAttemptKey,
              attachmentId: op.attachmentId,
              actorId: op.principal.actorId,
              sessionId: op.principal.sessionId,
              candidate: Object.freeze({ ...candidate }),
            }),
          );
        }
      }
    } catch {
      return fail();
    }
  }
  /** Local identity dispatch only. A consumed/aborted original still belongs here and fails run. */
  owns(context: unknown): context is ControlledFinalizeStatusContext {
    return (
      !!context &&
      typeof context === "object" &&
      this.owned.has(context as ControlledFinalizeStatusContext)
    );
  }
  /** Read-only original-context correlation, including consumed originals.
   * Format is never accepted from a request or a copied context. */
  format(context: ControlledFinalizeStatusContext): "TEXT" | "IMAGE" | "VIDEO" {
    const format = this.formats.get(context);
    return format ?? fail();
  }
  issue(
    input: BoundOperation,
    value: { actorId: string; sessionId: string },
    signal: AbortSignal,
  ): ControlledFinalizeStatusContext {
    try {
      const { handle: h, active } = this.original(input);
      if (this.issued.has(h)) return fail();
      this.issued.add(h);
      const expected = identity(value),
        entry = this.entries.get(h.operationKey),
        tuple = parseControlTuple({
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
      if (
        active.mode !== "CONTROLLED" ||
        tupleFields.some((k) => tuple[k] !== this.anchor[k]) ||
        !(signal instanceof AbortSignal) ||
        signal.aborted ||
        !entry ||
        expected.actorId !== entry.actorId ||
        expected.sessionId !== entry.sessionId ||
        h.runId !== tuple.runId ||
        h.attachmentId !== entry.attachmentId ||
        h.policyKey !== entry.policyKey ||
        h.policyAttemptKey !== entry.policyAttemptKey ||
        h.candidateKey !== entry.candidate.key ||
        h.slots.length !== 0 ||
        !isDeepStrictEqual(h.candidate, entry.candidate)
      )
        return fail();
      const ctx = Object.freeze({}) as ControlledFinalizeStatusContext,
        stop = () => this.contexts.delete(ctx);
      signal.addEventListener("abort", stop, { once: true });
      this.owned.add(ctx);
      this.formats.set(ctx, entry.format);
      this.contexts.set(
        ctx,
        Object.freeze({
          entry,
          originalActive: active,
          active: Object.freeze({ ...tuple, mode: "CONTROLLED" as const }),
          attemptKey: h.attemptKey,
          signal,
          detach: () => signal.removeEventListener("abort", stop),
        }),
      );
      return ctx;
    } catch {
      return fail();
    }
  }
  /** Unused local context metadata only; historical owns is deliberately separate. */
  inspectDiagnosticContext(context: unknown, active: ControlledActiveRun) {
    const f = this.contexts.get(context as ControlledFinalizeStatusContext);
    if (!f || f.originalActive !== active || f.signal.aborted) return fail();
    return Object.freeze({
      attachmentId: f.entry.attachmentId,
      policyKey: f.entry.policyKey,
      policyAttemptKey: f.entry.policyAttemptKey,
      mode: "STATUS_ONLY" as const,
      actorId: f.entry.actorId,
      sessionId: f.entry.sessionId,
      format: f.entry.format,
    });
  }
  async run(
    context: ControlledFinalizeStatusContext,
    request: { actorId: string; attachmentId: string },
    refreshNative: () => Promise<void>,
    requestSignal?: AbortSignal,
  ): Promise<AttachmentDraftStatus> {
    const f = this.contexts.get(context);
    this.contexts.delete(context);
    f?.detach();
    if (
      !f ||
      typeof refreshNative !== "function" ||
      (requestSignal !== undefined && !(requestSignal instanceof AbortSignal))
    )
      return fail();
    const expected = identity(request, ["actorId", "attachmentId"]);
    if (
      expected.actorId !== f.entry.actorId ||
      expected.attachmentId !== f.entry.attachmentId
    )
      return fail();
    const signal = requestSignal
      ? AbortSignal.any([f.signal, requestSignal])
      : f.signal;
    let deadline = Infinity;
    const check = () => {
      if (signal.aborted || performance.now() >= deadline) return fail();
    };
    const refresh = async () => {
      check();
      try {
        await refreshNative();
      } catch (e) {
        if (e instanceof SessionFailure) throw e;
        return fail();
      }
      check();
    };
    const stage = async <T>(
      work: (c: SqlClient) => Promise<T>,
    ): Promise<T> => {
      check();
      let c: SqlClient | undefined, domainFailure: unknown;
      try {
        c = await this.pool.connect();
        check();
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='3000ms'");
        await c.query("SET LOCAL lock_timeout='2000ms'");
        const { active: a, entry: e } = f,
          r = (
            await c.query(
              "SELECT * FROM phase30_test_execution.runs WHERE run_id=$1 FOR UPDATE",
              [a.runId],
            )
          ).rows[0];
        if (
          !r ||
          r.state !== "ACTIVE" ||
          r.activation_control_required !== true ||
          r.preparation_sealed !== true ||
          r.activation_id !== a.activationId ||
          r.source_sha !== a.sourceSha ||
          r.manifest_sha256 !== a.manifestSha256 ||
          r.service_id !== a.service ||
          r.boot_id !== a.bootId ||
          !(r.not_before instanceof Date) ||
          r.not_before.toISOString() !== a.notBefore ||
          !(r.expires_at instanceof Date) ||
          r.expires_at.toISOString() !== a.expiresAt
        )
          return fail();
        const control = (
          await c.query(
            "SELECT * FROM phase30_test_execution.activation_controls WHERE run_id=$1 FOR UPDATE",
            [a.runId],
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
          !(control.not_before instanceof Date) ||
          control.not_before.toISOString() !== a.notBefore ||
          !(control.expires_at instanceof Date) ||
          control.expires_at.toISOString() !== a.expiresAt
        )
          return fail();
        const attempt = (
          await c.query(
            "SELECT a.*,c.method,c.path,c.auth_class,c.ingress_bytes,c.egress_bytes FROM phase30_test_execution.request_attempts a JOIN phase30_test_execution.request_candidates c USING(run_id,candidate_key) WHERE a.run_id=$1 AND a.attempt_key=$2 FOR UPDATE OF a",
            [a.runId, f.attemptKey],
          )
        ).rows[0];
        if (
          !attempt ||
          attempt.state !== "BOUND" ||
          attempt.bound_operation_key !== e.operationKey ||
          attempt.boot_id !== a.bootId ||
          attempt.candidate_key !== e.candidate.key ||
          attempt.method !== e.candidate.method ||
          attempt.path !== e.candidate.path ||
          attempt.auth_class !== e.candidate.authClass ||
          String(attempt.ingress_bytes) !== "0" ||
          String(attempt.egress_bytes) !== "0"
        )
          return fail();
        const op = (
          await c.query(
            "SELECT * FROM phase30_test_execution.bound_operations WHERE run_id=$1 AND operation_key=$2 FOR UPDATE",
            [a.runId, e.operationKey],
          )
        ).rows[0];
        if (
          !op ||
          op.state !== "BOUND" ||
          op.bound_attempt_key !== f.attemptKey ||
          op.attachment_id !== e.attachmentId ||
          op.policy_key !== e.policyKey ||
          op.policy_attempt_key !== e.policyAttemptKey ||
          op.slot_count !== 0 ||
          op.processing_attempts !== 0 ||
          op.finalization_mode !== "STATUS_ONLY" ||
          op.finalization_format !== (e.format !== "TEXT" ? e.format : null) ||
          String(op.ingress_bytes) !== "0" ||
          String(op.egress_bytes) !== "0"
        )
          return fail();
        const fresh = async () => {
          check();
          const started = performance.now(),
            now = (await c!.query("SELECT clock_timestamp() AS observed_at"))
              .rows[0]?.observed_at;
          if (
            !(now instanceof Date) ||
            !Number.isFinite(now.getTime()) ||
            now.getTime() < Date.parse(a.notBefore) ||
            now.getTime() >= Date.parse(a.expiresAt)
          )
            return fail();
          deadline = Math.min(
            deadline,
            started + Date.parse(a.expiresAt) - now.getTime() - 1,
          );
          check();
        };
        await fresh();
        check();
        let result: T;
        try {
          result = await work(c);
        } catch (error) {
          if (productError(error)) domainFailure = error;
          throw error;
        }
        await fresh();
        check();
        await c.query("COMMIT");
        check();
        return result;
      } catch (error) {
        if (c) await c.query("ROLLBACK").catch(() => undefined);
        if (domainFailure !== undefined && domainFailure === error) throw error;
        return fail();
      } finally {
        c?.release();
      }
    };
    await refresh();
    await stage((c) => this.quotas.consumeRead(c, f.entry.actorId));
    await refresh();
    return stage(async (c) => {
      const row = await lockAuthorizedDraft(
        c,
        f.entry.actorId,
        f.entry.attachmentId,
      );
      if (
        row.format !== f.entry.format ||
        !["PENDING", "READY", "REJECTED"].includes(row.state)
      )
        throw new AttachmentFinalizationError();
      return Object.freeze({
        ...(await readDraftStatus(c, f.entry.actorId, f.entry.attachmentId)),
      });
    });
  }
}
