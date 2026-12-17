import type {SqlClient,SqlPool} from '../../common/sql.port';
import { Pool, Client } from "pg";
import type { QueryResult, QueryResultRow } from "pg";
import { EventEmitter } from "node:events";
import { types } from "node:util";
const {
  validatedTestTarget,
} = require("../../../scripts/phase30-sql-target.cjs");
const constructPool = Pool,
  constructClient = Client,
  poolConnect = Pool.prototype.connect,
  poolEnd = Pool.prototype.end,
  clientConnect = Client.prototype.connect,
  clientQuery = Client.prototype.query,
  clientEnd = Client.prototype.end,
  on = EventEmitter.prototype.on;
export interface DiagnosticPgClient extends SqlClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
    signal?: AbortSignal,
  ): Promise<QueryResult<R>>;
  release(error?: Error | boolean): void;
}
/** Deliberately NOT a Pool: no callback/config queries, raw clients, end or mutable driver API. */
export interface DiagnosticPgSql extends SqlPool<DiagnosticPgClient> {
  connect(signal?: AbortSignal): Promise<DiagnosticPgClient>;
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
    signal?: AbortSignal,
  ): Promise<QueryResult<R>>;
}
declare const closureBrand: unique symbol;
export interface DiagnosticPgClosure {
  readonly [closureBrand]: true;
}
type Operation = {
  state: "PENDING" | "FULFILLED" | "REJECTED";
  original?: Promise<unknown>;
  failure?: unknown;
};
type ClientFact = { raw: Client; ended: boolean; endCalls: number };
type Lease = {
  raw: Client;
  released: boolean;
  queries: Set<Operation>;
  release: (error?: Error | boolean) => void;
};
const closures = new WeakMap<object, object>();
const unavailable = () => Error("DIAGNOSTIC_PG_UNAVAILABLE");
function signalValue(signal: AbortSignal | undefined) {
  if (signal !== undefined && !(signal instanceof AbortSignal))
    throw unavailable();
}
function foreground<T>(actual: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return actual;
  return new Promise((resolve, reject) => {
    const stop = () => reject(unavailable());
    signal.addEventListener("abort", stop, { once: true });
    actual.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        if (signal.aborted) reject(unavailable());
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
    if (signal.aborted) stop();
  });
}
/** Dedicated trusted diagnostic-startup resource owner. Construction performs no connection. */
export function createDiagnosticPgOwner(options: { connectionString: string }) {
  if (
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    !options ||
    typeof options !== "object" ||
    types.isProxy(options) ||
    Object.getPrototypeOf(options) !== Object.prototype ||
    Reflect.ownKeys(options).length !== 1
  )
    throw unavailable();
  const descriptor = Object.getOwnPropertyDescriptor(
    options,
    "connectionString",
  );
  if (
    !descriptor?.enumerable ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "string"
  )
    throw unavailable();
  validatedTestTarget(descriptor.value);
  const identity = Object.freeze({}),
    operations = new Set<Operation>(),
    clients = new Set<ClientFact>(),
    leases = new Set<Lease>();
  let sealed = false,
    debt = false,
    endRequested = false,
    endAcknowledged = false,
    endSettled = false,
    receipt: DiagnosticPgClosure | undefined,
    terminal = false;
  let resolveOriginal!: (value: DiagnosticPgClosure) => void,
    rejectOriginal!: (error: Error) => void;
  const original = new Promise<DiagnosticPgClosure>((resolve, reject) => {
    resolveOriginal = resolve;
    rejectOriginal = reject;
  });
  void original.catch(() => {});
  const pending = () =>
    [...operations].some((task) => task.state === "PENDING");
  const userWaiters = new Set<{
    resolve: () => void;
    reject: (error: Error) => void;
  }>();
  let usersCheckQueued = false;
  function notifyOriginalUsers() {
    if (usersCheckQueued || !userWaiters.size) return;
    usersCheckQueued = true;
    queueMicrotask(() => {
      usersCheckQueued = false;
      // Observe after the driver callback/release bookkeeping, without sealing SQL.
      if (pending() || [...leases].some((lease) => !lease.released)) return;
      const joined = [...userWaiters];
      userWaiters.clear();
      for (const waiter of joined)
        debt ? waiter.reject(unavailable()) : waiter.resolve();
    });
  }
  function complete() {
    notifyOriginalUsers();
    if (
      terminal ||
      !endSettled ||
      pending() ||
      [...clients].some((client) => !client.ended) ||
      [...leases].some((lease) => !lease.released)
    )
      return;
    terminal = true;
    if (debt) {
      rejectOriginal(unavailable());
      return;
    }
    receipt = Object.freeze({}) as DiagnosticPgClosure;
    closures.set(receipt, identity);
    resolveOriginal(receipt);
  }
  function begin() {
    const task: Operation = { state: "PENDING" };
    operations.add(task);
    return task;
  }
  /** Keep pending/rejected originals; fulfilled results need no lifetime retention. */
  function retainOriginal<T>(task: Operation, actual: Promise<T>): void {
    task.original = actual;
    void actual.then(
      () => {
        // Some driver callbacks mark settlement before resolving actual. The
        // direct-query wrapper marks it in its own fulfillment continuation.
        queueMicrotask(() => {
          if (task.state === "FULFILLED" && task.original === actual)
            task.original = undefined;
        });
      },
      () => {},
    );
  }
  function settled(task: Operation, error?: unknown) {
    if (task.state !== "PENDING") {
      debt = true;
      return;
    }
    task.state = error === undefined ? "FULFILLED" : "REJECTED";
    if (error !== undefined) {
      debt = true;
      task.failure = error;
    }
    complete();
  }
  class OriginalClient extends constructClient {
    constructor(...args: ConstructorParameters<typeof Client>) {
      super(...args);
      const raw = this,
        fact: ClientFact = { raw, ended: false, endCalls: 0 };
      clients.add(fact);
      on.call(raw, "end", () => {
        fact.ended = true;
        complete();
      });
      on.call(raw, "error", () => {
        debt = true;
      });
      Object.defineProperty(raw, "connect", {
        value: (callback: unknown) =>
          (clientConnect as any).call(raw, callback),
      });
      Object.defineProperty(raw, "end", {
        value: (callback?: () => void) => {
          const task = begin();
          fact.endCalls++;
          try {
            if (callback)
              return (clientEnd as any).call(raw, () => {
                settled(task);
                callback();
              });
            const result = (clientEnd as any).call(raw);
            void Promise.resolve(result).then(
              () => settled(task),
              (error) => settled(task, error),
            );
            return result;
          } catch (error) {
            settled(task, error);
            throw error;
          }
        },
      });
    }
  }
  const pool = new constructPool({
    connectionString: descriptor.value,
    Client: OriginalClient,
    max: 6,
    connectionTimeoutMillis: 10000,
    statement_timeout: 10000,
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 15000,
    query_timeout: 15000,
  });
  on.call(pool, "error", () => {
    debt = true;
  });
  function allowed() {
    if (sealed) throw unavailable();
  }
  const facadeLeases = new WeakMap<DiagnosticPgClient, Lease>();
  function validateQuery(
    text: string,
    values: unknown[] | undefined,
    signal: AbortSignal | undefined,
  ) {
    allowed();
    signalValue(signal);
    if (
      signal?.aborted ||
      typeof text !== "string" ||
      !text.length ||
      (values !== undefined &&
        (!Array.isArray(values) || types.isProxy(values)))
    )
      throw unavailable();
  }
  function release(lease: Lease, error?: Error | boolean) {
    if (lease.released) throw unavailable();
    const task = begin();
    if (lease.queries.size) debt = true;
    try {
      lease.release(error);
      lease.released = true;
      settled(task);
    } catch (failure) {
      settled(task, failure);
      throw failure;
    }
  }
  function query<R extends QueryResultRow>(
    lease: Lease,
    text: string,
    values?: unknown[],
    signal?: AbortSignal,
    originalOnly = false,
  ): Promise<QueryResult<R>> {
    try {
      allowed();
      signalValue(signal);
      if (
        signal?.aborted ||
        lease.released ||
        typeof text !== "string" ||
        !text.length ||
        (values !== undefined &&
          (!Array.isArray(values) || types.isProxy(values)))
      )
        throw unavailable();
    } catch (error) {
      return Promise.reject(error);
    }
    const task = begin();
    lease.queries.add(task);
    const actual = new Promise<QueryResult<R>>((resolve, reject) => {
      try {
        (clientQuery as any).call(
          lease.raw,
          text,
          values,
          (error: Error | undefined, result: QueryResult<R>) => {
            settled(task, error ?? undefined);
            lease.queries.delete(task);
            if (error) reject(error);
            else resolve(result);
            complete();
          },
        );
      } catch (error) {
        settled(task, error);
        lease.queries.delete(task);
        reject(error);
      }
    });
    retainOriginal(task, actual);
    void actual.catch(() => {});
    return originalOnly ? actual : foreground(actual, signal);
  }
  function connect(signal?: AbortSignal): Promise<DiagnosticPgClient> {
    try {
      allowed();
      signalValue(signal);
      if (signal?.aborted) throw unavailable();
    } catch (error) {
      return Promise.reject(error);
    }
    const task = begin();
    const actual = new Promise<DiagnosticPgClient>((resolve, reject) => {
      try {
        (poolConnect as any).call(
          pool,
          (error: Error | undefined, raw: Client | undefined) => {
            if (error || !raw) {
              settled(task, error ?? unavailable());
              reject(error ?? unavailable());
              return;
            }
            const descriptor = Object.getOwnPropertyDescriptor(raw, "release");
            if (
              !descriptor ||
              !("value" in descriptor) ||
              typeof descriptor.value !== "function"
            ) {
              settled(task, unavailable());
              reject(unavailable());
              return;
            }
            const lease: Lease = {
              raw,
              released: false,
              queries: new Set(),
              release: descriptor.value.bind(raw),
            };
            leases.add(lease);
            const facade: DiagnosticPgClient = Object.freeze({
              query: <R extends QueryResultRow>(
                text: string,
                values?: unknown[],
                querySignal?: AbortSignal,
              ) => query<R>(lease, text, values, querySignal),
              release: (releaseError?: Error | boolean) =>
                release(lease, releaseError),
            });
            facadeLeases.set(facade, lease);
            try {
              if (sealed || signal?.aborted) release(lease);
              settled(task);
              resolve(facade);
            } catch (failure) {
              settled(task, failure);
              reject(failure);
            }
          },
        );
      } catch (error) {
        settled(task, error);
        reject(error);
      }
    });
    retainOriginal(task, actual);
    void actual.catch(() => {});
    return foreground(actual, signal);
  }
  const sql: DiagnosticPgSql = Object.freeze({
    connect,
    query: <R extends QueryResultRow>(
      text: string,
      values?: unknown[],
      signal?: AbortSignal,
    ): Promise<QueryResult<R>> => {
      try {
        validateQuery(text, values, signal);
      } catch (error) {
        return Promise.reject(error);
      }
      const task = begin();
      const actual = (async () => {
        const client = await connect(),
          lease = facadeLeases.get(client)!;
        let queryError: Error | undefined;
        let queryFailed = false;
        try {
          return await query<R>(lease, text, values, signal, true);
        } catch (error) {
          queryFailed = true;
          queryError = error instanceof Error ? error : unavailable();
          throw error;
        } finally {
          try { release(lease, queryError); }
          catch (releaseError) { if (!queryFailed) throw releaseError; }
        }
      })();
      retainOriginal(task, actual);
      void actual.then(
        () => settled(task),
        (error) => settled(task, error),
      );
      return foreground(actual, signal);
    },
  });
  return Object.freeze({
    sql,
    snapshot: () =>
      Object.freeze({
        state: debt
          ? ("DEBT" as const)
          : terminal
            ? ("CLOSED" as const)
            : sealed
              ? ("FINALIZING" as const)
              : ("OPEN" as const),
        pendingOriginalTasks: [...operations].filter(
          (task) => task.state === "PENDING",
        ).length,
        clientsCreated: clients.size,
        clientsEnded: [...clients].filter((client) => client.ended).length,
        leasedClients: [...leases].filter((lease) => !lease.released).length,
        endRequested,
        endAcknowledged,
      }),
    /** Trusted FINAL resource phase only; caller first joins original app users/cleanup. No bundle grant accepted. */
    finishResourcePhase: (): Promise<DiagnosticPgClosure> => {
      if (!endRequested) {
        sealed = true;
        endRequested = true;
        if (pending() || [...leases].some((lease) => !lease.released))
          debt = true;
        const task = begin();
        try {
          (poolEnd as any).call(pool, (error?: Error) => {
            endSettled = true;
            if (error) {
              settled(task, error);
              return;
            }
            endAcknowledged = true;
            settled(task);
            complete();
          });
        } catch (error) {
          endSettled = true;
          settled(task, error);
        }
      }
      complete();
      return original;
    },
    /** Non-sealing original users join only. No receipt or promise of future quiescence.
     * Fixed shutdown first prevents new app users, joins app/cleanup, then awaits this
     * and immediately enters the final resource phase. Pool/client end remain separate. */
    joinOriginalUsers: (): Promise<void> => {
      const joined = new Promise<void>((resolve, reject) => {
        userWaiters.add({ resolve, reject });
      });
      void joined.catch(() => {});
      notifyOriginalUsers();
      return joined;
    },
    observeOriginal: () => original,
    inspectClosure: (value: DiagnosticPgClosure) => {
      if (
        value !== receipt ||
        closures.get(value) !== identity ||
        !terminal ||
        debt
      )
        throw unavailable();
      return "OWNED_PG_CLOSED" as const;
    },
  });
}
