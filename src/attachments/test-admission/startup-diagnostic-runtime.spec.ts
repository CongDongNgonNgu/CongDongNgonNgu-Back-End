/** Driver-model only: callback/close events below are synthetic. HTTP remains stock Node. */
jest.mock("pg", () => {
  class Client extends require("node:events").EventEmitter {
    release = () => {};
    connect(cb: any) {
      queueMicrotask(() => cb());
    }
    query(_text: any, _values: any, cb: any) {
      queueMicrotask(() => cb(undefined, { rowCount: 0, rows: [] }));
    }
    end(cb?: any) {
      queueMicrotask(() => {
        this.emit("end");
        cb?.();
      });
      return Promise.resolve();
    }
  }
  class Pool extends require("node:events").EventEmitter {
    clients: any[] = [];
    constructor(readonly config: any) {
      super();
    }
    connect(cb: any) {
      const c = new this.config.Client();
      this.clients.push(c);
      c.connect(() => cb(undefined, c, () => {}));
    }
    end(cb: any) {
      for (const c of this.clients) c.end();
      queueMicrotask(() => cb());
    }
  }
  return { Pool, Client };
});
import { createServer, request, Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as startup from "./startup-expectation-reader";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
const crypto: typeof import("node:crypto") = require("node:crypto");
const start = (options?: unknown) =>
  (startup as any).startDiagnosticRuntime(options);
/** Genuine PG owner with before-capture driver model + stock HTTP Server. No network/provider work.
 * Process descriptors/clock are explicitly synthetic TEST fixtures, NOT clean/deployed boot. */
const keys = [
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
  "DATABASE_URL",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "PORT",
];
let saved: Record<string, string | undefined>,
  platform: PropertyDescriptor,
  arch: PropertyDescriptor,
  argv: PropertyDescriptor;
const owners: any[] = [];
function options() {
  const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
  return {
    activation: {
      expectedSourceSha: f.activation.expectedSourceSha,
      expectedManifestSha256: f.activation.expectedManifestSha256,
    },
    manifest: f.manifest,
    config: f.config,
  };
}
beforeEach(() => {
  const f = createPinnedPlanOptions(createControlledImagePlanRoot(true));
  saved = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    const value = (f.env as Record<string, string | undefined>)[k];
    if (value === undefined) delete process.env[k];
    else process.env[k] = value;
  }
  process.env.DATABASE_URL =
    "postgresql://fixture:public-dummy@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
  platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  arch = Object.getOwnPropertyDescriptor(process, "arch")!;
  argv = Object.getOwnPropertyDescriptor(process, "execArgv")!;
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  Object.defineProperty(process, "arch", { ...arch, value: "x64" });
  Object.defineProperty(process, "execArgv", { ...argv, value: [] });
  jest.spyOn(Date, "now").mockReturnValue(f.nowMs!);
  jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.stop();
  jest.restoreAllMocks();
  Object.defineProperty(process, "platform", platform);
  Object.defineProperty(process, "arch", arch);
  Object.defineProperty(process, "execArgv", argv);
  for (const key of keys) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});
async function port() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r, j) => s.close((e) => (e ? j(e) : r())));
  return p;
}
function get(p: number, path: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    let reqClosed = false,
      resClosed = false,
      result: { status: number; body: string } | undefined,
      failure: unknown;
    const done = () => {
      if (!reqClosed || (!failure && !resClosed)) return;
      if (failure) reject(failure);
      else resolve(result!);
    };
    const req = request(
      { host: "127.0.0.1", port: p, path, agent: false },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.once("error", (e) => {
          failure = e;
          req.destroy();
        });
        res.once("end", () => {
          result = { status: res.statusCode!, body };
        });
        res.once("close", () => {
          resClosed = true;
          done();
        });
      },
    );
    req.once("error", (e) => {
      failure = e;
    });
    req.once("close", () => {
      reqClosed = true;
      done();
    });
    req.end();
  });
}
it("absent opt-in returns null before actual PORT, UUID, listener or PG work", async () => {
  process.env.PORT = "invalid";
  const uuid = jest.spyOn(crypto, "randomUUID"),
    listen = jest.spyOn(Server.prototype, "listen"),
    hook = jest.fn();
  expect(
    await start(
      Object.defineProperty({}, "manifest", { get: hook, enumerable: true }),
    ),
  ).toBeNull();
  expect(hook).not.toHaveBeenCalled();
  expect(uuid).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
});
it("genuine capsule serves waiting health on one original Server and logs sanitized identity once", async () => {
  const p = await port();
  process.env.PORT = String(p);
  const listen = jest.spyOn(Server.prototype, "listen"),
    owner = await start(options());
  owners.push(owner);
  expect(Object.isFrozen(owner)).toBe(true);
  expect(owner).not.toHaveProperty("sql");
  expect(owner).not.toHaveProperty("server");
  expect(listen).toHaveBeenCalledTimes(1);
  expect(owner.snapshot().reader.pg).toMatchObject({
    clientsCreated: 1,
    pendingOriginalTasks: 0,
  });
  expect((await get(p, "/api/v1/health")).status).toBe(200);
  expect((await get(p, "/api/v1/%61ttachments")).status).toBe(503);
  expect(console.info).toHaveBeenCalledTimes(1);
  const text = jest.mocked(console.info).mock.calls[0][0];
  expect(typeof text).toBe("string");
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(2048);
  expect(JSON.parse(text)).toEqual({
    kind: "DIAGNOSTIC_WAITING",
    identity: owner.identity(),
  });
  for (const key of [
    "DATABASE_URL",
    "public-dummy",
    '"manifest":',
    "sql",
    "binding",
    "processorResourcesSha256",
  ])
    expect(text).not.toContain(key);
  const closure = await owner.stop();
  expect(owner.inspectClosure(closure)).toBe("OWNED_DIAGNOSTIC_WAITING_CLOSED");
  expect(() => owner.inspectClosure({ ...closure })).toThrow();
  expect(owner.snapshot().reader.pg).toMatchObject({
    state: "CLOSED",
    clientsCreated: 1,
    endAcknowledged: true,
  });
});
it("readonly checker denies copied/getter/proxy capsules without invoking their getters", () => {
  const check = (startup as any).assertOriginalStartupRuntimeCapsule,
    hook = jest.fn();
  expect(typeof check).toBe("function");
  for (const value of [
    {},
    { reader: {} },
    Object.defineProperty({}, "reader", { get: hook }),
    new Proxy({}, { get: hook }),
  ])
    expect(() => check(value)).toThrow();
  expect(hook).not.toHaveBeenCalled();
});
it("changed flags during actual listen admission reject without a waiting log", async () => {
  process.env.PORT = String(await port());
  const pending = start(options());
  process.env.ATTACHMENTS_ENABLED = "true";
  await expect(pending).rejects.toThrow();
  expect(console.info).not.toHaveBeenCalled();
});
it("malformed actual PORT rejects without creating a listener and never logs success", async () => {
  process.env.PORT = "0";
  const listen = jest.spyOn(Server.prototype, "listen");
  await expect(start(options())).rejects.toThrow();
  expect(listen).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
});
it("terminal stop returns only after original HTTP and genuine empty PG owner closure", async () => {
  process.env.PORT = String(await port());
  const owner = await start(options());
  owners.push(owner);
  const a = owner.stop(),
    b = owner.stop();
  expect(a).toBe(b);
  const receipt = await a;
  expect(await owner.observeOriginalClosure()).toBe(receipt);
  expect(owner.snapshot()).toMatchObject({
    state: "CLOSED",
    http: { state: "CLOSED", sockets: 0, requests: 0, responses: 0 },
    reader: { pg: { state: "CLOSED", clientsCreated: 1, clientsEnded: 1 } },
  });
});

it("read-only original closure observation never itself stops a live waiting Server", async () => {
  const p = await port();
  process.env.PORT = String(p);
  const owner = await start(options());
  owners.push(owner);
  let closed = false;
  const original = owner.observeOriginalClosure();
  void original.then(() => (closed = true));
  await Promise.resolve();
  expect(closed).toBe(false);
  expect((await get(p, "/api/v1/health")).status).toBe(200);
  expect(owner.snapshot().state).toBe("WAITING");
  const receipt = await owner.stop();
  expect(await original).toBe(receipt);
});
it("an occupied original PORT is a known failed listen and cleans up without a waiting log", async () => {
  const occupied = createServer();
  await new Promise<void>((r) => occupied.listen(0, "0.0.0.0", r));
  process.env.PORT = String((occupied.address() as AddressInfo).port);
  try {
    await expect(start(options())).rejects.toThrow();
    expect(console.info).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((r, j) => occupied.close((e) => (e ? j(e) : r())));
  }
});
it("one live original waiting owner cannot be replaced by a second Server", async () => {
  const p = await port();
  process.env.PORT = String(p);
  const first = await start(options());
  owners.push(first);
  const listen = jest.spyOn(Server.prototype, "listen");
  await expect(start(options())).rejects.toThrow();
  expect(listen).not.toHaveBeenCalled();
  expect((await get(p, "/api/v1/health")).status).toBe(200);
  expect(console.info).toHaveBeenCalledTimes(1);
});
it("actual process revocation after ready denies the next health continuation and joins originals", async () => {
  const p = await port();
  process.env.PORT = String(p);
  const owner = await start(options());
  owners.push(owner);
  const original = owner.observeOriginalClosure();
  process.env.ATTACHMENTS_TEXT_ENABLED = "true";
  await expect(get(p, "/api/v1/health")).rejects.toThrow();
  const receipt = await owner.stop();
  expect(await original).toBe(receipt);
  expect(owner.snapshot().reader.pg.state).toBe("CLOSED");
});

it("repeated genuine health capsule checks reuse only the original cold graph",async()=>{
 const compiler:typeof import('./cold-manifest-compiler')=require('./cold-manifest-compiler'),compile=jest.spyOn(compiler,'compileColdPinnedManifest');
 const p=await port();process.env.PORT=String(p);const runtime=await start(options());owners.push(runtime);
 for(let n=0;n<3;n++)expect((await get(p,'/api/v1/health')).status).toBe(200);
 expect(compile).toHaveBeenCalledTimes(1);
});
it.each(['source','bytes','window'] as const)('reused reader graph still rejects fresh %s drift',async(kind)=>{
 const p=await port();process.env.PORT=String(p);const runtime=await start(options());owners.push(runtime);
 expect((await get(p,'/api/v1/health')).status).toBe(200);
 if(kind==='source')process.env.RENDER_GIT_COMMIT='f'.repeat(40);
 else if(kind==='window')jest.mocked(Date.now).mockReturnValue(Date.parse(runtime.identity().expiresAt));
 else{const inputs:typeof import('./diagnostic-process-inputs')=require('./diagnostic-process-inputs'),original=inputs.currentDiagnosticColdInputs;jest.spyOn(inputs,'currentDiagnosticColdInputs').mockImplementation(input=>{const value=original(input);return {...value,manifest:Buffer.from('wrong original bytes')};});}
 await expect(get(p,'/api/v1/health')).rejects.toThrow();
 expect(runtime.snapshot().reader.state).not.toBe('WAITING');
});
