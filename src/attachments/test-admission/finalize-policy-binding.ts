import type {ControlledFinalizationSelector} from "./controlled-finalization-selector";
import type {
  ControlledFinalizeStatuses,
  ControlledFinalizeStatusContext,
} from "./controlled-finalize-status";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../../auth/guards/access-token.guard";
import type { PinnedDeclarations } from "./pinned-declarations";
import type { LoweredRequestPlan } from "./request-plan-lowering";
import type { RequestAccounting } from "./request-accounting";
import type { RunLedger, RequestCandidate } from "./run-ledger";
import type {
  ControlledTextFinalizations,
  ControlledImageFinalizations,
  ControlledVideoFinalizations,
  ControlledVideoFinalizationContext,
  ControlledImageFinalizationContext,
  ControlledTextFinalizationContext,
} from "./controlled-text-finalize";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-repository";
const fail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
/** Native header correlation only; source bytes/hash are proved by the actual spool before claim. */
export class FinalizePolicyBinding {
  private readonly used = new WeakSet<AuthenticatedRequest>();
  private readonly policies: LoweredRequestPlan["policies"];
  private readonly candidates: readonly Readonly<RequestCandidate>[];
  constructor(
    private readonly declarations: PinnedDeclarations,
    lowered: LoweredRequestPlan,
    private readonly accounting: Pick<RequestAccounting, "take">,
    private readonly ledger: Pick<
      RunLedger,
      "bindMatchedPolicy" | "requireMatchedBoundOperation"
    >,
    private readonly finalizations: ControlledTextFinalizations | ControlledImageFinalizations | ControlledVideoFinalizations | ControlledFinalizationSelector,
    private readonly statuses?: Pick<ControlledFinalizeStatuses, "issue">,
  ) {
    this.policies = Object.freeze(
      lowered.policies.map((p) =>
        Object.freeze({
          ...p,
          instances: Object.freeze(
            p.instances.map((i) => Object.freeze({ ...i })),
          ),
        }),
      ),
    );
    this.candidates = Object.freeze(
      (lowered.prepared.requests?.candidates ?? []).map((c) =>
        Object.freeze({ ...c }),
      ),
    );
  }
  async bind(
    req: AuthenticatedRequest,
    attachmentId: string,
    res: Response,
  ): Promise<
    ControlledTextFinalizationContext | ControlledImageFinalizationContext | ControlledVideoFinalizationContext | ControlledFinalizeStatusContext
  > {
    if (
      res.destroyed ||
      res.writableEnded ||
      req.method !== "POST" ||
      (req.originalUrl || req.url).split("?", 1)[0] !==
        "/api/v1/attachments/" + attachmentId + "/finalize"
    )
      return fail();
    const abort = new AbortController(),
      stop = () => abort.abort();
    const release = () => {
      req.removeListener("aborted", stop);
      res.removeListener("finish", finish);
      res.removeListener("close", finish);
    };
    const finish = () => {
      stop();
      release();
    };
    req.once("aborted", stop);
    res.once("finish", finish);
    res.once("close", finish);
    try {
      if (this.used.has(req)) return fail();
      this.used.add(req);
      const receipt = this.accounting.take(req);
      if (
        !receipt ||
        receipt.runId !== this.declarations.envelope.runId ||
        !req.user ||
        req.aborted
      )
        return fail();
      const actorId = req.user.user.id,
        sessionId = req.user.claims.sid;
      const matches = this.declarations.operations.filter(
        (o) =>
          o.kind === "FINALIZE" &&
          (o.attemptKeys.length === 1 || o.producerAttemptKey !== undefined) &&
          o.attachmentId === attachmentId &&
          o.principal.kind === "ACTOR" &&
          o.principal.actorId === actorId &&
          o.principal.sessionId === sessionId,
      );
      if (matches.length !== 1) return fail();
      const operation = matches[0];
      if (
        operation.kind !== "FINALIZE" ||
        !(this.declarations.internalCleanup ?? []).some(
          (e) => e.retirementOperationKey === operation.key,
        )
      )
        return fail();
      const producer =
        operation.producerAttemptKey ??
        (operation.attemptKeys.length === 1
          ? operation.attemptKeys[0]
          : undefined);
      const policy = this.policies.find((p) => p.policyKey === operation.key),
        expected = this.candidates.find((c) => c.key === policy?.candidateKey);
      if (
        !policy ||
        !producer ||
        (operation.attemptKeys.length > 1 && !this.statuses) ||
        policy.instances.length !== operation.attemptKeys.length ||
        new Set(policy.instances.map((i) => i.policyAttemptKey)).size !==
          operation.attemptKeys.length ||
        new Set(policy.instances.map((i) => i.instanceKey)).size !==
          operation.attemptKeys.length ||
        policy.instances[0]?.policyAttemptKey !== producer ||
        policy.instances.some(
          (i) =>
            !operation.attemptKeys.includes(i.policyAttemptKey) ||
            i.finalizationMode !==
              (i.policyAttemptKey === producer ? "PRODUCER" : "STATUS_ONLY"),
        ) ||
        policy.candidateKey !== receipt.candidateKey ||
        !expected ||
        expected.method !== "POST" ||
        expected.path !== "/api/v1/attachments/" + attachmentId + "/finalize" ||
        expected.authClass !== "AUTH"
      )
        return fail();
      const h = await this.ledger.bindMatchedPolicy(receipt, {
        policyKey: policy.policyKey,
        instanceKeys: policy.instances.map((i) => i.instanceKey),
      });
      const selected = policy.instances.find(
        (i) =>
          i.instanceKey === h.operationKey &&
          i.policyAttemptKey === h.policyAttemptKey,
      );
      if (
        this.ledger.requireMatchedBoundOperation(h) !== h ||
        req.aborted ||
        res.destroyed ||
        res.writableEnded ||
        h.runId !== receipt.runId ||
        h.attemptKey !== receipt.attemptKey ||
        h.attachmentId !== attachmentId ||
        h.policyKey !== policy.policyKey ||
        !selected ||
        h.candidateKey !== expected.key ||
        (
          [
            "key",
            "method",
            "path",
            "authClass",
            "ingressBytes",
            "egressBytes",
          ] as const
        ).some((k) => h.candidate[k] !== expected[k])
      )
        return fail();
      if (selected!.finalizationMode === "STATUS_ONLY") {
        if (!this.statuses) return fail();
        return this.statuses.issue(h, { actorId, sessionId }, abort.signal);
      }
      return this.finalizations.issue(
        h,
        {
          actorId,
          sessionId,
          initiationFingerprint: this.declarations.inventory.attachments.find(
            (a) => a.id === attachmentId,
          )!.initiation.fingerprint,
        },
        abort.signal,
      );
    } catch {
      release();
      return fail();
    }
  }
}
