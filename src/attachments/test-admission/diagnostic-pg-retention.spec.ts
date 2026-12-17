import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import type { createDiagnosticPgOwner } from "./diagnostic-pg-owner";

type Operation = { state: "PENDING" | "FULFILLED" | "REJECTED"; original?: Promise<unknown> };
type Callback = (error?: Error, result?: unknown) => void;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
/** Inspect private ownership in the actual module, without production hooks or GC assertions. */
function fixture() {
  let operations: Set<Operation> | undefined, raw: Client | undefined, callback: Callback | undefined;
  const microtasks: (() => void)[] = [];
  let releases = 0, clients = 0;
  class ObservedSet<T> extends Set<T> {
    constructor(values?: readonly T[]) {
      super(values);
      operations ??= this as unknown as Set<Operation>;
    }
  }
  class Client extends EventEmitter {
    readonly release = () => { releases++; };
    constructor() { super(); clients++; }
    connect(done: () => void) { done(); }
    end(done?: () => void) { this.emit("end"); done?.(); }
    query(_text: string, _values: unknown[], done: Callback) {
      if (callback) throw Error("UNEXPECTED_CONCURRENT_QUERY");
      callback = done;
    }
  }
  class Pool extends EventEmitter {
    constructor(private readonly config: { Client: new () => Client }) { super(); }
    connect(done: (error: undefined, client: Client) => void) {
      raw ??= new this.config.Client(); done(undefined, raw);
    }
    end(done: () => void) { done(); }
  }
  const filename = join(__dirname, "diagnostic-pg-owner.ts"), originalRequire = createRequire(filename);
  const moduleExports: Record<string, unknown> = {};
  runInNewContext(transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  }).outputText, {
    exports: moduleExports,
    require: (name: string) => name === "pg" ? { Client, Pool } : originalRequire(name),
    process: { env: {} }, Object, Reflect, Promise, Error, AbortSignal, WeakMap,
    Set: ObservedSet, queueMicrotask: (work: () => void) => microtasks.push(work),
  });
  const owner = (moduleExports.createDiagnosticPgOwner as typeof createDiagnosticPgOwner)({
    connectionString: "postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci",
  });
  return {
    owner, operations: operations!,
    deliver(error?: Error, result?: unknown) {
      if (!callback) throw Error("NO_PENDING_QUERY");
      const original = callback; callback = undefined; original(error, result); return original;
    },
    flushCleanup() { while (microtasks.length) microtasks.shift()!(); },
    endClient() { raw!.emit("end"); },
    counts: () => ({ clients, releases }),
  };
}
const originals = (f: ReturnType<typeof fixture>, state: Operation["state"]) =>
  [...f.operations].filter(task => task.state === state && task.original !== undefined);

it("releases a successful connect original only after its actual promise fulfills", async () => {
  const f = fixture(), connection = f.owner.sql.connect();
  const task = originals(f, "FULFILLED")[0];
  expect(task.original).toBe(connection);
  f.flushCleanup(); expect(task.original).toBe(connection);
  const client = await connection;
  await tick(); f.flushCleanup();
  expect(task.original).toBeUndefined();
  client.release(); expect(f.counts()).toEqual({ clients: 1, releases: 1 });
});

it.each(["borrowed", "direct"] as const)("drops fulfilled %s query results while preserving the actual returned value", async kind => {
  const f = fixture(), client = kind === "borrowed" ? await f.owner.sql.connect() : undefined;
  for (let i = 0; i < 500; i++) {
    const query = client ? client.query("SELECT synthetic", []) : f.owner.sql.query("SELECT synthetic", []);
    await tick(); f.flushCleanup();
    const pending = originals(f, "PENDING");
    expect(pending).toHaveLength(client ? 1 : 2);
    expect(pending.some(task => task.original === query)).toBe(true);
    const result = { rows: [{ index: i, payload: "x".repeat(3900) }], rowCount: 1 };
    f.deliver(undefined, result);
    // Driver settlement precedes actual Promise fulfillment; cleanup cannot run early.
    f.flushCleanup();
    expect(pending.every(task => task.original !== undefined)).toBe(true);
    await expect(query).resolves.toBe(result);
    await tick(); f.flushCleanup();
    expect(originals(f, "FULFILLED")).toHaveLength(0);
  }
  client?.release();
  expect(f.counts()).toEqual({ clients: 1, releases: client ? 1 : 500 });
  expect(f.owner.snapshot()).toMatchObject({ state: "OPEN", pendingOriginalTasks: 0 });
});

it("keeps pending originals after foreground abort and keeps rejected originals and debt", async () => {
  const f = fixture(), controller = new AbortController();
  const query = f.owner.sql.query("SELECT synthetic", [], controller.signal);
  const rejected = expect(query).rejects.toThrow("DIAGNOSTIC_PG_UNAVAILABLE");
  await tick(); f.flushCleanup(); controller.abort(); await rejected;
  expect(originals(f, "PENDING")).toHaveLength(2);
  expect(f.counts().releases).toBe(0);
  const failure = Error("ORIGINAL_QUERY_FAILED"); f.deliver(failure);
  await tick(); f.flushCleanup();
  expect(originals(f, "REJECTED")).toHaveLength(2);
  for (const task of originals(f, "REJECTED")) await expect(task.original).rejects.toBe(failure);
  expect(f.owner.snapshot()).toMatchObject({ state: "DEBT", pendingOriginalTasks: 0 });
  expect(f.counts().releases).toBe(1);
});

it("detects a late duplicate callback after success cleanup and refuses final closure", async () => {
  const f = fixture(), query = f.owner.sql.query("SELECT synthetic", []);
  await tick();
  const duplicate = f.deliver(undefined, { rows: [], rowCount: 0 }); await query;
  await tick(); f.flushCleanup();
  expect(originals(f, "FULFILLED")).toHaveLength(0);
  expect(f.owner.snapshot().state).toBe("OPEN");
  const records = [...f.operations]; duplicate(undefined, { rows: [], rowCount: 0 });
  expect([...f.operations]).toEqual(records);
  expect(f.owner.snapshot().state).toBe("DEBT");
  const closing = f.owner.finishResourcePhase();
  f.endClient(); await expect(closing).rejects.toThrow("DIAGNOSTIC_PG_UNAVAILABLE");
});
