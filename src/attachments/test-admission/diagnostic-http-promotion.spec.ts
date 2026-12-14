/** Driver/process/resource model; stock HTTP + actual Nest/Boot/RunLedger/managers.
 * No SQL/provider/native/clean-process acceptance is claimed by these tests. */
const model = {
  queries: [] as string[],
  active: false,
  now: 0,
  loadGate: undefined as Promise<void> | undefined,
  closing: false,
  closeEntered: false,
  closeGate: undefined as Promise<void> | undefined,
  resourceLoads: 0,
  resourceEnds: 0,
  source: undefined as any,
  candidates: new Map<string, any>(),
  attempts: new Map<string, string>(),
  cpuOptions:undefined as any,
  cpuSessions:0,
  cpuDisconnects:0,
  cpuMissing:false,
  cpuDebt:false,
  cpuCallbacks:[] as Function[],
  cpuModuleLoads:0,
};
jest.mock('./diagnostic-api-cpu-capture',()=>{model.cpuModuleLoads++;return jest.requireActual('./diagnostic-api-cpu-capture');});
jest.mock('node:inspector',()=>({Session:class {
  constructor(){model.cpuSessions++;}
  connect(){}
  post(method:string,_params:any,callback:Function){if(model.cpuMissing)model.cpuCallbacks.push(callback);else callback(null,method==='Profiler.stop'?{profile:{startTime:0,endTime:0,nodes:[],samples:[],timeDeltas:[]}}:{});}
  disconnect(){model.cpuDisconnects++;if(!model.cpuDebt)for(const cb of model.cpuCallbacks.splice(0))process.nextTick(cb,Error('CLOSED'));}
}}));
jest.mock("./diagnostic-database-preflight", () => ({
  preflightDiagnosticDatabase: jest.fn(async () => {}),
}));
jest.mock("./diagnostic-processor-resources", () => ({
  createDiagnosticProcessorResources: () => {
    const receipt = Object.freeze({});
    return {
      async load() {
        model.resourceLoads++;
        if (model.loadGate) await model.loadGate;
        const { ImageProcessor } = require("../processing/image-processor");
        return {
          imageProcessor: new ImageProcessor(),
          videoProcessor: undefined,
        };
      },
      async finishResourcePhase() {
        model.resourceEnds++;
        return receipt;
      },
      inspectClosure(value: any) {
        if (value !== receipt) throw Error("FOREIGN_RESOURCE");
      },
    };
  },
}));
jest.mock("pg", () => {
  class Client extends require("node:events").EventEmitter {
    release = () => {};
    connect(cb: any) {
      queueMicrotask(() => cb());
    }
    query(text: string, values: any[], cb: any) {
      model.queries.push(text);
      let rows: any[] = [{}];
      if (
        text.startsWith("INSERT INTO phase30_test_execution.request_candidates")
      ) {
        model.candidates.set(values[1], {
          candidate_key: values[1],
          method: values[2],
          path: values[3],
          auth_class: values[4],
          ingress_bytes: values[5],
          egress_bytes: values[6],
        });
      } else if (
        text.startsWith("INSERT INTO phase30_test_execution.request_attempts")
      ) {
        model.attempts.set(values[1], values[2]);
      } else if (text.startsWith("SELECT attempt_key,candidate_key")) {
        const entry = [...model.attempts].find(
          ([, candidate]) => candidate === values[1],
        );
        rows = entry
          ? [{ attempt_key: entry[0], candidate_key: entry[1] }]
          : [];
      } else if (text.startsWith("SELECT c.candidate_key")) {
        rows = [model.candidates.get(model.attempts.get(values[1])!)];
      } else if (text.startsWith("SELECT expires_at,clock_timestamp")) {
        rows = [
          {
            expires_at: new Date("2026-11-25T00:10:00.000Z"),
            observed_at: new Date(model.now),
          },
        ];
      } else if (text.includes("startup_expectations")) {
        const keys = [
            "waitingNonce",
            "runId",
            "activationId",
            "sourceSha",
            "manifestSha256",
            "service",
            "branch",
            "notBefore",
            "expiresAt",
          ],
          entry: any = {
            schema: 1,
            expectedDeploymentId: "dep-model",
            processorResourcesSha256: "b".repeat(64),
            observedAt: new Date(model.now).toISOString(),
          };
        keys.forEach((k, i) => (entry[k] = values[i]));
        rows = [{ entry, observed_at: new Date(model.now) }];
      } else if (text.startsWith("SELECT c.state,c.armed_at")) {
        const [
          runId,
          activationId,
          sourceSha,
          manifestSha256,
          service,
          branch,
          deploymentId,
          bootId,
          notBefore,
          expiresAt,
        ] = values;
        const receipt = {
          service,
          branch,
          sha: sourceSha,
          manifestSha256,
          deploymentId,
          bootId,
          observedAt: new Date(model.now).toISOString(),
          liveObserved: true,
          originalDisabledCommandObserved: true,
          allFourFlagsFalseObserved: true,
        };
        rows = [
          {
            state: "RECEIPT_STORED",
            run_state: "PREPARED",
            armed_at: new Date(model.now),
            receipt,
            receipt_stored_at: new Date(model.now),
            consumed_at: null,
          },
        ];
      } else if (text.startsWith("SELECT state FROM"))
        rows = [{ state: "ACTIVE" }];
      if (text === "COMMIT" && model.closing) {
        model.closeEntered = true;
        void model.closeGate!.then(() => cb(undefined, { rowCount: 1, rows }));
      } else queueMicrotask(() => cb(undefined, { rowCount: 1, rows }));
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
import * as httpRuntime from "./diagnostic-http-runtime";
import * as startup from "./startup-expectation-reader";
import { Server } from "node:http";
it("fixed promotion rejects foreign application capsules before Server or native work", () => {
  const promote = (httpRuntime as any).promoteOriginalDiagnosticHttpRuntime,
    check = (startup as any).assertOriginalStartupApplicationCapsule;
  expect(typeof promote).toBe("function");
  expect(typeof check).toBe("function");
  const hook = jest.fn(),
    listen = jest.spyOn(Server.prototype, "listen");
  try {
    for (const value of [
      {},
      Object.defineProperty({}, "waiting", { get: hook }),
      new Proxy({}, { get: hook }),
    ]) {
      expect(() => check(value)).toThrow();
      expect(() => promote(value)).toThrow();
    }
    expect(hook).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  } finally {
    listen.mockRestore();
  }
});

import { createServer, request } from "node:http";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
import type { AddressInfo } from "node:net";
const envKeys = [
  "NODE_ENV",
  "PHASE30_API_CPU_CAPTURE",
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
  "AUTH_PERSISTENCE",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "STORAGE_PROVIDER",
  "STORAGE_API_URL",
  "STORAGE_BUCKET",
  "STORAGE_ACCESS_KEY_ID",
  "STORAGE_SECRET_ACCESS_KEY",
  "SWAGGER_ENABLED",
  "PUBLIC_APP_URL",
  "CORS_ALLOWED_ORIGINS",
];
async function freePort() {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r, j) => s.close((e) => (e ? j(e) : r())));
  return p;
}
async function get(port: number, path: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, agent: false },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () =>
          resolve({ status: res.statusCode!, body: JSON.parse(data) }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}
async function until(check: () => boolean) {
  const deadline = performance.now() + 10000;
  while (!check()) {
    if (performance.now() > deadline) throw Error("MODEL_NOT_READY");
    await new Promise<void>((r) => setTimeout(r, 5));
  }
}
it.each([
  "active",
  "routed-delete",
  "routed-delete-unowned",
  "active-memory",
  "active-default",
  "authenticated-body-close",
  "authenticated-response-close",
  "stop-load",
  "flags-load",
  "stop-init",
  "reader-close",
  "bad-config",
  "cpu-inert",
  "cpu-inert-false",
  "cpu-clean",
  "cpu-stop-setup",
  "cpu-native-debt",
  "provider-pending",
  "provider-inspect-failure",
  "provider-snapshot-failure",
  "provider-logger-failure",
  "provider-unknown",
] as const)(
  "original private capsule lifecycle: %s",
  async (scenario) => {
    // A failed original inspection deliberately retains an unknown owner. Each
    // added provider model gets a fresh module lifetime instead of clearing debt.
    if(scenario.startsWith('provider-'))jest.resetModules();
    const runtimeStartup:typeof startup=scenario.startsWith('provider-')?require('./startup-expectation-reader'):startup;
    const root=createControlledImagePlanRoot(true);
    if(scenario.startsWith("routed-delete")){
      (root.inventory.attachments[0] as any).parent=null;
      root.operations.push({kind:"DELETE",key:"owner-delete",attachmentId:root.inventory.attachments[0].id,principal:{kind:"ACTOR",actorId:root.inventory.actors[0].id,sessionId:root.inventory.actors[0].sessionIds[0]},assertion:"NORMAL_AUTHORIZATION",attemptKeys:["owner-delete-attempt"],charges:{authenticatedRequests:1,anonymousRequests:0,ingressBytes:0,authenticatedEgressBytes:0,anonymousEgressBytes:0,processingAttempts:0},slotKeys:[]});
    }
    const f = createPinnedPlanOptions(root),
      saved = new Map(envKeys.map((k) => [k, process.env[k]])),
      descriptors = ["platform", "arch", "execArgv"].map(
        (k) => [k, Object.getOwnPropertyDescriptor(process, k)!] as const,
      );
    let owner: any;
    model.candidates.clear();
    model.attempts.clear();
    model.queries = [];
    model.closing = false;
    model.closeEntered = false;
    model.closeGate = undefined;
    model.resourceLoads = 0;
    model.resourceEnds = 0;
    model.cpuSessions=0;model.cpuDisconnects=0;model.cpuMissing=false;model.cpuOptions=undefined;model.cpuDebt=false;model.cpuCallbacks=[];
    model.now = f.nowMs!;
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    model.loadGate =
      scenario === "stop-load" || scenario === "flags-load" ? gate : undefined;
    let initEntered = false;
    let providerEntered=false,providerInspected=false;
    let uploadObserverOptions: any;
    try {
      if(scenario==='active'){
        const module=require('./diagnostic-upload-observation'),original=module.createDiagnosticUploadObservation;
        jest.spyOn(module,'createDiagnosticUploadObservation').mockImplementation((options:any)=>{uploadObserverOptions=options;return original(options);});
      }
      if(scenario.startsWith('cpu-')){
        const module=require('../service/attachment-finalize-service'),Original=module.AttachmentFinalizeService;
        jest.spyOn(module,'AttachmentFinalizeService').mockImplementation(((...args:any[])=>{
          model.cpuOptions=args[3];return Reflect.construct(Original,args);
        }) as any);
      }
      for (const k of envKeys) {
        const value = (f.env as any)[k];
        value === undefined ? delete process.env[k] : (process.env[k] = value);
      }
      if(scenario.startsWith('cpu-')&&!scenario.startsWith('cpu-inert'))process.env.PHASE30_API_CPU_CAPTURE='true';
      if(scenario==='cpu-inert-false')process.env.PHASE30_API_CPU_CAPTURE='false';
      Object.assign(process.env, {
        DATABASE_URL:
          "postgresql://fixture:public-dummy@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
        PUBLIC_APP_URL: "http://localhost:3000",
        CORS_ALLOWED_ORIGINS: "http://localhost:3000",
        AUTH_PERSISTENCE: "postgres",
        JWT_ACCESS_SECRET: "fixture-access-secret-12345678901234567890",
        JWT_REFRESH_SECRET: "fixture-refresh-secret-12345678901234567890",
        STORAGE_PROVIDER: "r2",
        STORAGE_API_URL:
          "https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com",
        STORAGE_BUCKET: "congdongngonngu",
        STORAGE_ACCESS_KEY_ID: "fixture-access",
        STORAGE_SECRET_ACCESS_KEY: "fixture-secret",
        SWAGGER_ENABLED: "false",
      });
      for (const [k, d] of descriptors)
        Object.defineProperty(process, k, {
          ...d,
          value: k === "platform" ? "linux" : k === "arch" ? "x64" : [],
        });
      jest.spyOn(Date, "now").mockReturnValue(model.now);
      jest.spyOn(console, "info").mockImplementation(() => {});
      if(scenario.startsWith('provider-')){
        const provider=require('../storage/diagnostic-r2-storage'),originalFactory=provider.createDiagnosticR2AttachmentStorage;
        jest.spyOn(provider,'createDiagnosticR2AttachmentStorage').mockImplementation((config:any)=>{
          const native=originalFactory(config);
          return {storage:native.storage,observation:{...native.observation,
            async observeOriginalSettlement(){const receipt=await native.observation.observeOriginalSettlement();providerEntered=true;if(scenario==='provider-pending')await gate;return receipt;},
            inspectReceipt(receipt:any){const result=native.observation.inspectReceipt(receipt);if(scenario==='provider-inspect-failure')throw Error('MODELED_INSPECT_FAILURE');providerInspected=true;return result;},
            snapshot(){if(scenario==='provider-snapshot-failure')throw Error('MODELED_SNAPSHOT_FAILURE');const value=native.observation.snapshot();return scenario==='provider-unknown'?{...value,state:'UNKNOWN'}:value;},
          }};
        });
        if(scenario==='provider-logger-failure')jest.mocked(console.info).mockImplementation(line=>{if(JSON.parse(line).kind==='DIAGNOSTIC_PROVIDER_CLOSED')throw Error('MODELED_LOGGER_FAILURE');});
      }
      if (scenario === "reader-close") {
        const reader = runtimeStartup.createDiagnosticStartupExpectation({
          activation: {
            expectedSourceSha: f.activation.expectedSourceSha!,
            expectedManifestSha256: f.activation.expectedManifestSha256!,
          },
          manifest: f.manifest!,
          config: f.config!,
        })!;
        owner = reader;
        const token = await reader.read(),
          pair = reader.claimBoot(token!);
        await runtimeStartup.prepareDiagnosticBoot(pair.binding);
        await pair.boot.activate();
        pair.boot.stop();
        await pair.boot.observeStopped();
        model.closing = true;
        model.closeGate = gate;
        const close = pair.boot.closeRunForShutdown();
        void close.catch(() => {});
        await until(() => model.closeEntered);
        const final = reader.finishResourcePhase();
        void final.catch(() => {});
        await new Promise<void>((r) => setImmediate(r));
        expect(reader.snapshot().pg.endRequested).toBe(false);
        releaseGate();
        await close;
        await final;
        expect(reader.snapshot().pg.state).toBe("CLOSED");
        return;
      }
      const port = await freePort();
      process.env.PORT = String(port);
      const listen = jest.spyOn(Server.prototype, "listen");
      if (scenario === "stop-init") {
        const { NestApplication } = require("@nestjs/core"),
          original = NestApplication.prototype.init;
        jest
          .spyOn(NestApplication.prototype, "init")
          .mockImplementation(async function (this: any, ...args: any[]) {
            const result = await original.apply(this, args);
            initEntered = true;
            await gate;
            return result;
          });
      }
      if (scenario === "bad-config") process.env.STORAGE_PROVIDER = "disabled";
      if (scenario === "active-memory") process.env.AUTH_PERSISTENCE = "memory";
      if (scenario === "active-default") delete process.env.AUTH_PERSISTENCE;
      owner = await runtimeStartup.startDiagnosticRuntime({
        activation: {
          expectedSourceSha: f.activation.expectedSourceSha!,
          expectedManifestSha256: f.activation.expectedManifestSha256!,
        },
        manifest: f.manifest!,
        config: f.config!,
      });
      if (scenario === "bad-config") {
        await until(() => owner.snapshot().reader.pg.state === "CLOSED");
        expect(model.resourceLoads).toBe(0);
        expect(
          jest
            .mocked(console.info)
            .mock.calls.map((c) => JSON.parse(c[0]))
            .filter((r) => r.kind === "DIAGNOSTIC_PROMOTION"),
        ).toEqual([]);
        expect(
          model.queries.some((sql) =>
            sql.startsWith(
              "UPDATE phase30_test_execution.runs SET state='CLOSED'",
            ),
          ),
        ).toBe(true);
        const failed = await owner.stop();
        expect(() => owner.inspectClosure(failed)).toThrow();
        return;
      }
      if (
        ![
          "active",
          "active-memory",
          "active-default",
          "routed-delete",
          "routed-delete-unowned",
          "authenticated-body-close",
          "authenticated-response-close",
          "cpu-inert",
          "cpu-inert-false",
          "cpu-clean",
          "cpu-stop-setup",
          "cpu-native-debt",
          "provider-pending",
          "provider-inspect-failure",
          "provider-snapshot-failure",
          "provider-logger-failure",
          "provider-unknown",
        ].includes(scenario)
      ) {
        await until(() =>
          scenario === "stop-init" ? initEntered : model.resourceLoads === 1,
        );
        expect(owner.snapshot().state).toBe("WAITING");
        const stages = jest
          .mocked(console.info)
          .mock.calls.map((c) => JSON.parse(c[0]))
          .filter((r) => r.kind === "DIAGNOSTIC_PROMOTION")
          .map((r) => r.stage);
        expect(stages).toEqual(
          scenario === "stop-init"
            ? ["CONFIGURED", "RESOURCES_READY", "APPLICATION_CREATED"]
            : ["CONFIGURED"],
        );
        if (scenario === "flags-load") {
          process.env.ATTACHMENTS_IMAGE_ENABLED = "true";
          releaseGate();
          await until(
            () =>
              owner.snapshot().reader.state === "STOPPED" ||
              owner.snapshot().reader.state === "DEBT",
          );
        } else {
          const stopping = owner.stop();
          let ended = false;
          void stopping.then(() => (ended = true));
          await new Promise<void>((r) => setImmediate(r));
          expect(ended).toBe(false);
          expect(owner.snapshot().reader.pg.endRequested).toBe(false);
          expect(model.resourceEnds).toBe(0);
          releaseGate();
          await stopping;
        }
        const receipt = await owner.stop();
        expect(owner.inspectClosure(receipt)).toBe(
          "OWNED_DIAGNOSTIC_WAITING_CLOSED",
        );
        expect(model.resourceEnds).toBe(1);
        expect(owner.snapshot().reader.pg.state).toBe("CLOSED");
        expect(listen).toHaveBeenCalledTimes(1);
        return;
      }
      await until(
        () =>
          owner.snapshot().state === "ACTIVE" ||
          owner.snapshot().state === "DEBT",
      );
      expect({
        state: owner.snapshot().state,
        resources: model.resourceLoads,
        tail: model.queries.slice(-3),
      }).toEqual({ state: "ACTIVE", resources: 1, tail: expect.any(Array) });
      expect(model.resourceLoads).toBe(1);
      expect(listen).toHaveBeenCalledTimes(1);
      expect((await get(port, "/api/v1/health")).status).toBe(200);
      if(scenario==='active'){
        expect(root.operations.filter(o=>o.kind==='UPLOAD').every(o=>o.creatorAttemptKey===undefined)).toBe(true);
        expect(uploadObserverOptions).toMatchObject({progress:true,identity:{runId:root.envelope.runId,sourceSha:f.activation.expectedSourceSha,manifestSha256:f.activation.expectedManifestSha256}});
      }
      if(scenario.startsWith('provider-')){
        // Real fixed promotion/stop composition and native zero-use provider owner;
        // delayed settlement and inspection failures are explicit boundary models.
        const frames=()=>jest.mocked(console.info).mock.calls.map(c=>JSON.parse(c[0])).filter(f=>f.kind==='DIAGNOSTIC_PROVIDER_CLOSED');
        expect(frames()).toEqual([]);const stopping=owner.stop();void stopping.catch(()=>{});
        if(scenario==='provider-pending'){await until(()=>providerEntered);expect(providerInspected).toBe(false);expect(frames()).toEqual([]);expect(model.resourceEnds).toBe(0);releaseGate();}
        if(scenario==='provider-inspect-failure'){await expect(stopping).rejects.toThrow();expect(frames()).toEqual([]);expect(owner.snapshot().state).not.toBe('CLOSED');}
        else {const receipt=await stopping;expect(owner.inspectClosure(receipt)).toBe('OWNED_DIAGNOSTIC_WAITING_CLOSED');expect(providerInspected).toBe(true);await owner.stop();const expected=scenario==='provider-snapshot-failure'||scenario==='provider-unknown'?0:1;expect(frames()).toHaveLength(expected);if(expected){expect(frames()[0]).toMatchObject({runId:root.envelope.runId,sourceSha:f.activation.expectedSourceSha,manifestSha256:f.activation.expectedManifestSha256,originalClosureInspected:true,scope:'PROVIDER_ONLY_NOT_APPLICATION_SQL_OR_REMOTE_ABSENCE',sdk:{total:0,put:0,head:0,get:0,delete:0,other:0,overflow:false,unknown:false}});}}
        return;
      }
      if(scenario.startsWith("routed-delete")){
        // Fixed application composition is real; native identity/SQL/context are
        // modeled here. Real PG/domain/race coverage lives in the SQL fixture.
        const actor=root.inventory.actors[0],context=Object.freeze({});
        const {SessionService}=require("../../auth/session/session.service"),{ReadPolicyBinding}=require("./read-policy-binding"),{ControlledAttachmentReads}=require("./controlled-attachment-reads"),{AttachmentReadService}=require("../service/attachment-read-service");
        jest.spyOn(SessionService.prototype,"authenticate").mockResolvedValue({user:{id:actor.id},claims:{sid:actor.sessionIds[0]}} as any);
        const binding=jest.spyOn(ReadPolicyBinding.prototype,"bind").mockResolvedValue({deleteContext:context} as any);
        jest.spyOn(ControlledAttachmentReads.prototype,"ownsDelete").mockReturnValue(scenario==="routed-delete");
        const remove=jest.spyOn(AttachmentReadService.prototype,"delete").mockImplementation(async(...args:any[])=>{expect(args[1]).toBe(root.inventory.attachments[0].id);expect(args[2]).toBe(context);return {state:"DELETED"};});
        const outcome=await new Promise<{status:number;body:any}>((resolve,reject)=>{
          const req=request({host:"127.0.0.1",port,path:"/api/v1/attachments/"+root.inventory.attachments[0].id,method:"DELETE",agent:false,headers:{Authorization:"Bearer model-only"}},res=>{const chunks:Buffer[]=[];res.on("data",chunk=>chunks.push(Buffer.from(chunk)));res.on("end",()=>resolve({status:res.statusCode!,body:JSON.parse(Buffer.concat(chunks).toString())}));});req.on("error",reject);req.end();
        });
        expect(outcome.status).toBe(scenario==="routed-delete"?200:503);
        if(scenario==="routed-delete")expect(outcome.body.data).toEqual({state:"DELETED"});
        expect(binding).toHaveBeenCalledWith(expect.anything(),{kind:"DELETE",attachmentId:root.inventory.attachments[0].id});expect(remove).toHaveBeenCalledTimes(scenario==="routed-delete"?1:0);
        for(const key of ["ATTACHMENTS_ENABLED","ATTACHMENTS_IMAGE_ENABLED","ATTACHMENTS_VIDEO_ENABLED","ATTACHMENTS_TEXT_ENABLED"])expect(process.env[key]).toBe("false");
        const receipt=await owner.stop();expect(owner.inspectClosure(receipt)).toBe("OWNED_DIAGNOSTIC_WAITING_CLOSED");return;
      }
      if(scenario.startsWith('cpu-')){
        expect(model.cpuSessions).toBe(0);
        if(scenario.startsWith('cpu-inert')){
          process.env.PHASE30_API_CPU_CAPTURE='true'; // Assembly choice is immutable.
          expect(model.cpuOptions.diagnosticBeginCpuCapture).toBeUndefined();
          expect(model.cpuModuleLoads).toBe(0);
          const receipt=await owner.stop();expect(owner.inspectClosure(receipt)).toBe('OWNED_DIAGNOSTIC_WAITING_CLOSED');return;
        }
        process.env.PHASE30_API_CPU_CAPTURE='false'; // Already opted in at assembly.
        if(scenario!=='cpu-clean')model.cpuMissing=true;
        model.cpuDebt=scenario==='cpu-native-debt';
        const began=model.cpuOptions.diagnosticBeginCpuCapture();
        if(scenario==='cpu-clean'){
          const finish=await began;await finish();
          await (await model.cpuOptions.diagnosticBeginCpuCapture())();
          expect(model.cpuSessions).toBe(1);expect(model.cpuDisconnects).toBe(1);
          const receipt=await owner.stop();expect(owner.inspectClosure(receipt)).toBe('OWNED_DIAGNOSTIC_WAITING_CLOSED');
        }else{
          const ending=owner.stop();void ending.catch(()=>{});
          await (await began)();
          if(scenario==='cpu-native-debt'){
            await expect(ending).rejects.toThrow();expect(owner.snapshot().state).not.toBe('CLOSED');
          }else{const receipt=await ending;expect(owner.inspectClosure(receipt)).toBe('OWNED_DIAGNOSTIC_WAITING_CLOSED');}
          expect(model.cpuSessions).toBe(1);expect(model.cpuDisconnects).toBe(1);
        }
        return;
      }
      const unauthorized = await new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port,
            path: "/api/v1/attachments",
            method: "POST",
            agent: false,
            headers: {
              "Content-Type": "application/json",
              "Content-Length": "2",
            },
          },
          (res) => {
            res.resume();
            res.once("end", () => resolve(res.statusCode!));
          },
        );
        req.on("error", reject);
        req.end("{}");
      });
      expect(unauthorized).toBe(401);
      if (scenario.startsWith("authenticated-")) {
        // Authentication is explicitly modeled; body/response lifetime uses stock Node HTTP.
        const server: any = listen.mock.instances[0],
          emit = server.emit;
        let incoming: any,
          incomingResponse: any,
          bodyClosed = false;
        jest
          .spyOn(server, "emit")
          .mockImplementation((event: any, ...args: any[]) => {
            if (event === "request") {
              incoming = args[0];
              incomingResponse = args[1];
            }
            return Reflect.apply(emit, server, [event, ...args]);
          });
        const manifest = JSON.parse(Buffer.from(f.manifest!).toString("utf8"));
        const actor = manifest.inventory.actors[0];
        const {
          InitiationPolicyBinding,
        } = require("./initiation-policy-binding");
        const binding = jest.spyOn(InitiationPolicyBinding.prototype, "bind");
        const {
          SessionService,
        } = require("../../auth/session/session.service");
        jest
          .spyOn(SessionService.prototype, "authenticate")
          .mockImplementation(async () => {
            expect(incoming).toBeDefined();
            if (!incoming.closed)
              await new Promise<void>((resolve) =>
                incoming.once("close", resolve),
              );
            expect(incoming.aborted).toBe(false);
            bodyClosed = true;
            if (scenario === "authenticated-response-close") {
              incomingResponse.destroy();
              if (!incomingResponse.closed)
                await new Promise<void>((resolve) =>
                  incomingResponse.once("close", resolve),
                );
            }
            return {
              user: { id: actor.id },
              claims: { sid: actor.sessionIds[0] },
            } as any;
          });
        const outcome = new Promise<number>((resolve, reject) => {
          const req = request(
            {
              host: "127.0.0.1",
              port,
              path: "/api/v1/attachments",
              method: "POST",
              agent: false,
              headers: {
                Authorization: "Bearer model-only",
                "Content-Type": "application/json",
                "Content-Length": "2",
              },
            },
            (res) => {
              res.resume();
              res.once("end", () => resolve(res.statusCode!));
            },
          );
          req.setTimeout(5000, () => req.destroy(Error("MODEL_HTTP_TIMEOUT")));
          req.once("error", reject);
          req.end("{}");
        });
        if (scenario === "authenticated-response-close") {
          await expect(outcome).rejects.toMatchObject({ code: "ECONNRESET" });
        } else {
          // The controlled policy deliberately fails closed as503 for unmatched input.
          expect(await outcome).toBe(503);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(bodyClosed).toBe(true);
        expect(binding).toHaveBeenCalledTimes(
          scenario === "authenticated-response-close" ? 0 : 1,
        );
      }

      expect((await get(port, "/api/v1/%61ttachments")).status).toBe(503);
      expect(
        jest.mocked(console.info).mock.calls.map((c) => JSON.parse(c[0]).kind),
      ).toEqual([
        "DIAGNOSTIC_WAITING",
        "DIAGNOSTIC_BOOT_WAITING",
        ...Array(5).fill("DIAGNOSTIC_PROMOTION"),
      ]);
      const progress = jest
        .mocked(console.info)
        .mock.calls.map((c) => JSON.parse(c[0]))
        .filter((r) => r.kind === "DIAGNOSTIC_PROMOTION");
      expect(progress.map((r) => r.stage)).toEqual([
        "CONFIGURED",
        "RESOURCES_READY",
        "APPLICATION_CREATED",
        "APPLICATION_INITIALIZED",
        "HTTP_PUBLISHED",
      ]);
      for (const record of progress) {
        expect(Object.keys(record).sort()).toEqual([
          "elapsedMs",
          "kind",
          "runId",
          "stage",
        ]);
        expect(record.runId).toBe(
          JSON.parse(Buffer.from(f.manifest!).toString("utf8")).envelope.runId,
        );
        expect(
          Number.isSafeInteger(record.elapsedMs) && record.elapsedMs >= 0,
        ).toBe(true);
      }
      const receipt = await owner.stop();
      expect(owner.inspectClosure(receipt)).toBe(
        "OWNED_DIAGNOSTIC_WAITING_CLOSED",
      );
      expect(model.resourceEnds).toBe(1);
      expect(owner.snapshot().reader.pg.state).toBe("CLOSED");
    } finally {
      releaseGate();
      if (owner) {
        if(scenario==='cpu-stop-setup'||scenario==='cpu-native-debt'||scenario==='provider-inspect-failure')await owner.stop().catch(()=>{});
        else await owner.stop();
      }
      jest.restoreAllMocks();
      for (const [k, d] of descriptors) Object.defineProperty(process, k, d);
      for (const [k, v] of saved)
        v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  },
  20000,
);
