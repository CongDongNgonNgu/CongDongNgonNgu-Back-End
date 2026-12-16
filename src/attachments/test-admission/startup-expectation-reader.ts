import {diagnosticDeploymentProfile} from './diagnostic-runtime-identity';
import { createFreshnessCostObserver, type FreshnessCostSnapshot } from "./freshness-cost-observer";
import { preflightDiagnosticDatabase } from "./diagnostic-database-preflight";
import {
  createOriginalDiagnosticHttpRuntime,
  type OriginalStartupRuntimeCapsule,
  type OriginalStartupApplicationCapsule,
  type OriginalDiagnosticApplication,
  promoteOriginalDiagnosticHttpRuntime,
} from "./diagnostic-http-runtime";
import {
  DiagnosticProcessBoot,
  restrictDiagnosticBootDeadline,
} from "./diagnostic-process-boot";
import { randomUUID } from "node:crypto";
import { types } from "node:util";
import { captureColdInputs } from "./cold-inputs";
import { compileColdPinnedManifest, type ColdManifestCompilation } from "./cold-manifest-compiler";
import { currentDiagnosticColdInputs } from "./diagnostic-process-inputs";
import {
  createDiagnosticPgOwner,
  type DiagnosticPgClosure,
} from "./diagnostic-pg-owner";
import { validateColdPinnedIdentity, validateEnvelopeValue, type ColdActivationInputs } from "./guard";
const {
  validatedTestTarget,
} = require("../../../scripts/phase30-sql-target.cjs");
const OriginalBoot = DiagnosticProcessBoot;
const restrictBootDeadline = restrictDiagnosticBootDeadline;
const stopBoot = DiagnosticProcessBoot.prototype.stop;
const startBoot = DiagnosticProcessBoot.prototype.start;
const activateBoot = DiagnosticProcessBoot.prototype.activate;
const bootIdentity = DiagnosticProcessBoot.prototype.identity;
const bootState = Object.getOwnPropertyDescriptor(
  DiagnosticProcessBoot.prototype,
  "state",
)!.get!;
const fixedDatabasePreflight = preflightDiagnosticDatabase;
const observeBootStopped = DiagnosticProcessBoot.prototype.observeStopped;
const observeBootClose =
  DiagnosticProcessBoot.prototype.observeRunShutdownClose;
declare const bootBindingBrand: unique symbol;
export interface StartupBootBinding {
  readonly [bootBindingBrand]: true;
}
export interface StartupBootClaim {
  readonly boot: DiagnosticProcessBoot;
  readonly binding: StartupBootBinding;
}
// No SQL inspector/writer escapes: a future fixed assembly must consume this original pair.
const bootBindings = new WeakMap<
  StartupBootBinding,
  {
    boot: DiagnosticProcessBoot;
    sql: ReturnType<typeof createDiagnosticPgOwner>["sql"];
    identity: Readonly<StartupWaitingIdentity>;
    processorResourcesSha256: string;
    prepare: () => Promise<void>;
  }
>();
type StartupReader = NonNullable<
  ReturnType<typeof createDiagnosticStartupExpectation>
>;
interface ReaderOriginal {
  reader: StartupReader;
  sql: ReturnType<typeof createDiagnosticPgOwner>["sql"];
  identity: Readonly<StartupWaitingIdentity>;
  signal: AbortSignal;
  live: () => void;
  pg: ReturnType<typeof createDiagnosticPgOwner>;
  deadline: () => number;
  applicationJoined: boolean;
  freshnessCost: () => FreshnessCostSnapshot;
}
// Only the genuine factory below writes these maps; no public registration/redeemer.
const privateReaderOriginals = new WeakMap<object, ReaderOriginal>();
const startupCapsules = new WeakMap<object, ReaderOriginal>();
const applicationCapsules = new WeakMap<
  object,
  {
    original: ReaderOriginal;
    waiting: OriginalStartupRuntimeCapsule;
    binding: StartupBootBinding;
    boot: DiagnosticProcessBoot;
    ticket: import("./diagnostic-process-boot").DiagnosticCompositionTicket;
  }
>();
const createWaitingOwner = createOriginalDiagnosticHttpRuntime;
const promoteApplication = promoteOriginalDiagnosticHttpRuntime;
const waitingOwners = new Set<object>();
const unavailable = (): Error => Error("TEST_STARTUP_EXPECTATION");
const fail = (): never => {
  throw unavailable();
};
const fields = [
  "waitingNonce",
  "runId",
  "activationId",
  "sourceSha",
  "manifestSha256",
  "service",
  "branch",
  "notBefore",
  "expiresAt",
] as const;
export interface StartupWaitingIdentity {
  readonly schema: 1;
  readonly waitingNonce: string;
  readonly runId: string;
  readonly activationId: string;
  readonly sourceSha: string;
  readonly manifestSha256: string;
  readonly service: string;
  readonly branch: string;
  readonly notBefore: string;
  readonly expiresAt: string;
}
export interface StartupExpectation extends StartupWaitingIdentity {
  readonly schema: 1;
  readonly expectedDeploymentId: string;
  readonly processorResourcesSha256: string;
  readonly observedAt: string;
}
declare const deliveryBrand: unique symbol;
export interface StartupExpectationDelivery {
  readonly [deliveryBrand]: true;
}
export interface StartupExpectationOptions {
  readonly activation: NonNullable<ColdActivationInputs["activation"]>;
  readonly manifest: Buffer;
  readonly config: NonNullable<ColdActivationInputs["config"]>;
}
function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail();
  const names = Reflect.ownKeys(value);
  if (
    names.length !== keys.length ||
    names.some((k) => typeof k !== "string" || !keys.includes(k))
  )
    return fail();
  const out: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d?.enumerable || !("value" in d)) return fail();
    out[key] = d.value;
  }
  return out;
}
function canonical(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  )
    return fail();
  const n = Date.parse(value);
  if (!Number.isFinite(n) || new Date(n).toISOString() !== value) return fail();
  return n;
}
// Exact reviewed proposed table shape. Installation is external and never performed here.
export const STARTUP_EXPECTATION_SELECT = `SELECT jsonb_build_object(
 'schema',e.schema,'waitingNonce',e.waiting_nonce::text,'runId',e.run_id::text,
 'activationId',e.activation_id::text,'sourceSha',e.source_sha,'manifestSha256',e.manifest_sha256,
 'service',e.service,'branch',e.branch,
 'notBefore',to_char(e.not_before AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'expiresAt',to_char(e.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'expectedDeploymentId',e.expected_deployment_id,
 'processorResourcesSha256',e.processor_resources_sha256,
 'observedAt',to_char(e.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS entry,
 clock_timestamp() AS observed_at
 FROM phase30_test_execution.startup_expectations e
 WHERE e.waiting_nonce=$1::uuid AND e.run_id=$2::uuid AND e.activation_id=$3::uuid
 AND e.source_sha=$4 AND e.manifest_sha256=$5 AND e.service=$6 AND e.branch=$7
 AND e.not_before=$8::timestamptz AND e.expires_at=$9::timestamptz`;
function foreground<T>(actual: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(unavailable());
    signal.addEventListener("abort", abort, { once: true });
    actual.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        signal.aborted ? reject(unavailable()) : resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}
/** Delivery-only source primitive. No boot/SQL/provider grant escapes this owner. */
export function createDiagnosticStartupExpectation(
  options?: StartupExpectationOptions,
) {
  if (options === undefined || options === null) return null;
  let original: ColdActivationInputs;
  let structural: ColdManifestCompilation;
  let deadline: number;
  let identity: Readonly<StartupWaitingIdentity>;
  let connectionString: string;
  try {
    if (
      typeof options !== "object" ||
      types.isProxy(options) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(options))
    )
      return fail();
    const activation = Object.getOwnPropertyDescriptor(options, "activation");
    if (activation && (!activation.enumerable || !("value" in activation)))
      return fail();
    if (!activation || activation.value === undefined) return null;
    const r = record(options, ["activation", "manifest", "config"]),
      started = performance.now();
    const captured = captureColdInputs(
      currentDiagnosticColdInputs(r as ColdActivationInputs),
    );
    if (!captured) return fail();
    const cold = compileColdPinnedManifest(captured);
    if (!cold) return fail();
    structural = cold;
    original = captured;
    const d = cold.declarations,
      env = d.envelope;
    deadline = started + Date.parse(env.expiresAt) - captured.nowMs! - 1;
    if (
      performance.now() >= deadline ||
      Date.now() >= Date.parse(env.expiresAt) ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
    )
      return fail();
    connectionString = process.env.DATABASE_URL!;
    if (typeof connectionString !== "string") return fail();
    if (validatedTestTarget(connectionString).local) return fail();
    identity = Object.freeze({
      schema: 1 as const,
      waitingNonce: randomUUID(),
      runId: env.runId,
      activationId: env.activationId,
      sourceSha: d.sourceSha,
      manifestSha256: d.manifestSha256,
      service: d.runtimeIdentity?.service??"srv-dahnerh594qs73fp3420",
      branch: "dev",
      notBefore: env.notBefore,
      expiresAt: env.expiresAt,
    });
  } catch {
    return fail();
  }
  const pg = createDiagnosticPgOwner({ connectionString }),
    abort = new AbortController();
  const tasks = new Set<Promise<unknown>>();
  let stopped = false,
    debt = false,
    reading = false,
    consumed = false;
  let delivery: StartupExpectationDelivery | undefined,
    delivered: Readonly<StartupExpectation> | undefined;
  let final: Promise<DiagnosticPgClosure> | undefined;
  let ownedBoot: DiagnosticProcessBoot | undefined;
  // Observation freshness restricts delivery only, never the immutable run window.
  let observationDeadline: number | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    abort.abort();
    if (ownedBoot) stopBoot.call(ownedBoot);
  };
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(
      stop,
      Math.max(
        0,
        Math.min(deadline, observationDeadline ?? Infinity) - performance.now(),
      ),
    );
    timer.unref();
  };
  function latchResourceDebt() {
    if (pg.snapshot().state === "DEBT") {
      debt = true;
      stop();
    }
  }
  const freshnessCost = createFreshnessCostObserver();
  function live() {
    const finishObservation = freshnessCost.begin();
    let observationFailed = true;
    try {
      latchResourceDebt();
      if (
        stopped ||
        abort.signal.aborted ||
        performance.now() >=
          Math.min(deadline, observationDeadline ?? Infinity) ||
        Date.now() >= Date.parse(identity.expiresAt) ||
        Date.now() < Date.parse(identity.notBefore)
      ) {
        stop();
        return fail();
      }
      try {
        if (
          process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
          process.env.DATABASE_URL !== connectionString
        )
          return fail();
        const now = currentDiagnosticColdInputs(original);
        const checked = validateColdPinnedIdentity(now, identity.sourceSha, identity.manifestSha256,structural.declarations.runtimeIdentity);
        if (!checked) return fail();
        validateEnvelopeValue(structural.declarations.envelope, checked.nowMs);
      } catch {
        stop();
        return fail();
      }
      observationFailed = false;
    } finally {
      finishObservation(observationFailed);
    }
  }
  function parse(
    value: unknown,
    server: unknown,
    started: number,
  ): Readonly<StartupExpectation> {
    const r = record(value, [
      "schema",
      ...fields,
      "expectedDeploymentId",
      "processorResourcesSha256",
      "observedAt",
    ]);
    if (
      r.schema !== 1 ||
      fields.some((k) => r[k] !== identity[k]) ||
      typeof r.expectedDeploymentId !== "string" ||
      diagnosticDeploymentProfile(r.expectedDeploymentId).service!==identity.service ||
      (structural.declarations.runtimeIdentity!==undefined&&r.expectedDeploymentId!==structural.declarations.runtimeIdentity.deploymentId) ||
      typeof r.processorResourcesSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(r.processorResourcesSha256)
    )
      return fail();
    if (!(server instanceof Date) || types.isProxy(server)) return fail();
    const dbNow = Date.prototype.getTime.call(server),
      observed = canonical(r.observedAt);
    if (
      !Number.isFinite(dbNow) ||
      dbNow < canonical(r.notBefore) ||
      dbNow >= canonical(r.expiresAt) ||
      observed > dbNow ||
      dbNow - observed > 300000
    )
      return fail();
    deadline = Math.min(deadline, started + canonical(r.expiresAt) - dbNow - 1);
    observationDeadline = Math.min(
      observationDeadline ?? Infinity,
      started + 300000 - (dbNow - observed) - 1,
    );
    arm();
    return Object.freeze(r) as unknown as Readonly<StartupExpectation>;
  }
  arm();
  const reader = Object.freeze({
    identity: () => identity,
    snapshot: () =>
      Object.freeze({
        state: debt
          ? "DEBT"
          : stopped
            ? tasks.size
              ? "STOPPING"
              : "STOPPED"
            : consumed
              ? "CONSUMED"
              : delivery
                ? "DELIVERED"
                : reading
                  ? "READING"
                  : "WAITING",
        pendingOriginalTasks: tasks.size,
        pg: pg.snapshot(),
      }),
    read(): Promise<StartupExpectationDelivery | null> {
      try {
        live();
        if (reading || delivery || consumed || debt)
          return Promise.reject(unavailable());
      } catch {
        return Promise.reject(unavailable());
      }
      reading = true;
      // Register this exact original task before the first driver dispatch can reenter.
      let resolveActual!: (value: Readonly<StartupExpectation> | null) => void;
      let rejectActual!: (error: unknown) => void;
      const actual = new Promise<Readonly<StartupExpectation> | null>(
        (resolve, reject) => {
          resolveActual = resolve;
          rejectActual = reject;
        },
      );
      tasks.add(actual);
      void actual.then(
        () => {
          tasks.delete(actual);
          reading = false;
        },
        () => {
          tasks.delete(actual);
          reading = false;
        },
      );
      const operation = (async () => {
        const client = await pg.sql.connect();
        let began = false,
          commitAttempted = false;
        try {
          live();
          await client.query("BEGIN READ ONLY");
          began = true;
          live();
          await client.query("SET LOCAL statement_timeout='2000ms'");
          live();
          await client.query("SET LOCAL lock_timeout='500ms'");
          live();
          const started = performance.now();
          const result = await client.query(
            STARTUP_EXPECTATION_SELECT,
            fields.map((k) => identity[k]),
          );
          live();
          if (result.rows.length > 1) return fail();
          const value = result.rows.length
            ? parse(result.rows[0].entry, result.rows[0].observed_at, started)
            : null;
          live();
          commitAttempted = true;
          await client.query("COMMIT");
          began = false;
          live();
          return value;
        } catch {
          if (commitAttempted && began) debt = true;
          if (began) {
            try {
              await client.query("ROLLBACK");
            } catch {
              debt = true;
            }
          }
          throw unavailable();
        } finally {
          try {
            client.release();
          } catch {
            debt = true;
            throw unavailable();
          }
        }
      })();
      void operation.then(resolveActual, (error) => {
        latchResourceDebt();
        rejectActual(error);
      });
      return foreground(actual, abort.signal).then(
        (value) => {
          live();
          if (!value) return null;
          delivered = value;
          delivery = Object.freeze({}) as StartupExpectationDelivery;
          return delivery;
        },
        () => {
          throw unavailable();
        },
      );
    },
    claimDelivery(
      token: StartupExpectationDelivery,
    ): Readonly<StartupExpectation> {
      live();
      if (!delivery || token !== delivery || consumed || !delivered)
        return fail();
      consumed = true;
      delivery = undefined;
      return delivered;
    },
    claimBoot(token: StartupExpectationDelivery): Readonly<StartupBootClaim> {
      live();
      if (
        !delivery ||
        token !== delivery ||
        consumed ||
        !delivered ||
        ownedBoot
      )
        return fail();
      consumed = true;
      delivery = undefined;
      try {
        // Fixed genuine constructor and same private SQL owner; no caller expected ID/factory.
        ownedBoot = new OriginalBoot({
          pool: pg.sql,
          manifest: original.manifest!,
          activation: {
            ...original.activation!,
            expectedDeploymentId: delivered.expectedDeploymentId,
          },
          config: original.config!,
        });
        restrictBootDeadline(ownedBoot, deadline);
        live();
        const binding = Object.freeze({}) as StartupBootBinding;
        bootBindings.set(binding, {
          boot: ownedBoot,
          sql: pg.sql,
          identity,
          processorResourcesSha256: delivered.processorResourcesSha256,
          prepare: (() => {
            let attempted = false;
            return (): Promise<void> => {
              try {
                live();
                if (attempted) return Promise.reject(unavailable());
                attempted = true;
              } catch {
                return Promise.reject(unavailable());
              }
              // Register the exact source-file/SQL original before invoking the fixed helper.
              let resolveActual!: () => void,
                rejectActual!: (error: unknown) => void;
              const actual = new Promise<void>((resolve, reject) => {
                resolveActual = resolve;
                rejectActual = reject;
              });
              tasks.add(actual);
              void actual.then(
                () => tasks.delete(actual),
                () => tasks.delete(actual),
              );
              const operation = (async () => {
                await fixedDatabasePreflight(pg.sql, abort.signal, deadline);
                live();
                await startBoot.call(ownedBoot!);
                live();
              })();
              void operation.then(resolveActual, () => {
                // Any helper rejection can retain original FileHandle debt outside PG.
                debt = true;
                stop();
                rejectActual(unavailable());
              });
              return foreground(actual, abort.signal);
            };
          })(),
        });
        // Freshness applies at redemption, not to the later independent Boot receipt.
        observationDeadline = undefined;
        arm();
        return Object.freeze({ boot: ownedBoot, binding });
      } catch {
        debt = true;
        stop();
        return fail();
      }
    },
    stop,
    finishResourcePhase(): Promise<DiagnosticPgClosure> {
      stop();
      final ??= Promise.allSettled([...tasks]).then(async () => {
        if (ownedBoot) {
          const stoppedBoot = await observeBootStopped.call(ownedBoot);
          if (
            stoppedBoot.uncertain ||
            (stoppedBoot.state === "DEBT" &&
              (!stoppedBoot.compositionExported ||
                !privateReaderOriginals.get(reader)?.applicationJoined))
          )
            debt = true;
          // Exported users are not joined by Boot task bookkeeping. Keep this owner retained.
          if (
            stoppedBoot.compositionExported &&
            !privateReaderOriginals.get(reader)?.applicationJoined
          ) {
            debt = true;
            return fail();
          }
        }
        // Old stopped receipts intentionally do not cover a later admitted cleanup close.
        const closing = ownedBoot
          ? observeBootClose.call(ownedBoot)
          : undefined;
        if (closing) {
          try {
            await closing;
          } catch {
            debt = true;
          }
        }
        const receipt = await pg.finishResourcePhase();
        if (debt) return fail();
        return receipt;
      });
      void final.catch(() => {});
      return final;
    },
  });
  privateReaderOriginals.set(reader, {
    reader,
    sql: pg.sql,
    identity,
    signal: abort.signal,
    live,
    pg,
    deadline: () => deadline,
    applicationJoined: false,
    freshnessCost: freshnessCost.snapshot,
  });
  return reader;
}

/** Observation-only lookup: no live/authority/SQL access or public reader shape change. */
export function diagnosticApplicationFreshnessCost(candidate: unknown): FreshnessCostSnapshot | undefined {
  if (!candidate || typeof candidate !== "object") return undefined;
  return applicationCapsules.get(candidate)?.original.freshnessCost();
}

/** Fixed same-owner preflight then original Boot.start. No caller approval/resource data. */
export function prepareDiagnosticBoot(
  binding: StartupBootBinding,
): Promise<void> {
  const f = bootBindings.get(binding);
  return f ? f.prepare() : Promise.reject(unavailable());
}
/** Read-only exact original capsule assertion. No SQL/capability data is returned. */
export function assertOriginalStartupRuntimeCapsule(candidate: unknown): void {
  if (!candidate || typeof candidate !== "object") return fail();
  const f = startupCapsules.get(candidate);
  if (!f || privateReaderOriginals.get(f.reader) !== f) return fail();
  f.live();
}
/** Exact private application provenance only; no mutable resource access or registration. */
export function assertOriginalStartupApplicationCapsule(
  candidate: unknown,
): void {
  if (!candidate || typeof candidate !== "object") return fail();
  const fact = applicationCapsules.get(candidate);
  if (
    !fact ||
    startupCapsules.get(fact.waiting) !== fact.original ||
    bootBindings.get(fact.binding)?.boot !== fact.boot ||
    privateReaderOriginals.get(fact.original.reader) !== fact.original
  )
    return fail();
  fact.original.live();
  if (bootState.call(fact.boot) !== "ACTIVE") return fail();
}
declare const waitingClosureBrand: unique symbol;
export interface DiagnosticWaitingClosure {
  readonly [waitingClosureBrand]: true;
}
/** Fixed diagnostic assembly; no caller receipt, app, handler, pool, or activation callback. */
export async function startDiagnosticRuntime(
  options?: StartupExpectationOptions,
) {
  const candidate = createDiagnosticStartupExpectation(options);
  if (!candidate) return null;
  const reader = candidate;
  const f = privateReaderOriginals.get(reader)!;
  const capsule: OriginalStartupRuntimeCapsule = Object.freeze({
    reader,
    sql: f.sql,
    identity: f.identity,
    signal: f.signal,
  });
  startupCapsules.set(capsule, f);
  let http: ReturnType<typeof createOriginalDiagnosticHttpRuntime> | undefined;
  let application: OriginalDiagnosticApplication | undefined;
  let loop: Promise<void> = Promise.resolve();
  let receipt: DiagnosticWaitingClosure | undefined,
    debt = false,
    stopStarted = false;
  let resolveClosure!: (value: DiagnosticWaitingClosure) => void,
    rejectClosure!: (error: unknown) => void;
  const originalClosure = new Promise<DiagnosticWaitingClosure>(
    (resolve, reject) => {
      resolveClosure = resolve;
      rejectClosure = reject;
    },
  );
  void originalClosure.catch(() => {});
  let finishConstruction: (() => void) | undefined;
  let construction: Promise<void> = Promise.resolve();
  const retained: {
    reader: StartupReader;
    http?: ReturnType<typeof createOriginalDiagnosticHttpRuntime>;
    closure: Promise<DiagnosticWaitingClosure>;
  } = { reader, closure: originalClosure };
  function stop(): Promise<DiagnosticWaitingClosure> {
    if (!stopStarted) {
      // Register stop before reader.abort can reenter through the original HTTP signal.
      stopStarted = true;
      reader.stop();
      const actual = (async () => {
        // A synchronous factory can stop before returning its original HTTP owner.
        await construction;
        await Promise.allSettled([loop]);
        if (application) {
          const closed = await application.stop();
          application.inspectClosure(closed);
          f.applicationJoined = true;
        }
        if (http) {
          const closed = await http.stop();
          http.inspectClosure(closed);
        }
        await reader.finishResourcePhase();
        receipt = Object.freeze({}) as DiagnosticWaitingClosure;
        process.removeListener("SIGTERM", onTerm);
        waitingOwners.delete(retained);
        return receipt;
      })();
      void actual.then(resolveClosure, (error) => {
        debt = true;
        rejectClosure(error);
      });
    }
    return originalClosure;
  }
  const onTerm = () => {
    void stop();
  };
  process.once("SIGTERM", onTerm);
  f.signal.addEventListener(
    "abort",
    () => {
      void stop();
    },
    { once: true },
  );
  try {
    if (waitingOwners.size) return fail();
    waitingOwners.add(retained);
    assertOriginalStartupRuntimeCapsule(capsule);
    construction = new Promise<void>((resolve) => {
      finishConstruction = resolve;
    });
    try {
      http = createWaitingOwner(capsule);
      retained.http = http;
    } finally {
      finishConstruction!();
    }
    await http.ready;
    assertOriginalStartupRuntimeCapsule(capsule);
    const log = JSON.stringify({
      kind: "DIAGNOSTIC_WAITING",
      identity: f.identity,
    });
    if (Buffer.byteLength(log) > 2048) return fail();
    console.info(log);
    // Pre-enroll the private polling/promotion lifetime before its first dispatch.
    let loopDone!: () => void;
    loop = new Promise<void>((resolve) => {
      loopDone = resolve;
    });
    const pause = () =>
      new Promise<void>((resolve) => {
        if (f.signal.aborted) {
          resolve();
          return;
        }
        const done = () => {
          clearTimeout(timer);
          f.signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(
          done,
          Math.max(0, Math.min(250, f.deadline() - performance.now())),
        );
        f.signal.addEventListener("abort", done, { once: true });
        if (f.signal.aborted) done();
      });
    const polling = (async () => {
      let token: StartupExpectationDelivery | null = null;
      while (!token) {
        f.live();
        token = await reader.read();
        if (!token) await pause();
      }
      f.live();
      const claim = reader.claimBoot(token);
      await prepareDiagnosticBoot(claim.binding);
      f.live();
      const identity = bootIdentity.call(claim.boot);
      if (!identity) return fail();
      const bootLog = JSON.stringify({
        kind: "DIAGNOSTIC_BOOT_WAITING",
        identity,
      });
      if (Buffer.byteLength(bootLog) > 2048) return fail();
      console.info(bootLog);
      let ticket:
        import("./diagnostic-process-boot").DiagnosticCompositionTicket | null =
        null;
      while (!ticket) {
        f.live();
        ticket = await activateBoot.call(claim.boot);
        if (!ticket) await pause();
      }
      f.live();
      const binding = bootBindings.get(claim.binding)!;
      const appCapsule: OriginalStartupApplicationCapsule = Object.freeze({
        waiting: capsule,
        binding: claim.binding,
        boot: claim.boot,
        ticket,
        sql: f.sql,
        processorResourcesSha256: binding.processorResourcesSha256,
        signal: f.signal,
        deadline: f.deadline(),
        identity: f.identity,
        pg: f.pg,
      });
      applicationCapsules.set(appCapsule, {
        original: f,
        waiting: capsule,
        binding: claim.binding,
        boot: claim.boot,
        ticket,
      });
      assertOriginalStartupApplicationCapsule(appCapsule);
      application = promoteApplication(appCapsule);
      await application.ready;
      assertOriginalStartupApplicationCapsule(appCapsule);
    })();
    void polling.then(loopDone, () => {
      if (!f.signal.aborted) debt = true;
      loopDone();
      void stop();
    });
    return Object.freeze({
      identity: () => f.identity,
      snapshot: () =>
        Object.freeze({
          state:
            debt || http!.snapshot().state === "UNKNOWN"
              ? "DEBT"
              : receipt
                ? "CLOSED"
                : f.signal.aborted
                  ? "STOPPING"
                  : application?.snapshot().state === "ACTIVE"
                    ? "ACTIVE"
                    : "WAITING",
          http: http!.snapshot(),
          reader: reader.snapshot(),
        }),
      stop,
      observeOriginalClosure: () => originalClosure,
      inspectClosure(value: DiagnosticWaitingClosure) {
        if (!receipt || value !== receipt || debt) return fail();
        return "OWNED_DIAGNOSTIC_WAITING_CLOSED" as const;
      },
    });
  } catch (original) {
    const ending = stop();
    if (http?.snapshot().state === "UNKNOWN") throw original;
    try {
      await ending;
    } catch (cleanup) {
      throw new AggregateError(
        [original, cleanup],
        "DIAGNOSTIC_WAITING_START_DEBT",
      );
    }
    throw original;
  }
}
