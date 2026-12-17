import {diagnosticDeploymentProfile} from './diagnostic-runtime-identity';
import {
  metadataProjectionEnvelope,
  METADATA_PROJECTION_BYTES,
} from "./controlled-metadata-projection";
import type { AttachmentDraftStatus } from "../initiation/attachment-draft-repository";
import { isDeepStrictEqual } from "node:util";
import type { SqlPool, SqlClient } from "../../common/sql.port";
import type { Readable } from "node:stream";
import type { PinnedDeclarations } from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
import { snapshotFinalizationData } from "./media-finalization-profile";
import { frozenReadOutputCap } from "./read-ceilings";
import type {
  BoundOperation,
  MatchedBoundOperation,
  ControlledActiveRun,
} from "./run-ledger";
import type { AttachmentReadConstraint } from "../access/attachment-access";
import type { AttachmentStoredObject } from "../storage/attachment-storage.port";
import {
  createReadTransferObservation,
  type ReadTransferTicket,
} from "../storage/read-transfer-observation";
import type { AttachmentReadResponse } from "../service/attachment-read-service";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-error";
declare const brand: unique symbol;
export type ControlledReadContext = Readonly<{ [brand]: true }>;
declare const metadataBrand: unique symbol;
export type ControlledMetadataContext = Readonly<{ [metadataBrand]: true }>;
declare const deleteBrand: unique symbol;
export type ControlledDeleteContext = Readonly<{ [deleteBrand]: true }>;
export interface ControlledDeleteSource { readonly sourceObjectId: string; readonly uploadOwnerId?: string; }
type AnyReadContext = ControlledReadContext | ControlledMetadataContext | ControlledDeleteContext;
type Selection = {
  format: "TEXT" | "IMAGE" | "VIDEO";
  object: AttachmentStoredObject;
};
interface Entry {
  deleteSource?: ControlledDeleteSource;
  kind: "READ" | "METADATA" | "DELETE";
  schemaOutputLimit?: number;
  operationKey: string;
  policyKey: string;
  policyAttemptKey: string;
  attachmentId: string;
  method: "GET" | "HEAD" | "DELETE";
  variant: "normalized" | "thumbnail" | undefined;
  range: string | null;
  format: Selection["format"];
  cap: number;
  operationEgress: number;
  candidate: MatchedBoundOperation["candidate"];
  principal: PinnedDeclarations["operations"][number]["principal"];
  locator: AttachmentStoredObject["locator"] | undefined;
}
interface Facts {
  context: AnyReadContext;
  handle: MatchedBoundOperation;
  active: ControlledActiveRun;
  entry: Entry;
  actor: string | null;
  sessionId?: string;
  signal: AbortSignal;
  abort: AbortController;
  used: boolean;
  deadline: number;
  selected?: Selection;
  pending: Set<Promise<unknown>>;
  body?: Readable;
  timer?: NodeJS.Timeout;
  retired: boolean;
  workSettled: boolean;
  handoffSettled: boolean;
  handoffStarted: boolean;
  headIssued: boolean;
  headValid: boolean;
  getIssued: boolean;
  getValid: boolean;
  failure?: unknown;
}
export interface ControlledReadAccess {
  signal: AbortSignal;
  selected: Selection;
  ticket(phase: "HEAD" | "GET"): ReadTransferTicket;
}
interface Domain {
  request: {
    attachmentId: string;
    method: "GET" | "HEAD";
    variant: "normalized" | "thumbnail";
    range: string | undefined;
    constraint: AttachmentReadConstraint;
  };
  refresh: () => Promise<string | null>;
  rate: (c: SqlClient, actor: string | null) => Promise<void>;
  select: (c: SqlClient, actor: string | null) => Promise<Selection>;
}
const fail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
function foreground<T>(f: Facts, actual: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () =>
      reject(f.failure ?? new AttachmentInitiationUnavailable());
    f.signal.addEventListener("abort", aborted, { once: true });
    actual.then(
      (value) => {
        f.signal.removeEventListener("abort", aborted);
        resolve(value);
      },
      (error) => {
        f.signal.removeEventListener("abort", aborted);
        reject(error);
      },
    );
    if (f.signal.aborted) aborted();
  });
}
const metadataResponses = new WeakMap<
  object,
  {
    context: ControlledMetadataContext;
    consume: (
      send: (serialized: string, signal: AbortSignal) => Promise<void>,
    ) => Promise<void>;
  }
>();
export function handoffControlledMetadata(
  data: AttachmentDraftStatus,
  context: ControlledMetadataContext,
  send: (serialized: string, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const f = metadataResponses.get(data);
  if (!f || f.context !== context)
    return Promise.reject(new AttachmentInitiationUnavailable());
  metadataResponses.delete(data);
  return f.consume(send);
}
const responses = new WeakMap<
  object,
  {
    context: ControlledReadContext;
    consume: (send: () => Promise<void>) => Promise<void>;
  }
>();
/** The controller consumes this exact response once; no reusable freshness token. */
export function handoffControlledRead(
  response: AttachmentReadResponse,
  context: ControlledReadContext,
  send: () => Promise<void>,
): Promise<void> {
  const f = responses.get(response);
  if (!f || f.context !== context)
    return Promise.reject(new AttachmentInitiationUnavailable());
  responses.delete(response);
  return f.consume(send);
}
/** One original matched READ; no allocation, boot attestation or provider configuration. */
export class ControlledAttachmentReads {
  private readonly entries = new Map<string, Entry>();
  private readonly contexts = new WeakMap<object, Facts>();
  private readonly issued = new WeakSet<object>();
  private readonly live = new Set<Facts>();
  private readonly runId!: string;
  private readonly anchor!: Readonly<{
    activationId: string;
    sourceSha: string;
    manifestSha256: string;
    deploymentId: string;
    notBefore: string;
    expiresAt: string;
  }>;
  constructor(
    private readonly pool: SqlPool,
    declarations: PinnedDeclarations,
    lowered: LoweredRequestPlan,
    private readonly original: (h: BoundOperation) => {
      handle: MatchedBoundOperation;
      active: ControlledActiveRun;
    },
  ) {
    const d = snapshotFinalizationData(declarations),
      p = snapshotFinalizationData(lowered);
    if (
      !isDeepStrictEqual(p, snapshotFinalizationData(lowerPinnedRequestPlan(d)))
    )
      return fail();
    this.runId = d.envelope.runId;
    this.anchor = Object.freeze({
      activationId: d.envelope.activationId,
      sourceSha: d.sourceSha,
      manifestSha256: d.manifestSha256,
      deploymentId: d.deploymentId,
      notBefore: d.envelope.notBefore,
      expiresAt: d.envelope.expiresAt,
    });
    for (const operation of d.operations) {
      if (operation.kind === "METADATA" || operation.kind === "DELETE") {
        const fixture = d.inventory.attachments.find(
            (a) => a.id === operation.attachmentId,
          ),
          format = fixture?.initiation.format,
          policy = p.policies.find((v) => v.policyKey === operation.key);
        if (
          !policy ||
          (format !== "TEXT" && format !== "IMAGE" && format !== "VIDEO")
        )
          return fail();
        const deleteSources = operation.kind === "DELETE" ? d.objectIdentities.filter(o=>o.attachmentId===operation.attachmentId && o.variant==="source") : [];
        const deleteOwners = operation.kind === "DELETE" ? d.allocations.slots.filter(o=>o.attachmentId===operation.attachmentId && o.role==="UPLOAD_OWNER") : [];
        if(operation.kind === "DELETE" && (deleteSources.length!==1 || deleteOwners.length!==1 || deleteOwners[0].operationKey!==deleteSources[0].operationKey || !d.operations.some(o=>o.kind==="UPLOAD" && o.key===deleteSources[0].operationKey && o.slotKeys.includes(deleteOwners[0].key))))return fail();
        if (operation.kind === "DELETE" && (fixture!.parent !== null || fixture!.ownerId !== (operation.principal.kind === "ACTOR" ? operation.principal.actorId : null) || operation.assertion !== "NORMAL_AUTHORIZATION")) return fail();
        const candidate = p.prepared.requests!.candidates.find(
          (c) => c.key === policy.candidateKey,
        );
        if (
          !candidate ||
          candidate.method !== (operation.kind === "DELETE" ? "DELETE" : "GET") ||
          candidate.path !== "/api/v1/attachments/" + operation.attachmentId ||
          candidate.authClass !== "AUTH" ||
          candidate.ingressBytes !== 0 ||
          candidate.egressBytes !== 0
        )
          return fail();
        for (const instance of policy.instances) {
          const op = p.prepared.bindings!.operations.find(
            (o) => o.key === instance.instanceKey,
          );
          if (
            !op ||
            op.slotKeys.length ||
            op.processingAttempts ||
            op.ingressBytes ||
            op.egressBytes
          )
            return fail();
          this.entries.set(
            op.key,
            Object.freeze({
              kind: operation.kind,
              ...(operation.kind === "DELETE" ? {deleteSource: Object.freeze({sourceObjectId: deleteSources[0].objectId,uploadOwnerId: deleteOwners[0].id})} : {}),
              schemaOutputLimit: METADATA_PROJECTION_BYTES,
              operationKey: op.key,
              policyKey: operation.key,
              policyAttemptKey: instance.policyAttemptKey,
              attachmentId: operation.attachmentId,
              method: operation.kind === "DELETE" ? "DELETE" : "GET",
              variant: undefined,
              range: null,
              format,
              cap: 0,
              operationEgress: 0,
              candidate: Object.freeze({ ...candidate }),
              principal: operation.principal,
              locator: undefined,
            }),
          );
        }
        continue;
      }
      if (operation.kind !== "READ") continue;
      const fixture = d.inventory.attachments.find(
          (a) => a.id === operation.attachmentId,
        ),
        format = fixture?.initiation.format;
      if (format !== "TEXT" && format !== "IMAGE" && format !== "VIDEO")
        return fail();
      const cap = frozenReadOutputCap(format, operation.variant),
        objects = d.objectIdentities.filter(
          (o) =>
            o.attachmentId === operation.attachmentId &&
            o.variant === operation.variant,
        ),
        policy = p.policies.find((v) => v.policyKey === operation.key);
      if (objects.length !== 1 || !policy) return fail();
      const object = objects[0],
        candidate = p.prepared.requests!.candidates.find(
          (c) => c.key === policy.candidateKey,
        );
      if (!candidate || candidate.egressBytes < cap) return fail();
      for (const instance of policy.instances) {
        const op = p.prepared.bindings!.operations.find(
          (o) => o.key === instance.instanceKey,
        );
        if (
          !op ||
          op.slotKeys.length ||
          op.processingAttempts ||
          op.egressBytes < cap
        )
          return fail();
        this.entries.set(
          op.key,
          Object.freeze({
            kind: "READ",
            operationKey: op.key,
            policyKey: operation.key,
            policyAttemptKey: instance.policyAttemptKey,
            attachmentId: operation.attachmentId,
            method: operation.method,
            variant: operation.variant,
            range: operation.range,
            format,
            cap,
            operationEgress: op.egressBytes,
            candidate: Object.freeze({ ...candidate }),
            principal: operation.principal,
            locator: Object.freeze({
              attachmentId: object.attachmentId,
              attemptId: object.attemptId,
              objectId: object.objectId,
              kind: operation.variant,
            }),
          }),
        );
      }
    }
  }
  issue(
    input: BoundOperation,
    principal: { actorId: string | null; sessionId?: string },
    action: {
      method: "GET" | "HEAD";
      variant: "normalized" | "thumbnail";
      range: string | undefined;
    },
    signal: AbortSignal,
  ): ControlledReadContext {
    return this.issueOriginal(
      input,
      principal,
      { ...action, kind: "READ" },
      signal,
    ) as ControlledReadContext;
  }
  issueMetadata(
    input: BoundOperation,
    principal: { actorId: string | null; sessionId?: string },
    signal: AbortSignal,
  ): ControlledMetadataContext {
    return this.issueOriginal(
      input,
      principal,
      { kind: "METADATA", method: "GET", variant: undefined, range: undefined },
      signal,
    ) as ControlledMetadataContext;
  }
  issueDelete(input: BoundOperation, principal: {actorId: string | null; sessionId?: string}, signal: AbortSignal): ControlledDeleteContext {
    return this.issueOriginal(input, principal, {kind:"DELETE",method:"DELETE",variant:undefined,range:undefined}, signal) as ControlledDeleteContext;
  }
  ownsDelete(context: unknown): context is ControlledDeleteContext {
    return !!context && typeof context === "object" && this.contexts.get(context)?.entry.kind === "DELETE";
  }
  runDelete(context: ControlledDeleteContext, attachmentId: string, domain: {refresh:()=>Promise<string|null>; remove:(c:SqlClient,actor:string,source:ControlledDeleteSource)=>Promise<{state:"DELETED"}>}): Promise<{state:"DELETED"}> {
    const f=this.contexts.get(context);
    if(!f || f.entry.kind!=="DELETE" || !f.entry.deleteSource || f.entry.attachmentId!==attachmentId || f.actor===null || f.used || this.live.size>=this.entries.size) return Promise.reject(new AttachmentInitiationUnavailable());
    f.used=true; f.handoffSettled=true; this.live.add(f);
    f.signal.addEventListener("abort",()=>this.stop(f),{once:true});
    const actual=this.stage(f,domain,c=>domain.remove(c,f.actor!,f.entry.deleteSource!));
    const result=foreground(f,actual);
    void actual.then(()=>{f.workSettled=true;this.stop(f);},()=>{f.workSettled=true;this.stop(f);});
    return result;
  }
  private issueOriginal(
    input: BoundOperation,
    principal: { actorId: string | null; sessionId?: string },
    action: {
      kind: "READ" | "METADATA" | "DELETE";
      method: "GET" | "HEAD" | "DELETE";
      variant: "normalized" | "thumbnail" | undefined;
      range: string | undefined;
    },
    signal: AbortSignal,
  ): AnyReadContext {
    const { handle, active } = this.original(input);
    if (
      active.mode !== "CONTROLLED" ||
      active.service !== diagnosticDeploymentProfile(this.anchor.deploymentId).service ||
      active.branch !== "dev" ||
      Object.entries(this.anchor).some(
        ([key, value]) => active[key as keyof ControlledActiveRun] !== value,
      )
    )
      return fail();
    const entry = this.entries.get(handle.operationKey);
    if (
      handle !== input ||
      this.issued.has(handle) ||
      !entry ||
      entry.kind !== action.kind ||
      handle.slots.length !== 0 ||
      handle.runId !== this.runId ||
      handle.attachmentId !== entry.attachmentId ||
      handle.policyKey !== entry.policyKey ||
      handle.policyAttemptKey !== entry.policyAttemptKey ||
      !isDeepStrictEqual(handle.candidate, entry.candidate) ||
      action.method !== entry.method ||
      action.variant !== entry.variant ||
      (action.range ?? null) !== entry.range ||
      signal.aborted
    )
      return fail();
    const p = entry.principal;
    if (
      p.kind === "ACTOR"
        ? p.actorId !== principal.actorId || p.sessionId !== principal.sessionId
        : p.kind === "ANON"
          ? principal.actorId !== null
          : p.kind !== "PUBLIC_AUTHENTICATED" ||
            !principal.actorId ||
            !principal.sessionId
    )
      return fail();
    this.issued.add(handle);
    const abort = new AbortController(),
      context = Object.freeze({}) as AnyReadContext;
    const f: Facts = {
      context,
      handle,
      active,
      entry,
      actor: principal.actorId,
      sessionId: principal.sessionId,
      signal: AbortSignal.any([signal, abort.signal]),
      abort,
      used: false,
      deadline: Infinity,
      pending: new Set(),
      retired: false,
      workSettled: false,
      handoffSettled: false,
      handoffStarted: false,
      headIssued: false,
      headValid: false,
      getIssued: false,
      getValid: false,
    };
    this.contexts.set(context, f);
    return context;
  }
  owns(context: unknown): context is ControlledReadContext {
    return (
      !!context &&
      typeof context === "object" &&
      this.contexts.get(context)?.entry.kind === "READ"
    );
  }
  ownsMetadata(context: unknown): context is ControlledMetadataContext {
    return (
      !!context &&
      typeof context === "object" &&
      this.contexts.get(context)?.entry.kind === "METADATA"
    );
  }
  get pendingTransfers() {
    return this.live.size;
  }
  private check(f: Facts) {
    if (f.retired || f.signal.aborted || performance.now() >= f.deadline)
      return fail();
  }
  private retain(f: Facts, promise: Promise<unknown>) {
    f.pending.add(promise);
    void promise.then(
      () => {
        f.pending.delete(promise);
        this.release(f);
      },
      () => {
        f.pending.delete(promise);
        this.release(f);
      },
    );
  }
  private release(f: Facts) {
    if (f.workSettled && f.handoffSettled && !f.pending.size) {
      clearTimeout(f.timer);
      this.live.delete(f);
    }
  }
  private stop(f: Facts) {
    clearTimeout(f.timer);
    if (!f.handoffStarted) f.handoffSettled = true;
    f.retired = true;
    f.abort.abort();
    f.body?.destroy();
    this.release(f);
  }
  private async stage<T>(
    f: Facts,
    domain: Pick<Domain, "refresh">,
    work: (c: SqlClient) => Promise<T>,
  ): Promise<T> {
    this.check(f);
    if ((await domain.refresh()) !== f.actor) return fail();
    this.check(f);
    const c = await this.pool.connect();
    try {
      this.check(f);
      await c.query("BEGIN");
      await c.query("SET LOCAL statement_timeout='3000ms'");
      await c.query("SET LOCAL lock_timeout='2000ms'");
      const a = f.active,
        e = f.entry,
        h = f.handle,
        v = [
          a.runId,
          a.activationId,
          a.sourceSha,
          a.manifestSha256,
          a.service,
          a.branch,
          a.deploymentId,
          a.bootId,
          a.notBefore,
          a.expiresAt,
          h.attemptKey,
          h.operationKey,
          e.policyKey,
          e.policyAttemptKey,
          e.attachmentId,
          e.candidate.key,
          e.candidate.method,
          e.candidate.path,
          e.candidate.authClass,
          e.candidate.ingressBytes,
          e.candidate.egressBytes,
        ];
      const row = (
        await c.query(
          `SELECT r.expires_at FROM phase30_test_execution.runs r JOIN phase30_test_execution.activation_controls c USING(run_id) JOIN phase30_test_execution.request_attempts q USING(run_id) JOIN phase30_test_execution.request_candidates k ON k.run_id=q.run_id AND k.candidate_key=q.candidate_key JOIN phase30_test_execution.bound_operations o ON o.run_id=q.run_id AND o.operation_key=q.bound_operation_key WHERE r.run_id=$1 AND r.activation_id=$2 AND r.source_sha=$3 AND r.manifest_sha256=$4 AND r.service_id=$5 AND r.boot_id=$8 AND r.not_before=$9::timestamptz AND r.expires_at=$10::timestamptz AND r.state='ACTIVE' AND r.activation_control_required AND r.preparation_sealed AND c.activation_id=$2 AND c.source_sha=$3 AND c.manifest_sha256=$4 AND c.service_id=$5 AND c.branch=$6 AND c.deployment_id=$7 AND c.boot_id=$8 AND c.not_before=$9::timestamptz AND c.expires_at=$10::timestamptz AND c.state='CONSUMED' AND c.consumed_at IS NOT NULL AND q.attempt_key=$11 AND q.state='BOUND' AND q.boot_id=$8 AND q.bound_operation_key=$12 AND o.state='BOUND' AND o.bound_attempt_key=$11 AND o.policy_key=$13 AND o.policy_attempt_key=$14 AND o.attachment_id=$15 AND o.slot_count=0 AND o.processing_attempts=0 AND q.candidate_key=$16 AND k.method=$17 AND k.path=$18 AND k.auth_class=$19 AND k.ingress_bytes=$20 AND k.egress_bytes=$21 AND o.ingress_bytes=0 AND o.egress_bytes=$23 AND o.egress_bytes<=$21 AND o.egress_bytes>=$22 AND o.finalization_mode IS NULL AND o.source_upload_mode IS NULL AND o.finalization_format IS NULL FOR UPDATE OF r,c,q,o`,
          [...v, e.cap, e.operationEgress],
        )
      ).rows[0];
      if (!row) return fail();
      const fresh = async () => {
        this.check(f);
        const began = performance.now(),
          now = (await c.query("SELECT clock_timestamp() AS observed_at"))
            .rows[0]?.observed_at;
        if (
          !(now instanceof Date) ||
          !Number.isFinite(now.getTime()) ||
          now.getTime() < Date.parse(a.notBefore) ||
          now.getTime() >= Date.parse(a.expiresAt)
        )
          return fail();
        f.deadline = Math.min(
          f.deadline,
          began + Date.parse(a.expiresAt) - now.getTime() - 1,
        );
        clearTimeout(f.timer);
        f.timer = setTimeout(
          () => this.stop(f),
          Math.max(1, f.deadline - performance.now()),
        );
        this.check(f);
      };
      await fresh();
      const result = await work(c);
      await fresh();
      // DELETE mutates under awaited domain locks; reject revoked identity before commit.
      if (f.entry.kind === "DELETE") {
        if ((await domain.refresh()) !== f.actor) return fail();
        this.check(f);
      }
      await c.query("COMMIT");
      if ((await domain.refresh()) !== f.actor) return fail();
      this.check(f);
      return result;
    } catch (error) {
      await c.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      c.release();
    }
  }
  private validate(f: Facts, selected: Selection) {
    const e = f.entry,
      o = selected.object;
    if (
      selected.format !== e.format ||
      !Number.isSafeInteger(o.sizeBytes) ||
      o.sizeBytes < 1 ||
      o.sizeBytes > e.cap ||
      e.cap > e.candidate.egressBytes ||
      !isDeepStrictEqual(o.locator, e.locator) ||
      !/^[a-f0-9]{64}$/.test(o.sha256) ||
      typeof o.version !== "string" ||
      !o.version
    )
      return fail();
    if (f.selected && !isDeepStrictEqual(f.selected, selected)) return fail();
  }
  run(
    context: ControlledReadContext,
    domain: Domain,
    work: (access: ControlledReadAccess) => Promise<AttachmentReadResponse>,
    externalSignal?: AbortSignal,
  ): Promise<AttachmentReadResponse> {
    const f = this.contexts.get(context);
    if (
      !f ||
      f.entry.kind !== "READ" ||
      f.used ||
      this.live.size >= this.entries.size
    )
      return Promise.reject(new AttachmentInitiationUnavailable());
    const request = domain.request,
      e = f.entry;
    if (
      !request ||
      request.attachmentId !== e.attachmentId ||
      request.method !== e.method ||
      request.variant !== e.variant ||
      (request.range ?? null) !== e.range ||
      request.constraint !==
        (e.principal.kind === "PUBLIC_AUTHENTICATED"
          ? "AUTHENTICATED_PUBLIC_COMMUNITY"
          : "CURRENT_PARENT")
    )
      return Promise.reject(new AttachmentInitiationUnavailable());
    f.used = true;
    if (externalSignal) f.signal = AbortSignal.any([f.signal, externalSignal]);
    this.live.add(f);
    f.signal.addEventListener("abort", () => this.stop(f), { once: true });
    const actual = this.execute(f, domain, work);
    void actual.then(
      () => {
        f.workSettled = true;
        this.release(f);
      },
      () => {
        f.workSettled = true;
        this.release(f);
      },
    );
    return foreground(f, actual);
  }
  private async execute(
    f: Facts,
    domain: Domain,
    work: (access: ControlledReadAccess) => Promise<AttachmentReadResponse>,
  ): Promise<AttachmentReadResponse> {
    let result: AttachmentReadResponse;
    const fresh = async () =>
      this.stage(f, domain, async (c) => {
        const selected = await domain.select(c, f.actor);
        this.validate(f, selected);
        return selected;
      });
    try {
      await this.stage(f, domain, (c) => domain.rate(c, f.actor));
      const selected = await fresh();
      f.selected = Object.freeze({
        ...selected,
        object: Object.freeze({
          ...selected.object,
          locator: Object.freeze({ ...selected.object.locator }),
        }),
      });
      result = await work({
        signal: f.signal,
        selected: f.selected,
        ticket: (phase) => {
          this.check(f);
          if (phase !== "HEAD" && phase !== "GET") return fail();
          if (phase === "HEAD") {
            if (f.headIssued) return fail();
            f.headIssued = true;
          } else {
            if (f.entry.method !== "GET" || !f.headValid || f.getIssued)
              return fail();
            f.getIssued = true;
          }
          const observation = createReadTransferObservation(
            f.signal,
            async () => {
              await fresh();
              this.check(f);
            },
            (value) => {
              this.check(f);
              if (!isDeepStrictEqual(value, f.selected!.object)) return fail();
              if (phase === "HEAD") f.headValid = true;
              else f.getValid = true;
            },
          );
          this.retain(f, observation.closed);
          return observation.ticket;
        },
      });
      this.check(f);
      if (!f.headValid || (f.entry.method === "GET" && !f.getValid))
        return fail();
      f.body = result.body;
      if (f.body) {
        const body = f.body;
        this.retain(
          f,
          new Promise<void>((resolve) => {
            body.once("close", resolve);
            if (body.closed) resolve();
          }),
        );
      }
      Object.freeze(result.headers);
      Object.freeze(result);
      responses.set(result, {
        context: f.context as ControlledReadContext,
        consume: (send) => {
          if (f.handoffStarted) return fail();
          f.handoffStarted = true;
          const actual = (async () => {
            try {
              await fresh();
              this.check(f);
              const original = send();
              this.retain(f, original);
              await original;
              this.check(f);
            } catch (error) {
              f.failure = error;
              this.stop(f);
              throw error;
            } finally {
              f.handoffSettled = true;
              clearTimeout(f.timer);
              f.retired = true;
              this.release(f);
            }
          })();
          this.retain(f, actual);
          return foreground(f, actual);
        },
      });
      return result;
    } catch (error) {
      f.failure = error;
      f.handoffSettled = true;
      this.stop(f);
      throw error;
    }
  }
  runMetadata(
    context: ControlledMetadataContext,
    attachmentId: string,
    domain: {
      refresh: () => Promise<string | null>;
      rate: (c: SqlClient, actor: string) => Promise<void>;
      select: (c: SqlClient, actor: string) => Promise<AttachmentDraftStatus>;
    },
    externalSignal?: AbortSignal,
  ): Promise<AttachmentDraftStatus> {
    const f = this.contexts.get(context);
    if (
      !f ||
      f.entry.kind !== "METADATA" ||
      f.entry.attachmentId !== attachmentId ||
      f.actor === null ||
      f.used ||
      this.live.size >= this.entries.size
    )
      return Promise.reject(new AttachmentInitiationUnavailable());
    f.used = true;
    if (externalSignal) f.signal = AbortSignal.any([f.signal, externalSignal]);
    this.live.add(f);
    f.signal.addEventListener("abort", () => this.stop(f), { once: true });
    const actual = this.executeMetadata(f, domain);
    void actual.then(
      () => {
        f.workSettled = true;
        this.release(f);
      },
      () => {
        f.workSettled = true;
        this.release(f);
      },
    );
    return foreground(f, actual);
  }
  private async executeMetadata(
    f: Facts,
    domain: {
      refresh: () => Promise<string | null>;
      rate: (c: SqlClient, actor: string) => Promise<void>;
      select: (c: SqlClient, actor: string) => Promise<AttachmentDraftStatus>;
    },
  ): Promise<AttachmentDraftStatus> {
    const select = () =>
      this.stage(f, domain, async (c) =>
        metadataProjectionEnvelope(
          await domain.select(c, f.actor!),
          f.entry.attachmentId,
          f.entry.format,
        ),
      );
    try {
      await this.stage(f, domain, (c) => domain.rate(c, f.actor!));
      const projection = await select();
      if (projection.bytes > f.entry.schemaOutputLimit!) return fail();
      const data = projection.data as AttachmentDraftStatus;
      metadataResponses.set(data, {
        context: f.context as ControlledMetadataContext,
        consume: (send) => {
          if (f.handoffStarted) return fail();
          f.handoffStarted = true;
          const actual = (async () => {
            try {
              const current = await select();
              if (
                current.serialized !== projection.serialized ||
                current.bytes > f.entry.schemaOutputLimit!
              )
                return fail();
              this.check(f);
              const original = send(projection.serialized, f.signal);
              this.retain(f, original);
              await original;
              this.check(f);
            } catch (error) {
              f.failure = error;
              this.stop(f);
              throw error;
            } finally {
              f.handoffSettled = true;
              clearTimeout(f.timer);
              f.retired = true;
              this.release(f);
            }
          })();
          this.retain(f, actual);
          return foreground(f, actual);
        },
      });
      return data;
    } catch (error) {
      f.failure = error;
      f.handoffSettled = true;
      this.stop(f);
      throw error;
    }
  }
}
