import { EventEmitter } from "node:events";
const driver = { pools: [] as any[], clients: [] as any[] };
jest.mock("pg", () => {
  class Client extends require("node:events").EventEmitter {
    connect(callback: any) {
      (this as any).connected = callback;
    }
    query(text: any, values: any, callback: any) {
      (this as any).queries ??= [];
      (this as any).queries.push({ text, values, callback });
    }
  }
  class Pool extends require("node:events").EventEmitter {
    config: any;
    pending: any[] = [];
    endCalls = 0;
    endCallback: any;
    constructor(config: any) {
      super();
      this.config = config;
      driver.pools.push(this);
    }
    connect(callback: any) {
      const client = new this.config.Client();
      driver.clients.push(client);
      this.pending.push({ client, callback });
      client.connect(() => {});
    }
    end(callback: any) {
      this.endCalls++;
      this.endCallback = callback;
    }
  }
  return { Pool, Client };
});
import { createDiagnosticPgOwner } from "./diagnostic-pg-owner";
const target =
  "postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci";
function fixture() {
  const owner = createDiagnosticPgOwner({ connectionString: target }),
    pool = driver.pools.at(-1);
  return { owner, pool };
}
function deliver(pool: any, index = 0) {
  const { client, callback } = pool.pending[index];
  client.release = jest.fn();
  callback(undefined, client, client.release);
  return client;
}
beforeEach(() => {
  driver.pools.length = 0;
  driver.clients.length = 0;
});
it("does not grant PG closure on the original pool end ACK before original client end", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending;
  client.release();
  let done = false;
  const receipt = owner.finishResourcePhase().then((value: any) => {
    done = true;
    return value;
  });
  pool.endCallback();
  await Promise.resolve();
  expect(done).toBe(false);
  raw.emit("end");
  const actual = await receipt;
  expect(owner.inspectClosure(actual)).toBe("OWNED_PG_CLOSED");
  expect(() => owner.inspectClosure({ ...actual })).toThrow();
});
it("retains timeout/error uncertainty until original client end and does not turn rejection into quiet", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending;
  const query = client.query("SELECT pg_sleep(1)");
  raw.queries[0].callback(Error("Query read timeout"));
  await expect(query).rejects.toThrow();
  client.release();
  const closed = owner.finishResourcePhase();
  void closed.catch(() => {});
  pool.endCallback();
  await Promise.resolve();
  expect(owner.snapshot().clientsEnded).toBe(0);
  raw.emit("end");
  await expect(closed).rejects.toThrow();
  expect(owner.snapshot().state).toBe("DEBT");
});
it("rejects option getters before constructing any driver pool", () => {
  let reads = 0;
  const options = Object.defineProperty({}, "connectionString", {
    enumerable: true,
    get() {
      reads++;
      throw Error("GETTER");
    },
  });
  expect(() => createDiagnosticPgOwner(options as any)).toThrow();
  expect(reads).toBe(0);
  expect(driver.pools).toHaveLength(0);
});

it("does not release the direct-query original client merely because foreground abort wins", async () => {
  const { owner, pool } = fixture(),
    controller = new AbortController(),
    pending = owner.sql.query("SELECT 1", [], controller.signal),
    raw = deliver(pool);
  await Promise.resolve();
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(raw.release).not.toHaveBeenCalled();
  expect(owner.snapshot().pendingOriginalTasks).toBeGreaterThan(0);
  raw.queries[0].callback(undefined, { rows: [], rowCount: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  expect(raw.release).toHaveBeenCalledTimes(1);
  const closed = owner.finishResourcePhase();
  void closed.catch(() => {});
  pool.endCallback();
  raw.emit("end");
  await closed.catch(() => {});
});
it("rejects callback/QueryConfig query shapes before any original checkout", async () => {
  const { owner, pool } = fixture();
  let getter = 0;
  const config = Object.defineProperty({}, "text", {
    get() {
      getter++;
      throw Error("GETTER");
    },
  });
  await expect(owner.sql.query(config as any)).rejects.toThrow();
  expect(getter).toBe(0);
  expect(pool.pending).toHaveLength(0);
});
it("latches DEBT if a borrowed client is released while its original query remains pending", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending;
  const query = client.query("SELECT 1");
  client.release();
  expect(owner.snapshot().state).toBe("DEBT");
  raw.queries[0].callback(undefined, { rows: [] });
  await query;
  const closed = owner.finishResourcePhase();
  void closed.catch(() => {});
  pool.endCallback();
  raw.emit("end");
  await expect(closed).rejects.toThrow();
});

it("accepts pg callback null as success and preserves exact query values and pool-assigned release closure", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending,
    values = [{ toPostgres: () => "native value" }],
    release = raw.release;
  raw.query = () => {
    throw Error("REPLACED_INSTANCE_QUERY");
  };
  raw.release = () => {
    throw Error("REPLACED_RELEASE");
  };
  const query = client.query("SELECT $1", values);
  expect(raw.queries[0].values).toBe(values);
  raw.queries[0].callback(null, { rows: [{ value: 1 }] });
  await expect(query).resolves.toMatchObject({ rows: [{ value: 1 }] });
  expect(owner.snapshot().state).toBe("OPEN");
  const releaseError = Error("DISCARD_ORIGINAL");
  client.release(releaseError);
  expect(release).toHaveBeenCalledWith(releaseError);
  const ended = owner.finishResourcePhase();
  pool.endCallback();
  raw.emit("end");
  await ended;
});
it("retains late original checkout after foreground abort, then releases that exact never-delivered lease", async () => {
  const { owner, pool } = fixture(),
    signal = new AbortController(),
    pending = owner.sql.connect(signal.signal);
  signal.abort();
  await expect(pending).rejects.toThrow();
  expect(owner.snapshot().pendingOriginalTasks).toBe(1);
  const raw = deliver(pool);
  await Promise.resolve();
  expect(raw.release).toHaveBeenCalledTimes(1);
  expect(owner.snapshot().leasedClients).toBe(0);
  const ended = owner.finishResourcePhase();
  pool.endCallback();
  raw.emit("end");
  await ended;
});
it("does not turn a failed original connection into client-end observation", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = pool.pending[0].client;
  pool.pending[0].callback(Error("CONNECT_FAILED"));
  await expect(pending).rejects.toThrow();
  const ended = owner.finishResourcePhase();
  void ended.catch(() => {});
  pool.endCallback();
  expect(owner.snapshot()).toMatchObject({
    state: "DEBT",
    clientsCreated: 1,
    clientsEnded: 0,
  });
  raw.emit("end");
  await expect(ended).rejects.toThrow();
});
it("does not grant closure if the pool end acknowledgement is lost even after original client end", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending;
  client.release();
  let closed = false;
  const original = owner.finishResourcePhase();
  void original.then(
    () => {
      closed = true;
    },
    () => {},
  );
  raw.emit("end");
  await Promise.resolve();
  expect(closed).toBe(false);
  expect(owner.snapshot()).toMatchObject({
    endAcknowledged: false,
    clientsEnded: 1,
    pendingOriginalTasks: 1,
  });
  pool.endCallback();
  await original;
});
it("does not force-release a borrowed client when final resource close is called too early", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending,
    original = owner.finishResourcePhase();
  void original.catch(() => {});
  pool.endCallback();
  expect(owner.snapshot()).toMatchObject({ state: "DEBT", leasedClients: 1 });
  expect(raw.release).not.toHaveBeenCalled();
  await expect(owner.sql.connect()).rejects.toThrow();
  client.release();
  raw.emit("end");
  await expect(original).rejects.toThrow();
  expect(pool.endCalls).toBe(1);
});
it("uses the captured original pool connect despite replaced instance lookup", async () => {
  const { owner, pool } = fixture();
  pool.connect = () => {
    throw Error("REPLACED_POOL_CONNECT");
  };
  const pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending;
  client.release();
  const ended = owner.finishResourcePhase();
  pool.endCallback();
  raw.emit("end");
  await ended;
});
it.each(["factory", "QueryConfig", "proxy", "unapproved"])(
  "rejects %s startup override without original pool construction",
  (mode) => {
    const options: any =
      mode === "proxy"
        ? new Proxy(
            { connectionString: target },
            {
              get() {
                throw Error("PROXY");
              },
            },
          )
        : {
            connectionString:
              mode === "unapproved"
                ? "postgresql://foreign.invalid/production"
                : target,
            ...(mode === "factory"
              ? {
                  Pool: () => {
                    throw Error("FACTORY");
                  },
                }
              : mode === "QueryConfig"
                ? { Client: EventEmitter }
                : {}),
          };
    expect(() => createDiagnosticPgOwner(options)).toThrow();
    expect(driver.pools).toHaveLength(0);
  },
);

it("retains original query callbacks scheduled after client end before the component can finish", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = deliver(pool),
    client = await pending,
    query = client.query("COMMIT");
  void query.catch(() => {});
  client.release();
  const ended = owner.finishResourcePhase();
  void ended.catch(() => {});
  let finished = false;
  void ended.then(
    () => {
      finished = true;
    },
    () => {
      finished = true;
    },
  );
  pool.endCallback();
  raw.emit("end");
  await Promise.resolve();
  expect(finished).toBe(false);
  raw.queries[0].callback(Error("CONNECTION_TERMINATED"));
  await expect(query).rejects.toThrow();
  await expect(ended).rejects.toThrow();
});
it("rejects a known failed original pool-end task without fabricating a success receipt", async () => {
  const { owner, pool } = fixture(),
    ended = owner.finishResourcePhase();
  pool.endCallback(Error("END_ACK_FAILED"));
  await expect(ended).rejects.toThrow();
  expect(owner.snapshot()).toMatchObject({
    state: "DEBT",
    endAcknowledged: false,
  });
});
it("keeps exact release failure debt and does not mark a borrowed lease released", async () => {
  const { owner, pool } = fixture(),
    pending = owner.sql.connect(),
    raw = pool.pending[0].client,
    failure = Error("RELEASE_FAILED");
  raw.release = () => {
    throw failure;
  };
  pool.pending[0].callback(undefined, raw);
  const client = await pending;
  expect(() => client.release()).toThrow(failure);
  expect(owner.snapshot()).toMatchObject({ state: "DEBT", leasedClients: 1 });
  const ended = owner.finishResourcePhase();
  void ended.catch(() => {});
  pool.endCallback();
  raw.emit("end");
  expect(owner.snapshot().leasedClients).toBe(1);
});

it.each([true,false])("preserves direct query outcome when release independently fails (queryFailed=%s)",async(queryFailed)=>{
 const {owner,pool}=fixture(), queryError=Error("ORIGINAL_QUERY_FAILED"),releaseError=Error("ORIGINAL_RELEASE_FAILED");
 const pending=owner.sql.query("SELECT 1"), raw=pool.pending[0].client;
 raw.release=jest.fn(()=>{throw releaseError;});
 pool.pending[0].callback(undefined,raw);
 await Promise.resolve();
 raw.queries[0].callback(queryFailed?queryError:undefined,{rows:[],rowCount:0});
 await expect(pending).rejects.toBe(queryFailed?queryError:releaseError);
 expect(raw.release).toHaveBeenCalledTimes(1);
 expect(owner.snapshot()).toMatchObject({state:"DEBT",leasedClients:1});
 const ended=owner.finishResourcePhase();
 void ended.catch(()=>undefined);
 pool.endCallback();raw.emit("end");
 expect(owner.snapshot().leasedClients).toBe(1);
});
import {transaction} from '../../study-groups/study-group.store';
it('runs the original shared transaction through this same owner and retains its original lease until COMMIT callback',async()=>{
 const {owner,pool}=fixture();
 const task=transaction<number>(owner.sql,async client=>{const result=await client.query<{value:number}>('SELECT $1::int AS value',[37]);return result.rows[0].value;});
 const raw=deliver(pool);await Promise.resolve();
 expect(raw.queries[0].text).toBe('BEGIN ISOLATION LEVEL READ COMMITTED');
 raw.queries[0].callback(null,{rows:[],rowCount:0});await Promise.resolve();
 expect(raw.queries[1].text).toBe('SELECT $1::int AS value');
 raw.queries[1].callback(null,{rows:[{value:37}],rowCount:1});
 await Promise.resolve();await Promise.resolve();
 expect(raw.queries[2].text).toBe('COMMIT');expect(raw.release).not.toHaveBeenCalled();
 raw.queries[2].callback(null,{rows:[],rowCount:0});
 expect(await task).toBe(37);expect(raw.release).toHaveBeenCalledTimes(1);
 const ended=owner.finishResourcePhase();pool.endCallback();raw.emit('end');
 expect(owner.inspectClosure(await ended)).toBe('OWNED_PG_CLOSED');
});

it("rejects process-wide disabled TLS verification before any pool construction", () => {
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    expect(() => createDiagnosticPgOwner({ connectionString: target })).toThrow("DIAGNOSTIC_PG_UNAVAILABLE");
    expect(driver.pools).toHaveLength(0);
  } finally {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
  }
});

/** Read-only users join is not a resource closure or a seal; caller must first stop new app users. */
it('joins an idle original owner without ending or sealing it and returns no receipt',async()=>{
 const {owner,pool}=fixture();
 expect(await (owner as any).joinOriginalUsers()).toBeUndefined();
 expect(pool.endCalls).toBe(0);expect(owner.snapshot().state).toBe('OPEN');
 const checkout=owner.sql.connect(),raw=deliver(pool),client=await checkout;client.release();
 await (owner as any).joinOriginalUsers();expect(raw.release).toHaveBeenCalledTimes(1);expect(pool.endCalls).toBe(0);
});
it('waits original checkout and borrowed lease release without pool.end',async()=>{
 const {owner,pool}=fixture(),checkout=owner.sql.connect();let done=false;
 const joined=(owner as any).joinOriginalUsers().then(()=>{done=true;});
 await Promise.resolve();expect(done).toBe(false);
 deliver(pool);const client=await checkout;await Promise.resolve();expect(done).toBe(false);
 client.release();await joined;expect(done).toBe(true);expect(pool.endCalls).toBe(0);
});
it('foreground abort never joins the direct-query original before actual query ACK and release',async()=>{
 const {owner,pool}=fixture(),abort=new AbortController(),foreground=owner.sql.query('SELECT 1',[],abort.signal),raw=deliver(pool);
 await Promise.resolve();abort.abort();await expect(foreground).rejects.toThrow();let done=false;
 const joined=(owner as any).joinOriginalUsers().then(()=>{done=true;});
 await Promise.resolve();expect(done).toBe(false);expect(raw.release).not.toHaveBeenCalled();
 raw.queries[0].callback(null,{rows:[],rowCount:0});await joined;
 expect(raw.release).toHaveBeenCalledTimes(1);expect(pool.endCalls).toBe(0);expect(owner.snapshot().state).toBe('OPEN');
});
it('joins a rejected Promise.all sibling only after both original queries release, then retains debt',async()=>{
 const {owner,pool}=fixture(),first=owner.sql.query('SELECT 1'),second=owner.sql.query('SELECT 2'),a=deliver(pool,0),b=deliver(pool,1);
 const aggregate=Promise.all([first,second]);void aggregate.catch(()=>undefined);await Promise.resolve();
 a.queries[0].callback(Error('ORIGINAL_REJECTED'));await expect(aggregate).rejects.toThrow();
 let terminal=false;const joined=(owner as any).joinOriginalUsers();void joined.then(()=>{terminal=true;},()=>{terminal=true;});
 await Promise.resolve();expect(terminal).toBe(false);expect(b.release).not.toHaveBeenCalled();
 b.queries[0].callback(null,{rows:[],rowCount:0});await expect(joined).rejects.toThrow();
 expect(a.release).toHaveBeenCalledTimes(1);expect(b.release).toHaveBeenCalledTimes(1);expect(pool.endCalls).toBe(0);expect(owner.snapshot().state).toBe('DEBT');
});
it('an earlier idle join cannot grant later resource closure while new original work is pending',async()=>{
 const {owner,pool}=fixture();await (owner as any).joinOriginalUsers();
 const checkout=owner.sql.connect(),raw=deliver(pool),client=await checkout;
 const ending=owner.finishResourcePhase();void ending.catch(()=>undefined);expect(owner.snapshot().state).toBe('DEBT');
 client.release();pool.endCallback();raw.emit('end');await expect(ending).rejects.toThrow();
});
