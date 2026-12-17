import {diagnosticDeploymentProfile} from './diagnostic-runtime-identity';
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import type { SqlPool, SqlClient } from "../../common/sql.port";
import { SessionFailure } from "../../auth/session/session.service";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-error";
import { AttachmentAuthorizationError } from "../authorization/attachment-authorization";
import { AttachmentQuotaError } from "../attachment-quota-ledger";
import { AttachmentDraftConflict } from "../initiation/attachment-draft-repository";
import { AttachmentValidationError } from "../validation/validation-error";
import {
  AttachmentUploadStateError,
  type AttachmentReplayFence,
} from "../upload/attachment-upload-ledger";
import { AttachmentUploadError } from "../transport/attachment-upload";
import {
  AttachmentLifecycleLedger,
  AttachmentLifecycleError,
} from "../lifecycle/attachment-lifecycle-ledger";
import { parseControlTuple } from "./activation-control";
import type { PinnedDeclarations } from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
import type {
  ControlledSourceUploads,
  SourceReplayHistory,
} from "./controlled-source-upload";
import type {
  BoundOperation,
  MatchedBoundOperation,
  ControlledActiveRun,
  RequestCandidate,
} from "./run-ledger";
declare const replayBrand: unique symbol;
export interface ControlledCompletedUploadReplayContext {
  readonly [replayBrand]: true;
}
export interface CompletedUploadReplayAccess {
  readonly owner: string;
  readonly history: Readonly<SourceReplayHistory>;
  readonly signal: AbortSignal;
  stage<T>(work: (client: SqlClient) => Promise<T>): Promise<T>;
  admit(
    work: (client: SqlClient) => Promise<AttachmentReplayFence>,
  ): Promise<AttachmentReplayFence>;
  withBody<T>(
    work: (
      body: Readable,
      signal: AbortSignal,
      onActualLocalClosed: () => void,
    ) => Promise<T>,
  ): Promise<T>;
  settle(): Promise<void>;
}
interface Entry {
  operationKey: string;
  policyKey: string;
  policyAttemptKey: string;
  attachmentId: string;
  actorId: string;
  sessionId: string;
  contentType: string;
  contentLength: number;
  ingressBytes: number;
  sha256: string;
  fingerprint: string;
  owner: string;
  slotKey: string;
  candidate: Readonly<RequestCandidate>;
  creatorOperationKey: string;
  creatorAttemptKey: string;
}
interface Facts {
  originalActive: ControlledActiveRun;
  entry: Entry;
  active: ControlledActiveRun;
  attemptKey: string;
  history: Readonly<SourceReplayHistory>;
  signal: AbortSignal;
}
interface Retirement {
  retry: () => Promise<void>;
  inFlight?: Promise<void>;
}
const fail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
function record(value: unknown, names: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).length !== names.length
  )
    return fail();
  const out: Record<string, unknown> = {};
  for (const k of names) {
    const d = Object.getOwnPropertyDescriptor(value, k);
    if (!d || !d.enumerable || !("value" in d)) return fail();
    out[k] = d.value;
  }
  return out;
}
const productError = (e: unknown) =>
  e instanceof AttachmentAuthorizationError ||
  e instanceof AttachmentQuotaError ||
  e instanceof AttachmentDraftConflict ||
  e instanceof AttachmentValidationError ||
  e instanceof AttachmentUploadStateError ||
  e instanceof AttachmentUploadError ||
  e instanceof AttachmentLifecycleError;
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
/** Explicit original-request replay only. No source custody, SDK or restart grant. */
export class ControlledCompletedUploadReplays {
  private readonly entries = new Map<string, Entry>();
  private readonly issued = new WeakSet<MatchedBoundOperation>();
  private readonly owned =
    new WeakSet<ControlledCompletedUploadReplayContext>();
  private readonly contexts = new WeakMap<
    ControlledCompletedUploadReplayContext,
    Facts
  >();
  private readonly retirements = new Set<Retirement>();
  private readonly anchor!: Omit<ControlledActiveRun, "mode" | "bootId">;
  constructor(
    private readonly pool: SqlPool,
    declarations: PinnedDeclarations,
    lowered: LoweredRequestPlan,
    private readonly sourceUploads: Pick<
      ControlledSourceUploads,
      "historicalSourceForReplay"
    >,
    private readonly original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
  ) {
    try {
      const d = structuredClone(declarations),
        p = structuredClone(lowered),
        expected = lowerPinnedRequestPlan(d);
      if (!isDeepStrictEqual(p, structuredClone(expected))) return fail();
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
        if (op.kind !== "UPLOAD" || op.creatorAttemptKey === undefined)
          continue;
        if (op.principal.kind !== "ACTOR" || !op.replayOwners) return fail();
        const family = p.policies.find((f) => f.policyKey === op.key)!,
          creator = family.instances.find(
            (i) => i.sourceUploadMode === "CREATE_SOURCE",
          )!;
        for (const i of family.instances) {
          if (i.sourceUploadMode !== "COMPLETED_REPLAY") continue;
          const prepared = p.prepared.bindings!.operations.find(
              (o) => o.key === i.instanceKey,
            )!,
            candidate = p.prepared.requests!.candidates.find(
              (c) => c.key === family.candidateKey,
            )!,
            slot = p.prepared.slots.find(
              (s) => s.key === prepared.slotKeys[0],
            )!;
          if (
            prepared.slotKeys.length !== 1 ||
            slot.role !== "REPLAY_OWNER" ||
            !creator
          )
            return fail();
          this.entries.set(
            i.instanceKey,
            Object.freeze({
              operationKey: i.instanceKey,
              policyKey: op.key,
              policyAttemptKey: i.policyAttemptKey,
              attachmentId: op.attachmentId,
              actorId: op.principal.actorId,
              sessionId: op.principal.sessionId,
              contentType: op.contentType,
              contentLength: op.contentLength,
              ingressBytes: prepared.ingressBytes,
              sha256: op.inputSha256,
              fingerprint: d.inventory.attachments.find(
                (a) => a.id === op.attachmentId,
              )!.initiation.fingerprint,
              owner: slot.id,
              slotKey: slot.key,
              candidate: Object.freeze({ ...candidate }),
              creatorOperationKey: creator.instanceKey,
              creatorAttemptKey: creator.policyAttemptKey,
            }),
          );
        }
      }
    } catch {
      return fail();
    }
  }
  owns(context: unknown): context is ControlledCompletedUploadReplayContext {
    return (
      !!context &&
      typeof context === "object" &&
      this.owned.has(context as ControlledCompletedUploadReplayContext)
    );
  }
  issue(
    input: BoundOperation,
    value: {
      actorId: string;
      sessionId: string;
      contentType: string;
      contentLength: number;
    },
    signal: AbortSignal,
  ): ControlledCompletedUploadReplayContext {
    try {
      const { handle: h, active } = this.original(input);
      if (this.issued.has(h)) return fail();
      this.issued.add(h);
      const v = record(value, [
          "actorId",
          "sessionId",
          "contentType",
          "contentLength",
        ]),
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
        !entry ||
        active.mode !== "CONTROLLED" ||
        tupleFields.some((k) => tuple[k] !== this.anchor[k]) ||
        !(signal instanceof AbortSignal) ||
        signal.aborted ||
        ["actorId", "sessionId", "contentType", "contentLength"].some(
          (k) => v[k] !== entry[k as keyof Entry],
        ) ||
        h.runId !== active.runId ||
        h.attachmentId !== entry.attachmentId ||
        h.policyKey !== entry.policyKey ||
        h.policyAttemptKey !== entry.policyAttemptKey ||
        h.candidateKey !== entry.candidate.key ||
        !isDeepStrictEqual(h.candidate, entry.candidate) ||
        h.slots.length !== 1 ||
        h.slots[0].role !== "REPLAY_OWNER" ||
        h.slots[0].id !== entry.owner ||
        h.slots[0].key !== entry.slotKey ||
        h.slots[0].operationKey !== entry.operationKey ||
        h.slots[0].attachmentId !== entry.attachmentId
      )
        return fail();
      const history = this.sourceUploads.historicalSourceForReplay(h);
      if (
        history.runId !== active.runId ||
        history.policyKey !== entry.policyKey ||
        history.creatorOperationKey !== entry.creatorOperationKey ||
        history.creatorAttemptKey !== entry.creatorAttemptKey ||
        history.attachmentId !== entry.attachmentId ||
        history.actorId !== entry.actorId ||
        history.sessionId !== entry.sessionId ||
        history.initiationFingerprint !== entry.fingerprint ||
        history.source.sha256 !== entry.sha256 ||
        history.source.sizeBytes !== entry.contentLength
      )
        return fail();
      const ctx = Object.freeze({}) as ControlledCompletedUploadReplayContext;
      this.owned.add(ctx);
      this.contexts.set(
        ctx,
        Object.freeze({
          entry,
          originalActive: active,
          active: Object.freeze({ ...tuple, mode: "CONTROLLED" as const }),
          attemptKey: h.attemptKey,
          history,
          signal,
        }),
      );
      return ctx;
    } catch {
      return fail();
    }
  }
  /** Original object identity, not the detached tuple used by SQL. No grant. */
  inspectDiagnosticContext(context: unknown, active: ControlledActiveRun) {
    const f = this.contexts.get(
      context as ControlledCompletedUploadReplayContext,
    );
    if (!f || f.originalActive !== active || f.signal.aborted) return fail();
    return Object.freeze({
      attachmentId: f.entry.attachmentId,
      policyKey: f.entry.policyKey,
      policyAttemptKey: f.entry.policyAttemptKey,
      mode: "COMPLETED_REPLAY" as const,
      actorId: f.entry.actorId,
      sessionId: f.entry.sessionId,
      initiationFingerprint: f.entry.fingerprint,
    });
  }
  async retryRetirements(): Promise<{ remaining: number }> {
    for (const r of [...this.retirements]) {
      if (r.inFlight) continue;
      await this.retire(r).catch(() => undefined);
    }
    return { remaining: this.retirements.size };
  }
  private retire(r: Retirement): Promise<void> {
    if (r.inFlight) return r.inFlight;
    const task = r.retry();
    r.inFlight = task;
    void task.then(
      () => {
        this.retirements.delete(r);
      },
      () => {
        r.inFlight = undefined;
      },
    );
    return task;
  }
  async run<T>(
    context: ControlledCompletedUploadReplayContext,
    request: {
      actorId: string;
      attachmentId: string;
      contentType: string;
      contentLength: number;
    },
    refreshNative: () => Promise<void>,
    body: Readable,
    work: (access: CompletedUploadReplayAccess) => Promise<T>,
    restrictiveSignal?: AbortSignal,
  ): Promise<T> {
    const f = this.contexts.get(context);
    this.contexts.delete(context);
    if (
      !f ||
      typeof refreshNative !== "function" ||
      typeof work !== "function" ||
      !(body instanceof Readable) ||
      (restrictiveSignal !== undefined &&
        !(restrictiveSignal instanceof AbortSignal))
    )
      return fail();
    const v = record(request, [
      "actorId",
      "attachmentId",
      "contentType",
      "contentLength",
    ]);
    if (
      ["actorId", "attachmentId", "contentType", "contentLength"].some(
        (k) => v[k] !== f.entry[k as keyof Entry],
      )
    )
      return fail();
    if (this.retirements.size >= 4) return fail();
    const abort = new AbortController(),
      signal = AbortSignal.any([
        f.signal,
        abort.signal,
        ...(restrictiveSignal ? [restrictiveSignal] : []),
      ]);
    let open = true,
      deadline = performance.now() + 30000,
      timer: NodeJS.Timeout | undefined,
      admissionStarted = false,
      admissionInFlight = false,
      settlementRequested = false,
      admitted = false,
      bodyStarted = false,
      taskSettled = false,
      localClosed = false,
      settled = false;
    let bodyClosed = body.closed;
    const onClose = () => {
        bodyClosed = true;
      },
      onError = () => {};
    body.on("close", onClose);
    body.on("error", onError);
    const stopBody = () => {
      body.destroy();
    };
    signal.addEventListener("abort", stopBody, { once: true });
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => abort.abort(),
        Math.max(0, deadline - performance.now()),
      );
    };
    schedule();
    const check = () => {
      if (!open || signal.aborted || performance.now() >= deadline)
        return fail();
    };
    const lock = async (c: SqlClient, cleanup: boolean) => {
      const { active: a, entry: e } = f,
        r = (
          await c.query(
            "SELECT * FROM phase30_test_execution.runs WHERE run_id=$1 FOR UPDATE",
            [a.runId],
          )
        ).rows[0];
      if (
        !r ||
        (!cleanup && r.state !== "ACTIVE") ||
        !["ACTIVE", "CLOSED", "EXPIRED"].includes(r.state) ||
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
        Number(attempt.ingress_bytes) !== e.candidate.ingressBytes ||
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
        op.slot_count !== 1 ||
        op.processing_attempts !== 0 ||
        op.source_upload_mode !== "COMPLETED_REPLAY" ||
        op.finalization_mode !== null ||
        Number(op.ingress_bytes) !== e.ingressBytes ||
        String(op.egress_bytes) !== "0"
      )
        return fail();

      const mapped = (
        await c.query(
          "SELECT s.* FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=$1 AND m.operation_key=$2 FOR UPDATE OF s",
          [a.runId, e.operationKey],
        )
      ).rows;
      if (
        mapped.length !== 1 ||
        mapped[0].slot_key !== e.slotKey ||
        mapped[0].id !== e.owner ||
        mapped[0].role !== "REPLAY_OWNER" ||
        mapped[0].state !== "BURNED" ||
        mapped[0].operation_key !== e.operationKey ||
        mapped[0].attachment_id !== e.attachmentId
      )
        return fail();
    };
    const fresh = async (c: SqlClient) => {
      check();
      const started = performance.now(),
        now = (await c.query("SELECT clock_timestamp() AS observed_at")).rows[0]
          ?.observed_at;
      if (
        !(now instanceof Date) ||
        !Number.isFinite(now.getTime()) ||
        now.getTime() < Date.parse(f.active.notBefore) ||
        now.getTime() >= Date.parse(f.active.expiresAt)
      )
        return fail();
      deadline = Math.min(
        deadline,
        started + Date.parse(f.active.expiresAt) - now.getTime() - 1,
      );
      schedule();
      check();
    };
    const transaction = async <R>(
      callback: (c: SqlClient) => Promise<R>,
      cleanup = false,
      beforeCommit?: () => void,
      afterCommit?: () => void,
    ): Promise<R> => {
      let c: SqlClient | undefined, normal: unknown;
      try {
        if (!cleanup) check();
        c = await this.pool.connect();
        await c.query("BEGIN");
        await c.query("SET LOCAL statement_timeout='3000ms'");
        await c.query("SET LOCAL lock_timeout='2000ms'");
        await lock(c, cleanup);
        if (!cleanup) await fresh(c);
        let result: R;
        try {
          result = await callback(c);
        } catch (e) {
          if (productError(e)) normal = e;
          throw e;
        }
        if (!cleanup) await fresh(c);
        beforeCommit?.();
        await c.query("COMMIT");
        afterCommit?.();
        if (!cleanup) check();
        return result;
      } catch (e) {
        if (c) await c.query("ROLLBACK").catch(() => undefined);
        if (normal === e && normal !== undefined) throw e;
        return fail();
      } finally {
        c?.release();
      }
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
    const stage = async <R>(
      callback: (c: SqlClient) => Promise<R>,
    ): Promise<R> => {
      if (typeof callback !== "function") return fail();
      await refresh();
      return transaction(callback);
    };
    const quiet = () =>
      bodyClosed && (!bodyStarted || (taskSettled && localClosed));
    const detach = () => {
      body.removeListener("close", onClose);
      body.removeListener("error", onError);
      signal.removeEventListener("abort", stopBody);
    };
    const retirement: Retirement = {
      retry: async () => {
        if (
          !admissionStarted ||
          admissionInFlight ||
          (open && !settlementRequested) ||
          !quiet()
        )
          return fail();
        await transaction(
          async (c) => {
            await new AttachmentLifecycleLedger().lockForTerminalRetention(
              c,
              f.entry.attachmentId,
            );
            const lease = (
              await c.query(
                "SELECT owner FROM attachment_upload_replay_leases WHERE attachment_id=$1 FOR UPDATE",
                [f.entry.attachmentId],
              )
            ).rows[0];
            if (lease && lease.owner !== f.entry.owner) return fail();
            if (lease)
              await new AttachmentLifecycleLedger().settleReplay(c, {
                attachmentId: f.entry.attachmentId,
                owner: f.entry.owner,
                producerQuiesced: true,
              });
          },
          true,
          undefined,
          () => {
            settled = true;
          },
        );
        detach();
      },
    };
    this.retirements.add(retirement);
    const settle = async () => {
      check();
      if (!admissionStarted || settled) return fail();
      settlementRequested = true;
      await this.retire(retirement);
      check();
    };
    const access: CompletedUploadReplayAccess = Object.freeze({
      owner: f.entry.owner,
      history: f.history,
      signal,
      stage,
      admit: async (
        callback: (c: SqlClient) => Promise<AttachmentReplayFence>,
      ) => {
        check();
        if (admissionStarted) return fail();
        admissionStarted = true;
        admissionInFlight = true;
        try {
          await refresh();
          return await transaction(
            async (c) => {
              const fence = await callback(c);
              if (
                !fence ||
                fence.owner !== f.entry.owner ||
                fence.attachmentId !== f.entry.attachmentId ||
                fence.expectedBytes !== f.entry.contentLength
              )
                return fail();
              const lease = (
                await c.query(
                  "SELECT owner FROM attachment_upload_replay_leases WHERE attachment_id=$1 FOR UPDATE",
                  [f.entry.attachmentId],
                )
              ).rows[0];
              if (!lease || lease.owner !== f.entry.owner) return fail();
              return Object.freeze({ ...fence });
            },
            false,
            undefined,
            () => {
              admitted = true;
            },
          );
        } finally {
          admissionInFlight = false;
        }
      },
      withBody: async <R>(
        callback: (
          body: Readable,
          signal: AbortSignal,
          onActualLocalClosed: () => void,
        ) => Promise<R>,
      ): Promise<R> => {
        check();
        if (!admitted || bodyStarted || typeof callback !== "function")
          return fail();
        await stage(async () => undefined);
        check();
        bodyStarted = true;
        let notify = false;
        const actual = Promise.resolve().then(() => {
          // Only this settled original thunk can attest that no helper ever ran.
          // A queued thunk remains nonquiet until it executes and settles.
          try {
            check();
          } catch (error) {
            localClosed = true;
            throw error;
          }
          return callback(body, signal, () => {
            if (!notify) {
              notify = true;
              localClosed = true;
            }
          });
        });
        void actual.then(
          () => {
            taskSettled = true;
          },
          () => {
            taskSettled = true;
          },
        );
        return new Promise<R>((resolve, reject) => {
          const cancelled = () => {
            signal.removeEventListener("abort", cancelled);
            reject(new AttachmentInitiationUnavailable());
          };
          signal.addEventListener("abort", cancelled, { once: true });
          if (signal.aborted) cancelled();
          actual.then(
            (value) => {
              signal.removeEventListener("abort", cancelled);
              try {
                check();
                resolve(value);
              } catch (e) {
                reject(e);
              }
            },
            (e) => {
              signal.removeEventListener("abort", cancelled);
              reject(e);
            },
          );
        });
      },
      settle,
    });
    try {
      check();
      const result = await work(access);
      if (!settled) return fail();
      check();
      return result;
    } catch (e) {
      open = false;
      stopBody();
      if (admissionStarted) void this.retire(retirement).catch(() => undefined);
      throw e;
    } finally {
      open = false;
      if (timer) clearTimeout(timer);
      if (!admissionStarted) this.retirements.delete(retirement);
      if (settled || bodyClosed) detach();
      else if (!admissionStarted) body.once("close", detach);
    }
  }
}
