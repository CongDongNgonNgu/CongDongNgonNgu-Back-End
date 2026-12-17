import {diagnosticRuntimeIdentity} from './diagnostic-runtime-identity';
import { types } from "node:util";
import type { StartupWaitingIdentity } from "./startup-expectation-reader";
type ClosedIdentity = Readonly<
  Pick<StartupWaitingIdentity, "runId" | "sourceSha" | "manifestSha256">
>;
/** Observation only: caller has already inspected the genuine native provider receipt.
 * No liveness/expiry check, resource operation, authorization or closure authority. */
export function emitDiagnosticProviderClosed(
  identity: ClosedIdentity,
  snapshot: unknown,
): void {
  try {
    const id = data(identity, ["runId", "sourceSha", "manifestSha256"]);
    if (
      !id ||
      typeof id.runId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        id.runId,
      ) ||
      typeof id.sourceSha !== "string" ||
      !/^[a-f0-9]{40}$/.test(id.sourceSha) ||
      typeof id.manifestSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(id.manifestSha256)
    )
      return;
    if(process.env.NODE_ENV!=="test")return;
    if(process.env.PHASE30_TEST_RUNTIME==='vps'){
      diagnosticRuntimeIdentity(process.env,id.sourceSha);
    }else if(process.env.PHASE30_TEST_RUNTIME!==undefined||process.env.PHASE30_TEST_ARTIFACT_SHA!==undefined||process.env.RENDER_SERVICE_ID!=='srv-dahnerh594qs73fp3420'||process.env.RENDER_GIT_BRANCH!=='dev')return;
    const value = data(snapshot, ["state", "sdk", "operations", "transport"]);
    if (!value || value.state !== "CLOSED") return;
    const sdk = data(value.sdk, [
        "total",
        "put",
        "head",
        "get",
        "delete",
        "other",
        "overflow",
        "unknown",
      ]),
      ops = data(value.operations, ["state", "pendingTasks", "pendingBodies"]),
      transport = data(value.transport, [
        "state",
        "pendingOriginalTasks",
        "requestsCreated",
        "socketsCreated",
        "liveRequests",
        "liveSockets",
      ]);
    if (
      !sdk ||
      !ops ||
      !transport ||
      sdk.overflow !== false ||
      sdk.unknown !== false
    )
      return;
    for (const key of ["total", "put", "head", "get", "delete", "other"])
      if (!count(sdk[key])) return;
    if (
      (sdk.put as number) +
        (sdk.head as number) +
        (sdk.get as number) +
        (sdk.delete as number) +
        (sdk.other as number) !==
      sdk.total
    )
      return;
    if (
      ops.state !== "KNOWN_OPERATION_TASKS_SETTLED" ||
      ops.pendingTasks !== 0 ||
      ops.pendingBodies !== 0 ||
      transport.state !== "CLOSED" ||
      transport.pendingOriginalTasks !== 0 ||
      transport.liveRequests !== 0 ||
      transport.liveSockets !== 0 ||
      !count(transport.requestsCreated) ||
      !count(transport.socketsCreated)
    )
      return;
    console.info(
      JSON.stringify({
        kind: "DIAGNOSTIC_PROVIDER_CLOSED",
        runId: id.runId,
        sourceSha: id.sourceSha,
        manifestSha256: id.manifestSha256,
        scope: "PROVIDER_ONLY_NOT_APPLICATION_SQL_OR_REMOTE_ABSENCE",
        originalClosureInspected: true,
        state: "CLOSED",
        sdk: {
          total: sdk.total,
          put: sdk.put,
          head: sdk.head,
          get: sdk.get,
          delete: sdk.delete,
          other: sdk.other,
          overflow: false,
          unknown: false,
        },
        operations: {
          state: "KNOWN_OPERATION_TASKS_SETTLED",
          pendingTasks: 0,
          pendingBodies: 0,
        },
        transport: {
          state: "CLOSED",
          pendingOriginalTasks: 0,
          requestsCreated: transport.requestsCreated,
          socketsCreated: transport.socketsCreated,
          liveRequests: 0,
          liveSockets: 0,
        },
      }),
    );
  } catch {
    /* Observation/snapshot formatting/logger failures never affect shutdown. */
  }
}
function count(v: unknown): v is number {
  return (
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 65536
  );
}
/** Reject unknown fields and all accessors before reading any native data slots. */
function data(
  v: unknown,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  if (!v || typeof v !== "object" || types.isProxy(v)) return;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return;
  const found = Reflect.ownKeys(v);
  if (
    found.length !== keys.length ||
    found.some((k) => typeof k !== "string" || !keys.includes(k))
  )
    return;
  const out: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(v, key);
    if (!d || !d.enumerable || !("value" in d)) return;
    out[key] = d.value;
  }
  return out;
}
