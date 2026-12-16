import {diagnosticDeploymentProfile} from './diagnostic-runtime-identity';
import { currentDiagnosticColdInputs as current } from "./diagnostic-process-inputs";
import { AttachmentInitiationUnavailable } from "../initiation/attachment-initiation-error";
import {
  ImageProcessor,
  isOriginalImageProcessor,
} from "../processing/image-processor";
import {
  isControlledVideoProcessor,
  type ControlledVideoProcessor,
} from "../video-processing/controlled-video-processor";
import { ControlledSourceUploads } from "./controlled-source-upload";
import { ControlledCompletedUploadReplays } from "./controlled-completed-upload-replay";
import { ControlledFinalizeStatuses } from "./controlled-finalize-status";
import {
  ControlledTextFinalizations,
  ControlledImageFinalizations,
  ControlledVideoFinalizations,
} from "./controlled-text-finalize";
import { randomUUID } from "node:crypto";
import { types } from "node:util";
import type { SqlPool } from "../../common/sql.port";
import {
  compileColdPinnedManifest,
  type ColdManifestCompilation,
} from "./cold-manifest-compiler";
import { captureColdInputs } from "./cold-inputs";
import {validateColdPinnedIdentity,validateEnvelopeValue,type ColdActivationInputs} from "./guard";
import {
  validatePinnedDeclarations,
  type PinnedDeclarations,
} from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
import {
  ActivationControlRepository,
  parseControlTuple,
  type ControlTuple,
  type ControlSnapshot,
} from "./activation-control";
import { RunLedger, type ControlledActiveRun } from "./run-ledger";
const originalResourceLedgerOwnership=RunLedger.prototype.requireControlled;
// Captured original private-map inspection, never mutable instance callbacks.
const inspectSource =
  ControlledSourceUploads.prototype.inspectDiagnosticContext;
const inspectReplay =
  ControlledCompletedUploadReplays.prototype.inspectDiagnosticContext;
const inspectStatus =
  ControlledFinalizeStatuses.prototype.inspectDiagnosticContext;
const inspectProducer =
  ControlledTextFinalizations.prototype.inspectDiagnosticContext;
const inspectInitiation =
  RunLedger.prototype.inspectDiagnosticInitiationContext;
const closeControlledRun = RunLedger.prototype.closeControlled;
export type DiagnosticBootState =
  | "COLD"
  | "WAITING_RECEIPT"
  | "ACTIVATING"
  | "ACTIVE"
  | "STOPPING"
  | "STOPPED"
  | "DEBT";
export interface DiagnosticBootOptions {
  readonly pool: SqlPool;
  readonly manifest: Buffer;
  readonly activation: {
    readonly expectedSourceSha: string;
    readonly expectedManifestSha256: string;
    readonly expectedDeploymentId: string;
  };
  readonly config: NonNullable<ColdActivationInputs["config"]>;
}
declare const ticketBrand: unique symbol;
export interface DiagnosticCompositionTicket {
  readonly [ticketBrand]: true;
}
/** Internal composition only. Each actual route still needs its original SQL/native/ACL fences. */
export interface DiagnosticComposition {
  readonly ledger: RunLedger;
  readonly active: ControlledActiveRun;
  readonly declarations: PinnedDeclarations;
  readonly lowered: LoweredRequestPlan;
  readonly signal: AbortSignal;
}
declare const authorityBrand: unique symbol;
export interface DiagnosticServiceAuthority {
  readonly [authorityBrand]: true;
}
export interface DiagnosticServiceProcessors {
  readonly imageProcessor?: ImageProcessor;
  readonly videoProcessor?: ControlledVideoProcessor;
}
export interface DiagnosticServiceManagers {
  readonly source: ControlledSourceUploads;
  readonly replays?: ControlledCompletedUploadReplays;
  readonly text?: ControlledTextFinalizations;
  readonly image?: ControlledImageFinalizations;
  readonly video?: ControlledVideoFinalizations;
  readonly statuses?: ControlledFinalizeStatuses;
}
interface AuthorityFacts {
  readonly owner: Facts;
  readonly composition: DiagnosticComposition;
  readonly processors: DiagnosticServiceProcessors;
  readonly managers: Readonly<DiagnosticServiceManagers>;
  readonly admitted: WeakSet<object>;
}
/** Original boot task bookkeeping only, never a resource/global closure grant. */
export interface DiagnosticBootStopped {
  readonly state: "STOPPED" | "DEBT";
  readonly compositionExported: boolean;
  readonly uncertain: boolean;
}
interface Facts {
  stoppedObserver?: Promise<Readonly<DiagnosticBootStopped>>;
  resolveStopped?: (value: Readonly<DiagnosticBootStopped>) => void;
  stoppedReceipt?: Readonly<DiagnosticBootStopped>;
  cleanupClose?: Promise<void>;
  state: DiagnosticBootState;
  stopped: boolean;
  uncertain: boolean;
  exported: boolean;
  pending: number;
  attempted: boolean;
  abort: AbortController;
  tuple?: ControlTuple;
  input?: ColdActivationInputs;
  expectedDeploymentId?: string;
  cold?: ColdManifestCompilation;
  ledger?: RunLedger;
  controls?: ActivationControlRepository;
  deadline?: number;
  timer?: ReturnType<typeof setTimeout>;
  terminate?: () => void;
  ticket?: DiagnosticCompositionTicket;
  composition?: DiagnosticComposition;
}
const originals = new WeakMap<object, Facts>();
const claimedCompositions = new WeakMap<object, Facts>();
const authorities = new WeakMap<object, AuthorityFacts>();
const compositionAuthorities = new WeakMap<
  object,
  DiagnosticServiceAuthority
>();
declare const invocationBrand: unique symbol;
export interface DiagnosticServiceInvocation {
  readonly [invocationBrand]: true;
}
type Route = "INITIATE" | "UPLOAD" | "FINALIZE" | "STATUS";
interface InvocationFacts {
  readonly sourceCase?: "COMPLETE" | "INTERRUPTED" | "OVERLIMIT";
  readonly authority: AuthorityFacts;
  readonly manager: object;
  readonly context: object;
  readonly route: Route;
  readonly format: "TEXT" | "IMAGE" | "VIDEO";
  open: boolean;
}
const invocations = new WeakMap<object, InvocationFacts>();
const serviceFail = (): never => {
  throw new AttachmentInitiationUnavailable();
};
function requireAuthority(
  authority: DiagnosticServiceAuthority,
): AuthorityFacts {
  const a = authorities.get(authority);
  if (!a) return serviceFail();
  try {
    revalidate(a.owner);
    if (
      !a.owner.exported ||
      a.owner.composition !== a.composition ||
      a.owner.state !== "ACTIVE"
    )
      return serviceFail();
  } catch {
    stop(a.owner);
    return serviceFail();
  }
  return a;
}
interface Description {
  readonly attachmentId: string;
  readonly policyKey: string;
  readonly policyAttemptKey: string;
  readonly mode: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly initiationFingerprint?: string;
  readonly format?: string;
}
function begin(
  a: AuthorityFacts,
  manager: object,
  context: unknown,
  route: Route,
  description: Description,
): DiagnosticServiceInvocation {
  if (!context || typeof context !== "object" || a.admitted.has(context))
    return serviceFail();
  const c = a.composition,
    operation = c.declarations.operations.find(
      (o) => o.key === description.policyKey,
    ),
    policy = c.lowered.policies.find(
      (p) => p.policyKey === description.policyKey,
    ),
    instance = policy?.instances.find(
      (i) => i.policyAttemptKey === description.policyAttemptKey,
    ),
    attachment = c.declarations.inventory.attachments.find(
      (x) => x.id === description.attachmentId,
    );
  const kind =
    route === "INITIATE"
      ? "INITIATE"
      : route === "UPLOAD"
        ? "UPLOAD"
        : "FINALIZE";
  if (
    !operation ||
    operation.kind !== kind ||
    operation.attachmentId !== description.attachmentId ||
    !instance ||
    !attachment
  )
    return serviceFail();
  if (operation.principal.kind !== "ACTOR" ||
      description.actorId !== operation.principal.actorId ||
      description.sessionId !== operation.principal.sessionId ||
      (route !== "STATUS" && description.initiationFingerprint !== attachment.initiation.fingerprint))
    return serviceFail();
  const expected =
    route === "INITIATE"
      ? instance.initiationMode
      : route === "UPLOAD"
        ? (instance.sourceUploadMode ?? "CREATE_SOURCE")
        : (instance.finalizationMode ?? "PRODUCER");
  if (
    description.mode !== expected ||
    (route === "STATUS") !== (expected === "STATUS_ONLY") ||
    (description.format !== undefined &&
      description.format !== attachment.initiation.format)
  )
    return serviceFail();
  requireAuthorityForContinuation(a);
  const invocation = Object.freeze({}) as DiagnosticServiceInvocation;
  a.admitted.add(context);
  invocations.set(invocation, {
    authority: a,
    manager,
    context,
    route,
    format: attachment.initiation.format,
    sourceCase: operation.kind === "UPLOAD" ? operation.case : undefined,
    open: true,
  });
  return invocation;
}
function requireAuthorityForContinuation(a: AuthorityFacts): void {
  try {
    revalidate(a.owner);
    if (
      a.owner.state !== "ACTIVE" ||
      !a.owner.exported ||
      a.owner.composition !== a.composition
    )
      return serviceFail();
  } catch {
    stop(a.owner);
    return serviceFail();
  }
}
/** Initial entry only; the original manager remains the sole context consumer. */
export function beginDiagnosticInitiation(
  authority: DiagnosticServiceAuthority,
  ledger: RunLedger,
  context: unknown,
): DiagnosticServiceInvocation {
  const a = requireAuthority(authority);
  if (ledger !== a.composition.ledger) return serviceFail();
  return begin(
    a,
    ledger,
    context,
    "INITIATE",
    inspectInitiation.call(ledger, context, a.composition.active),
  );
}
export function beginDiagnosticSourceUpload(
  authority: DiagnosticServiceAuthority,
  manager: ControlledSourceUploads,
  context: unknown,
): DiagnosticServiceInvocation {
  const a = requireAuthority(authority);
  if (manager !== a.managers.source) return serviceFail();
  return begin(a, manager, context, "UPLOAD", inspectSource.call(manager, context, a.composition.active));
}
export function beginDiagnosticCompletedReplay(
  authority: DiagnosticServiceAuthority,
  manager: ControlledCompletedUploadReplays,
  context: unknown,
): DiagnosticServiceInvocation {
  const a = requireAuthority(authority);
  if (manager !== a.managers.replays) return serviceFail();
  return begin(
    a,
    manager,
    context,
    "UPLOAD",
    inspectReplay.call(manager, context, a.composition.active),
  );
}
export function beginDiagnosticFinalization(
  authority: DiagnosticServiceAuthority,
  manager:
    | ControlledTextFinalizations
    | ControlledImageFinalizations
    | ControlledVideoFinalizations,
  context: unknown,
): DiagnosticServiceInvocation {
  const a = requireAuthority(authority);
  if (
    !manager ||
    ![a.managers.text, a.managers.image, a.managers.video].includes(manager)
  )
    return serviceFail();
  return begin(
    a,
    manager,
    context,
    "FINALIZE",
    inspectProducer.call(
      manager as ControlledTextFinalizations,
      context,
      a.composition.active,
    ),
  );
}
export function beginDiagnosticStatus(
  authority: DiagnosticServiceAuthority,
  manager: ControlledFinalizeStatuses,
  context: unknown,
): DiagnosticServiceInvocation {
  const a = requireAuthority(authority);
  if (manager !== a.managers.statuses) return serviceFail();
  return begin(
    a,
    manager,
    context,
    "STATUS",
    inspectStatus.call(manager, context, a.composition.active),
  );
}
function forward(
  invocation: DiagnosticServiceInvocation,
  route: Route,
): InvocationFacts {
  const f = invocations.get(invocation);
  if (!f || !f.open || f.route !== route) return serviceFail();
  requireAuthorityForContinuation(f.authority);
  return f;
}
// Continuation checks do not repeat the already consumed unused-context predicate.
export function assertDiagnosticInitiationForward(
  i: DiagnosticServiceInvocation,
): void {
  forward(i, "INITIATE");
}
export function assertDiagnosticUploadForward(
  i: DiagnosticServiceInvocation,
): void {
  forward(i, "UPLOAD");
}
/** A negative intake declaration cannot acquire a source claim, even after a full-body substitution. */
export function assertDiagnosticSourcePublication(
  i: DiagnosticServiceInvocation,
): void {
  if (forward(i, "UPLOAD").sourceCase !== "COMPLETE") return serviceFail();
}
export function assertDiagnosticFinalizationForward(
  i: DiagnosticServiceInvocation,
): void {
  forward(i, "FINALIZE");
}
export function assertDiagnosticStatusForward(
  i: DiagnosticServiceInvocation,
): void {
  forward(i, "STATUS");
}
function format(
  i: DiagnosticServiceInvocation,
  route: Route,
  value: string,
): void {
  if (forward(i, route).format !== value) return serviceFail();
}
export function assertDiagnosticInitiationFormat(
  i: DiagnosticServiceInvocation,
  value: string,
): void {
  format(i, "INITIATE", value);
}
export function assertDiagnosticUploadFormat(
  i: DiagnosticServiceInvocation,
  value: string,
): void {
  format(i, "UPLOAD", value);
}
export function assertDiagnosticFinalizationFormat(
  i: DiagnosticServiceInvocation,
  value: string,
): void {
  format(i, "FINALIZE", value);
}
export function assertDiagnosticStatusFormat(
  i: DiagnosticServiceInvocation,
  value: string,
): void {
  format(i, "STATUS", value);
}
export function diagnosticInvocationSignal(
  i: DiagnosticServiceInvocation,
): AbortSignal {
  const f = invocations.get(i);
  if (!f) return serviceFail();
  return f.authority.composition.signal;
}
/** Seals forward checks only. Never releases original SQL/native/provider cleanup debt. */
export function closeDiagnosticInvocation(
  i: DiagnosticServiceInvocation,
): void {
  const f = invocations.get(i);
  if (!f) return serviceFail();
  f.open = false;
}

/** Original manager references only; this is not an execution/SQL grant. */
export function diagnosticServiceManagers(
  authority: DiagnosticServiceAuthority,
): Readonly<DiagnosticServiceManagers> {
  return requireAuthority(authority).managers;
}

const fail = (): never => {
  throw Error("TEST_DIAGNOSTIC_BOOT");
};
function plain(v: unknown): v is Record<string, unknown> {
  return (
    !!v &&
    typeof v === "object" &&
    !types.isProxy(v) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(v))
  );
}
function closed(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!plain(v)) return fail();
  const names = Reflect.ownKeys(v);
  if (
    names.length !== keys.length ||
    names.some((k) => typeof k !== "string" || !keys.includes(k))
  )
    return fail();
  const out = Object.create(null) as Record<string, unknown>;
  for (const k of keys) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d?.enumerable || !("value" in d)) return fail();
    out[k] = d.value;
  }
  return out;
}
function facts(owner: object): Facts {
  const f = originals.get(owner);
  if (!f) return fail();
  return f;
}
function settleStopped(f: Facts) {
  if (!f.stopped) return;
  f.state = f.pending
    ? "STOPPING"
    : f.uncertain || f.exported
      ? "DEBT"
      : "STOPPED";
  if (!f.pending && !f.stoppedReceipt) {
    f.stoppedReceipt = Object.freeze({
      state: f.state as "STOPPED" | "DEBT",
      compositionExported: f.exported,
      uncertain: f.uncertain,
    });
    f.resolveStopped?.(f.stoppedReceipt);
  }
}
function stop(f: Facts) {
  f.stopped = true;
  f.ticket = undefined;
  clearTimeout(f.timer);
  if (f.terminate) process.removeListener("SIGTERM", f.terminate);
  f.abort.abort();
  settleStopped(f);
}
function live(f: Facts) {
  if (f.stopped || f.abort.signal.aborted) return fail();
  if (
    f.tuple &&
    (Date.now() >= Date.parse(f.tuple.expiresAt) ||
      performance.now() >= f.deadline!)
  ) {
    stop(f);
    return fail();
  }
}
/** Foreground abort never settles or replaces the original SQL task observer. */
function observed<T>(f: Facts, work: () => Promise<T>): Promise<T> {
  f.pending++;
  let original: Promise<T>;
  try {
    original = Promise.resolve(work());
  } catch (error) {
    original = Promise.reject(error);
  }
  const actual = original.then(
    (value) => {
      f.pending--;
      settleStopped(f);
      return value;
    },
    (error) => {
      f.pending--;
      f.uncertain = true;
      settleStopped(f);
      throw error;
    },
  );
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(Error("TEST_DIAGNOSTIC_BOOT"));
    actual.then(
      (value) => {
        f.abort.signal.removeEventListener("abort", aborted);
        if (f.abort.signal.aborted) aborted();
        else resolve(value);
      },
      (error) => {
        f.abort.signal.removeEventListener("abort", aborted);
        reject(error);
      },
    );
    if (f.abort.signal.aborted) aborted();
    else f.abort.signal.addEventListener("abort", aborted, { once: true });
  });
}
function revalidate(f: Facts): ColdActivationInputs {
  live(f);
  const input = current(f.input!);
  const cold=f.cold;
  if(!cold)return fail();
  try {
    const checked=validateColdPinnedIdentity(input,cold.declarations.sourceSha,cold.declarations.manifestSha256,cold.declarations.runtimeIdentity);
    if(!checked)return fail();
    validateEnvelopeValue(cold.declarations.envelope,checked.nowMs);
  } catch {
    // Preserve the original cold compiler rejection contract.
    throw Error("TEST_ADMISSION_DECLARATIONS");
  }
  live(f);
  return input;
}
function freezeData(value: unknown): void {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeData(child);
    Object.freeze(value);
  }
}
function boundDeclarations(f: Facts, s: ControlSnapshot): PinnedDeclarations {
  const t = parseControlTuple(s.tuple);
  for (const k of Object.keys(f.tuple!) as (keyof ControlTuple)[])
    if (t[k] !== f.tuple![k]) return fail();
  const r = s.receipt;
  if (
    !r ||
    r.bootId !== f.tuple!.bootId ||
    r.manifestSha256 !== f.tuple!.manifestSha256 ||
    r.liveObserved !== true ||
    r.originalDisabledCommandObserved !== true ||
    r.allFourFlagsFalseObserved !== true ||
    s.consumedAt !== null
  )
    return fail();
  const input = revalidate(f);
  const declarations = validatePinnedDeclarations({
    ...input,
    activation: {
      ...input.activation!,
      expectedDeploymentId: f.expectedDeploymentId!,
    },
    receipt: {
      service: r.service,
      branch: r.branch,
      sha: r.sha,
      deploymentId: r.deploymentId,
      observedAt: r.observedAt,
    },
  });
  if (!declarations) return fail();
  return declarations;
}
/** Shrink-only internal composition boundary; never a new grant or clock override. */
export function restrictDiagnosticBootDeadline(
  owner: DiagnosticProcessBoot,
  deadline: number,
): void {
  const f = facts(owner);
  live(f);
  if (
    !f.tuple ||
    f.deadline === undefined ||
    typeof deadline !== "number" ||
    !Number.isFinite(deadline) ||
    deadline <= performance.now()
  )
    return fail();
  f.deadline = Math.min(f.deadline, deadline);
  clearTimeout(f.timer);
  f.timer = setTimeout(
    () => stop(f),
    Math.max(0, f.deadline! - performance.now()),
  );
  f.timer.unref();
}
/** Explicit TEST-only startup composition; never constructs ordinary Runtime, schema or providers.
 * Trusted pool must already be independently approved for the exact TEST target. Stored receipt
 * booleans record external operator procedure, not cryptographic deployment attestation. */
export class DiagnosticProcessBoot {
  constructor(options?: DiagnosticBootOptions) {
    try {
      if (options !== undefined && !plain(options)) return fail();
      const activation =
        options && Object.getOwnPropertyDescriptor(options, "activation");
      if (activation && (!activation.enumerable || !("value" in activation)))
        return fail();
      if (!activation || activation.value === undefined) {
        originals.set(this, {
          state: "COLD",
          stopped: false,
          uncertain: false,
          exported: false,
          pending: 0,
          attempted: false,
          abort: new AbortController(),
        });
        return;
      }
      const o = closed(options, ["pool", "manifest", "activation", "config"]);
      const a = closed(o.activation, [
        "expectedSourceSha",
        "expectedManifestSha256",
        "expectedDeploymentId",
      ]);
      if (
        typeof a.expectedDeploymentId !== "string" ||
        !/^((dep-[a-z0-9-]{1,80})|(vps-[a-f0-9]{32}))$/.test(a.expectedDeploymentId)
      )
        return fail();
      const started = performance.now();
      // The shared intrinsic-only capture must see the original Buffer before any copy.
      const input = captureColdInputs(
        current({
          activation: {
            expectedSourceSha: a.expectedSourceSha as string,
            expectedManifestSha256: a.expectedManifestSha256 as string,
          },
          manifest: o.manifest as Buffer,
          config: o.config as DiagnosticBootOptions["config"],
        }),
      );
      const cold = compileColdPinnedManifest(input!);
      if (!input || !cold) return fail();
      const envelope = cold.declarations.envelope;
      const profile=diagnosticDeploymentProfile(a.expectedDeploymentId);
      if(profile.service!==(cold.declarations.runtimeIdentity?.service??'srv-dahnerh594qs73fp3420')||(cold.declarations.runtimeIdentity&&a.expectedDeploymentId!==cold.declarations.runtimeIdentity.deploymentId))return fail();
      const deadline =
        started +
        Math.max(0, Date.parse(envelope.expiresAt) - input.nowMs! - 1);
      if (
        Date.now() >= Date.parse(envelope.expiresAt) ||
        performance.now() >= deadline
      )
        return fail();
      const tuple = parseControlTuple({
        runId: envelope.runId,
        activationId: envelope.activationId,
        sourceSha: cold.declarations.sourceSha,
        manifestSha256: cold.declarations.manifestSha256,
        service: profile.service,
        branch: "dev",
        deploymentId: a.expectedDeploymentId,
        bootId: randomUUID(),
        notBefore: envelope.notBefore,
        expiresAt: envelope.expiresAt,
      });
      const f: Facts = {
        state: "COLD",
        stopped: false,
        uncertain: false,
        exported: false,
        pending: 0,
        attempted: false,
        abort: new AbortController(),
        tuple,
        input,
        cold,
        expectedDeploymentId: a.expectedDeploymentId,
        ledger: new RunLedger(o.pool as SqlPool),
        controls: new ActivationControlRepository(o.pool as SqlPool),
        deadline,
      };
      originals.set(this, f);
      f.terminate = () => stop(f);
      process.once("SIGTERM", f.terminate);
      f.timer = setTimeout(
        () => stop(f),
        Math.max(0, f.deadline! - performance.now()),
      );
      f.timer.unref();
    } catch {
      return fail();
    }
  }
  get state(): DiagnosticBootState {
    const f = facts(this);
    if (
      !f.stopped &&
      f.tuple &&
      (Date.now() >= Date.parse(f.tuple.expiresAt) ||
        performance.now() >= f.deadline!)
    )
      stop(f);
    return f.state;
  }
  /** Sanitized exact correlation data for the independent observer; never a capability. */
  identity(): Readonly<ControlTuple> | null {
    return facts(this).tuple ?? null;
  }
  async start(): Promise<void> {
    const f = facts(this);
    if (!f.tuple) {
      live(f);
      return;
    }
    if (f.state !== "COLD" || f.pending) return fail();
    try {
      revalidate(f);
      await observed(f, () =>
        f.ledger!.prepare({
          ...lowerPinnedRequestPlan(f.cold!.declarations).prepared,
          activationControlRequired: true,
        }),
      );
      live(f);
      f.state = "WAITING_RECEIPT";
    } catch {
      stop(f);
      return fail();
    }
  }
  async activate(): Promise<DiagnosticCompositionTicket | null> {
    const f = facts(this);
    if (!f.tuple) {
      live(f);
      return null;
    }
    if (f.state !== "WAITING_RECEIPT" || f.pending || f.attempted)
      return fail();
    try {
      revalidate(f);
      f.state = "ACTIVATING";
      const stored = await observed(f, () =>
        f.controls!.inspectExact(f.tuple!),
      );
      live(f);
      if (
        stored === null ||
        (stored.state === "ARMED" && stored.runState === "PREPARED")
      ) {
        f.state = "WAITING_RECEIPT";
        return null;
      }
      if (stored.state !== "RECEIPT_STORED" || stored.runState !== "PREPARED")
        return fail();
      const declarations = boundDeclarations(f, stored),
        lowered = lowerPinnedRequestPlan(declarations);
      f.attempted = true;
      const active = await observed(f, () =>
        f.ledger!.activateControlled(f.tuple!),
      );
      // No capability is published after stop/expiry, even if the original SQL committed.
      try {
        revalidate(f);
      } catch {
        stop(f);
        return fail();
      }
      freezeData(lowered);
      live(f);
      f.composition = Object.freeze({
        ledger: f.ledger!,
        active,
        declarations,
        lowered,
        signal: f.abort.signal,
      });
      f.ticket = Object.freeze({}) as DiagnosticCompositionTicket;
      f.state = "ACTIVE";
      return f.ticket;
    } catch {
      stop(f);
      return fail();
    }
  }
  claimComposition(ticket: DiagnosticCompositionTicket): DiagnosticComposition {
    const f = facts(this);
    try {
      revalidate(f);
    } catch {
      stop(f);
      return fail();
    }
    if (
      f.state !== "ACTIVE" ||
      !f.ticket ||
      ticket !== f.ticket ||
      !f.composition ||
      f.exported
    )
      return fail();
    f.ticket = undefined;
    f.exported = true;
    claimedCompositions.set(f.composition, f);
    return f.composition;
  }
  /** Read-only original ACTIVE ownership check; no resource/publication grant. */
  inspectProcessorResources(composition:DiagnosticComposition){
    const f=facts(this);revalidate(f);
    if(f.state!=='ACTIVE'||!f.exported||f.composition!==composition||claimedCompositions.get(composition)!==f)return fail();
    originalResourceLedgerOwnership.call(composition.ledger,composition.active);
    return Object.freeze({sourceSha:f.tuple!.sourceSha,signal:f.abort.signal,deadline:f.deadline!});
  }
  /** Source-only internal service gate, minted only after this original composition claim. */
  claimServiceAuthority(
    composition: DiagnosticComposition,
    processors?: DiagnosticServiceProcessors,
  ): DiagnosticServiceAuthority {
    const f = facts(this);
    revalidate(f);
    if (
      !f.exported ||
      f.composition !== composition ||
      claimedCompositions.get(composition) !== f
    )
      return fail();
    const raw = processors === undefined ? {} : processors;
    if (!plain(raw)) return fail();
    const names = Reflect.ownKeys(raw);
    if (
      names.some(
        (k) =>
          typeof k !== "string" ||
          !["imageProcessor", "videoProcessor"].includes(k),
      )
    )
      return fail();
    const values = closed(raw, names as string[]),
      d = composition.declarations,
      p = composition.lowered;
    const producerFormats = new Set<string>();
    for (const policy of p.policies)
      for (const instance of policy.instances) {
        if (instance.finalizationMode !== "PRODUCER") continue;
        const operation = d.operations.find((o) => o.key === policy.policyKey);
        if (operation?.kind !== "FINALIZE") continue;
        const attachment = d.inventory.attachments.find(
          (a) => a.id === operation.attachmentId,
        );
        if (!attachment) return fail();
        producerFormats.add(attachment.initiation.format);
      }
    const needsImage = producerFormats.has("IMAGE"),
      needsVideo = producerFormats.has("VIDEO");
    if (
      needsImage !== names.includes("imageProcessor") ||
      needsVideo !== names.includes("videoProcessor") ||
      (needsImage && !isOriginalImageProcessor(values.imageProcessor)) ||
      (needsVideo && !isControlledVideoProcessor(values.videoProcessor))
    )
      return fail();
    const old = compositionAuthorities.get(composition);
    if (old) {
      const a = authorities.get(old)!;
      if (
        a.processors.imageProcessor !== values.imageProcessor ||
        a.processors.videoProcessor !== values.videoProcessor
      )
        return fail();
      return old;
    }
    RunLedger.prototype.requireControlled.call(
      composition.ledger,
      composition.active,
    );
    const captured = Object.freeze({
      ...values,
    }) as DiagnosticServiceProcessors;
    const managers: DiagnosticServiceManagers = {
      source: RunLedger.prototype.controlledSourceUploads.call(
        composition.ledger,
      ),
      ...(p.policies.some((q) =>
        q.instances.some((i) => i.sourceUploadMode === "COMPLETED_REPLAY"),
      )
        ? {
            replays: RunLedger.prototype.controlledCompletedUploadReplays.call(
              composition.ledger,
              d,
              p,
            ),
          }
        : {}),
      ...(producerFormats.has("TEXT")
        ? {
            text: RunLedger.prototype.controlledTextFinalizations.call(
              composition.ledger,
            ),
          }
        : {}),
      ...(needsImage
        ? {
            image: RunLedger.prototype.controlledImageFinalizations.call(
              composition.ledger,
              d,
              p,
              captured.imageProcessor!,
            ),
          }
        : {}),
      ...(needsVideo
        ? {
            video: RunLedger.prototype.controlledVideoFinalizations.call(
              composition.ledger,
              d,
              p,
              captured.videoProcessor!,
            ),
          }
        : {}),
      ...(p.policies.some((q) =>
        q.instances.some((i) => i.finalizationMode === "STATUS_ONLY"),
      )
        ? {
            statuses: RunLedger.prototype.controlledFinalizeStatuses.call(
              composition.ledger,
              d,
              p,
            ),
          }
        : {}),
    };
    revalidate(f);
    const token = Object.freeze({}) as DiagnosticServiceAuthority;
    authorities.set(token, {
      owner: f,
      composition,
      processors: captured,
      managers: Object.freeze(managers),
      admitted: new WeakSet<object>(),
    });
    compositionAuthorities.set(composition, token);
    return token;
  }
  /** Explicit cleanup ACK only. Caller separately joins admitted users before invoking. */
  closeRunForShutdown(): Promise<void> {
    const f = facts(this);
    if (f.cleanupClose) return f.cleanupClose;
    if (!f.stopped || !f.composition || !f.ledger)
      return Promise.reject(Error("TEST_DIAGNOSTIC_BOOT"));
    let yes!: () => void, no!: (error: unknown) => void;
    const original = new Promise<void>((resolve, reject) => {
      yes = resolve;
      no = reject;
    });
    void original.catch(() => {});
    f.cleanupClose = original;
    // Independent original terminal task: old observeStopped receipts do not cover this new phase.
    f.pending++;
    settleStopped(f);
    let actual: Promise<void>;
    try {
      actual = closeControlledRun.call(f.ledger, f.composition.active);
    } catch (error) {
      actual = Promise.reject(error);
    }
    void actual.then(
      () => {
        f.pending--;
        settleStopped(f);
        yes();
      },
      (error) => {
        f.pending--;
        f.uncertain = true;
        settleStopped(f);
        no(error);
      },
    );
    return original;
  }
  /** Read-only exact original cleanup lifetime, independent of an earlier stopped receipt. */
  observeRunShutdownClose(): Promise<void> | undefined {
    return facts(this).cleanupClose;
  }
  /** Resolves only on original stopped task settlement. Does not join composition users. */
  observeStopped(): Promise<Readonly<DiagnosticBootStopped>> {
    const f = facts(this);
    if (!f.stoppedObserver) {
      f.stoppedObserver = new Promise((resolve) => {
        f.resolveStopped = resolve;
      });
      settleStopped(f);
      if (f.stoppedReceipt) f.resolveStopped!(f.stoppedReceipt);
    }
    return f.stoppedObserver;
  }
  /** Immediate local sealing only; no DB close, pool end, global worker or fabricated drainage. */
  stop(): void {
    stop(facts(this));
  }
}
