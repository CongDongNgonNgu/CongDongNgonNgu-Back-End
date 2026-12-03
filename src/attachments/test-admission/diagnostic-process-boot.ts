import { randomUUID } from "node:crypto";
import { types } from "node:util";
import type { Pool } from "pg";
import {
  compileColdPinnedManifest,
  type ColdManifestCompilation,
} from "./cold-manifest-compiler";
import { captureColdInputs } from "./cold-inputs";
import type { ColdActivationInputs } from "./guard";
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
export type DiagnosticBootState =
  | "COLD"
  | "WAITING_RECEIPT"
  | "ACTIVATING"
  | "ACTIVE"
  | "STOPPING"
  | "STOPPED"
  | "DEBT";
export interface DiagnosticBootOptions {
  readonly pool: Pool;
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
interface Facts {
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
const envKeys = [
  "NODE_ENV",
  "RENDER_SERVICE_ID",
  "RENDER_GIT_BRANCH",
  "RENDER_GIT_COMMIT",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "ATTACHMENTS_ENABLED",
  "ATTACHMENTS_IMAGE_ENABLED",
  "ATTACHMENTS_VIDEO_ENABLED",
  "ATTACHMENTS_TEXT_ENABLED",
] as const;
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
function current(input: ColdActivationInputs): ColdActivationInputs {
  const env: Record<string, string | undefined> = {};
  for (const k of envKeys) env[k] = process.env[k];
  return {
    ...input,
    env,
    platform: process.platform,
    arch: process.arch,
    execArgv: [...process.execArgv],
    nowMs: Date.now(),
  };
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
  if (!compileColdPinnedManifest(input)) return fail();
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
        !/^dep-[a-z0-9-]{1,80}$/.test(a.expectedDeploymentId)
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
        service: "srv-dahnerh594qs73fp3420",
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
        ledger: new RunLedger(o.pool as Pool),
        controls: new ActivationControlRepository(o.pool as Pool),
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
    return f.composition;
  }
  /** Immediate local sealing only; no DB close, pool end, global worker or fabricated drainage. */
  stop(): void {
    stop(facts(this));
  }
}
