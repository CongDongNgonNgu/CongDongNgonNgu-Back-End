import { isDeepStrictEqual } from "node:util";
import type { ImageProcessor } from "../processing/image-processor";
import type { ControlledVideoProcessor } from "../video-processing/controlled-video-processor";
import type { PinnedDeclarations } from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
import { snapshotFinalizationData } from "./media-finalization-profile";
import type { BoundOperation, MatchedBoundOperation } from "./run-ledger";
import type {
  ControlledTextFinalizations,
  ControlledImageFinalizations,
  ControlledVideoFinalizations,
} from "./controlled-text-finalize";
type Format = "TEXT" | "IMAGE" | "VIDEO";
type Managers = {
  TEXT: ControlledTextFinalizations;
  IMAGE?: ControlledImageFinalizations;
  VIDEO?: ControlledVideoFinalizations;
};
type Issue = ControlledTextFinalizations["issue"];
export interface FinalizationProcessors {
  readonly imageProcessor?: ImageProcessor;
  readonly videoProcessor?: ControlledVideoProcessor;
}
const fail = (): never => {
  throw Error("TEST_ADMISSION_FINALIZATION_SELECTOR");
};
/** Inspect configuration without invoking getters or cloning genuine processors. */
export function finalizationProcessors(
  value: FinalizationProcessors,
): FinalizationProcessors {
  if (
    !value ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail();
  const result: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (key !== "imageProcessor" && key !== "videoProcessor") return fail();
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d?.enumerable || !("value" in d)) return fail();
    result[key] = d.value;
  }
  return Object.freeze(result) as FinalizationProcessors;
}
/** Routing only: original managers retain all tuple, ACL, custody and freshness authority. */
export class ControlledFinalizationSelector {
  private readonly entries = new Map<
    string,
    Readonly<{
      format: Format;
      attachmentId: string;
      policyKey: string;
      policyAttemptKey: string;
      candidateKey: string;
    }>
  >();
  private readonly used = new WeakSet<object>();
  private readonly runId!: string;
  constructor(
    declarations: PinnedDeclarations,
    lowered: LoweredRequestPlan,
    private readonly original: (h: BoundOperation) => MatchedBoundOperation,
    private readonly managers: Managers,
  ) {
    const d = snapshotFinalizationData(declarations),
      p = snapshotFinalizationData(lowered);
    if (
      !isDeepStrictEqual(p, snapshotFinalizationData(lowerPinnedRequestPlan(d)))
    )
      return fail();
    this.runId = d.envelope.runId;
    for (const policy of p.policies)
      for (const instance of policy.instances) {
        if (instance.finalizationMode !== "PRODUCER") continue;
        const declaration = d.operations.find(
            (o) => o.key === policy.policyKey,
          ),
          op = p.prepared.bindings!.operations.find(
            (o) => o.key === instance.instanceKey,
          );
        if (!declaration || declaration.kind !== "FINALIZE" || !op)
          return fail();
        const attachment = d.inventory.attachments.find(
            (a) => a.id === op.attachmentId,
          ),
          format = attachment?.initiation.format;
        if (format !== "TEXT" && format !== "IMAGE" && format !== "VIDEO")
          return fail();
        if (
          op.finalizationFormat !== (format === "TEXT" ? undefined : format) ||
          op.processingAttempts !== 1 ||
          !this.managers[format] ||
          !d.internalCleanup?.some(
            (e) =>
              e.retirementOperationKey === declaration.key &&
              e.attachmentId === op.attachmentId,
          ) ||
          this.entries.has(op.key)
        )
          return fail();
        this.entries.set(
          op.key,
          Object.freeze({
            format,
            attachmentId: op.attachmentId,
            policyKey: policy.policyKey,
            policyAttemptKey: instance.policyAttemptKey,
            candidateKey: policy.candidateKey,
          }),
        );
      }
    if (this.entries.size < 1) return fail();
  }
  issue(
    input: BoundOperation,
    identity: Parameters<Issue>[1],
    signal: AbortSignal,
  ):
    | ReturnType<Issue>
    | ReturnType<ControlledImageFinalizations["issue"]>
    | ReturnType<ControlledVideoFinalizations["issue"]> {
    const handle = this.original(input); // Authenticate original ownership before any route lookup.
    if (handle !== input || this.used.has(handle)) return fail();
    const entry = this.entries.get(handle.operationKey);
    if (
      !entry ||
      handle.runId !== this.runId ||
      handle.attachmentId !== entry.attachmentId ||
      handle.policyKey !== entry.policyKey ||
      handle.policyAttemptKey !== entry.policyAttemptKey ||
      handle.candidateKey !== entry.candidateKey
    )
      return fail();
    this.used.add(handle);
    return this.managers[entry.format]!.issue(handle, identity, signal);
  }
}
