import {diagnosticListenerHost} from './diagnostic-runtime-identity';
import {types} from 'node:util';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import type {DiagnosticPgSql} from './diagnostic-pg-owner';
import type {createDiagnosticStartupExpectation,StartupWaitingIdentity} from './startup-expectation-reader';
import {success} from '../../common/http/api-response';
export interface OriginalStartupRuntimeCapsule {
 readonly reader:NonNullable<ReturnType<typeof createDiagnosticStartupExpectation>>;
 readonly sql:DiagnosticPgSql;
 readonly identity:Readonly<StartupWaitingIdentity>;
 readonly signal:AbortSignal;
}
declare const closureBrand:unique symbol;
export interface WaitingHttpClosure {readonly [closureBrand]:true;}
const used=new WeakSet<object>();
const unavailable=()=>Error('DIAGNOSTIC_HTTP_RUNTIME');
/** Internal fixed consumer only. Public minting belongs exclusively to the reader owner. */
export function createOriginalDiagnosticHttpRuntime(capsule:OriginalStartupRuntimeCapsule){
 // Lazy edge avoids reader?fixed factory?reader initialization cycles. No fallback verifier.
 const {assertOriginalStartupRuntimeCapsule}=require('./startup-expectation-reader');
 if(typeof assertOriginalStartupRuntimeCapsule!=='function')throw unavailable();
 assertOriginalStartupRuntimeCapsule(capsule);
 if(used.has(capsule)||capsule.signal.aborted)throw unavailable();
 const raw=process.env.PORT;
 if(typeof raw!=='string'||!/^[1-9][0-9]{0,4}$/.test(raw)||Number(raw)>65535)throw unavailable();
 const host=diagnosticListenerHost(capsule.identity.service);
 used.add(capsule);
 const sockets=new Set<Socket>(),requests=new Set<IncomingMessage>(),responses=new Set<ServerResponse>(),pairs=new WeakMap<IncomingMessage,ServerResponse>();
 let sealed=false,unknown=false,closed=false,listenSettled=false,readySettled=false,closeRequested=false;
 let receipt:WaitingHttpClosure|undefined;
 let activeHandler:import("node:http").RequestListener|undefined;
 let resolveClosure!:(value:WaitingHttpClosure)=>void;
 const closure=new Promise<WaitingHttpClosure>(resolve=>{resolveClosure=resolve;});
 let resolveReady!:()=>void,rejectReady!:(error:Error)=>void;
 const ready=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});void ready.catch(()=>undefined);
 function complete(){if(sealed&&closed&&listenSettled&&!unknown&&!sockets.size&&!requests.size&&!responses.size&&!receipt){receipt=Object.freeze({}) as WaitingHttpClosure;resolveClosure(receipt);}}
 function settleReady(error?:Error){if(readySettled)return;readySettled=true;error?rejectReady(error):resolveReady();}
 // Own all transport references from creation, not after Nest/health acceptance.
 const server=createServer((req,res)=>{
  if(!sockets.has(req.socket)){unknown=true;req.destroy();return;}
  requests.add(req);responses.add(res);pairs.set(req,res);
  req.once('close',()=>{requests.delete(req);complete();});res.once('close',()=>{responses.delete(res);complete();});
  req.on('error',()=>{req.destroy();});res.on('error',()=>{res.destroy();});
  try{
   assertOriginalStartupRuntimeCapsule(capsule);
   if(sealed||capsule.signal.aborted)throw unavailable();
   if(activeHandler){activeHandler(req,res);return;}
   // No parser, auth, Nest or resource work is reachable in this waiting phase.
   const health=req.url==='/api/v1/health'&&(req.method==='GET'||req.method==='HEAD');
   const environment=process.env.NODE_ENV;
   if(!['development','test','production'].includes(environment??''))throw unavailable();
   const value=health?success({status:'ok',service:'congdongngonngu-backend',environment}):{success:false,error:{code:'ATTACHMENTS_UNAVAILABLE',message:'Attachments are temporarily unavailable'}};
   const bytes=Buffer.from(JSON.stringify(value));res.statusCode=health?200:503;
   res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Content-Length',bytes.length);res.setHeader('Cache-Control','private, no-store');
   if(!health)res.setHeader('Connection','close');res.end(req.method==='HEAD'?undefined:bytes);
  }catch{res.destroy();}
 });
 server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>socket.destroy());socket.once('close',()=>{sockets.delete(socket);complete();});if(sealed)socket.destroy();});
 server.on('clientError',(_error,socket)=>{socket.destroy();});
 server.on('error',(error:Error)=>{
  const own=(key:string)=>{const descriptor=Object.getOwnPropertyDescriptor(error,key);return descriptor&&'value'in descriptor?descriptor.value:undefined;};
  const knownFailedBind=!listenSettled&&!closed&&!types.isProxy(error)&&types.isNativeError(error)&&
   own('code')==='EADDRINUSE'&&own('syscall')==='listen'&&own('address')===host&&own('port')===Number(raw);
  // Startup rejection and original transport closure are separate outcomes.
  // Stock Node closes/nulls a failed bind handle before emitting this exact error.
  if(!knownFailedBind)unknown=true;
  listenSettled=true;settleReady(unavailable());stop();
 });
 server.on('close',()=>{
  closed=true;
  // Fixed IPv4 + exclusive stock Node listen: close invalidates its listening generation.
  // dns.lookup(IP) queues no native DNS work; its nextTick precedes this close event.
  // A cancelled original attempt suppresses listening rather than calling its callback.
  if(sealed&&closeRequested)listenSettled=true;
  settleReady(unavailable());complete();
 });
 function requestTransportClose(){closeRequested=true;try{server.close(()=>undefined);}catch{unknown=true;}}
 function transportClose(){
  sealed=true;activeHandler=undefined;
  for(const res of responses)res.destroy();for(const req of requests)req.destroy();for(const socket of sockets)socket.destroy();
  if(!closed)requestTransportClose();complete();return closure;
 }
 function stop(){
  if(!sealed){sealed=true;try{capsule.reader.stop();}catch{unknown=true;}capsule.signal.removeEventListener('abort',stop);
   for(const res of responses)res.destroy();for(const req of requests)req.destroy();for(const socket of sockets)socket.destroy();
  }
  // Retry the original close request if a sealed listener ever reports a late ACK.
  // The callback itself remains insufficient; actual close is always required.
  if(!closed)requestTransportClose();
  activeHandler=undefined;
  const application=originalHttpStates.get(capsule)?.application;
  if(application)void application.stop().catch(()=>undefined);
  complete();return closure;
 }
 originalHttpStates.set(capsule,{server,requests,responses,pairs,transportClose,inspectTransport(value){if(!receipt||value!==receipt||unknown)throw unavailable();},publish(application,handler){if(sealed||activeHandler||capsule.signal.aborted||application.waiting!==capsule)throw unavailable();activeHandler=handler;}});
 capsule.signal.addEventListener('abort',stop,{once:true});
 // The original listen lifetime is registered by state before dispatch/reentrancy.
 try{server.listen({port:Number(raw),host,exclusive:true},()=>{closed=false;if(receipt)unknown=true;listenSettled=true;try{assertOriginalStartupRuntimeCapsule(capsule);if(sealed||capsule.signal.aborted)throw unavailable();settleReady();}catch{settleReady(unavailable());stop();}complete();});}
 catch{unknown=true;listenSettled=true;settleReady(unavailable());stop();}
 if(capsule.signal.aborted)stop();
 return Object.freeze({ready,identity:()=>capsule.identity,snapshot:()=>Object.freeze({state:unknown?'UNKNOWN':receipt?'CLOSED':sealed?'STOPPING':'WAITING',pendingListen:!listenSettled,sockets:sockets.size,requests:requests.size,responses:responses.size}),stop,observeOriginalClosure:()=>closure,
  inspectClosure(value:WaitingHttpClosure){if(!receipt||value!==receipt||unknown)throw unavailable();return 'OWNED_WAITING_HTTP_CLOSED' as const;}});
}
import type { StartupBootBinding } from "./startup-expectation-reader";
import type {
  DiagnosticProcessBoot,
  DiagnosticCompositionTicket,
} from "./diagnostic-process-boot";
/** TYPE ONLY. Only the lexical reader wrapper can mint one original application capsule. */
export interface OriginalStartupApplicationCapsule {
  readonly waiting: OriginalStartupRuntimeCapsule;
  readonly binding: StartupBootBinding;
  readonly boot: DiagnosticProcessBoot;
  readonly ticket: DiagnosticCompositionTicket;
  readonly sql: DiagnosticPgSql;
  readonly processorResourcesSha256: string;
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly pg: ReturnType<
    typeof import("./diagnostic-pg-owner").createDiagnosticPgOwner
  >;
  readonly identity: Readonly<StartupWaitingIdentity>;
}
declare const applicationClosureBrand: unique symbol;
export interface DiagnosticApplicationClosure {
  readonly [applicationClosureBrand]: true;
}
export interface OriginalDiagnosticApplication {
  readonly ready: Promise<void>;
  stop(): Promise<DiagnosticApplicationClosure>;
  observeOriginalClosure(): Promise<DiagnosticApplicationClosure>;
  inspectClosure(
    receipt: DiagnosticApplicationClosure,
  ): "OWNED_DIAGNOSTIC_APPLICATION_CLOSED";
  snapshot(): Readonly<{ state: string; pendingOriginalTasks: number }>;
}
interface OriginalHttpState {
  server: import("node:http").Server;
  requests: Set<IncomingMessage>;
  responses: Set<ServerResponse>;
  pairs: WeakMap<IncomingMessage, ServerResponse>;
  publish(
    capsule: OriginalStartupApplicationCapsule,
    handler: import("node:http").RequestListener,
  ): void;
  transportClose(): Promise<WaitingHttpClosure>;
  inspectTransport(receipt: WaitingHttpClosure): void;
  application?: OriginalDiagnosticApplication;
}
const originalHttpStates = new WeakMap<object, OriginalHttpState>();
const usedApplications = new WeakSet<object>();
const applicationOwners = new Set<OriginalDiagnosticApplication>();
/** Fixed private consumer; never accepts an app/adapter/server/module or constructor callback. */
export function promoteOriginalDiagnosticHttpRuntime(
  capsule: OriginalStartupApplicationCapsule,
): OriginalDiagnosticApplication {
  const {
    assertOriginalStartupApplicationCapsule,
  } = require("./startup-expectation-reader");
  if (typeof assertOriginalStartupApplicationCapsule !== "function")
    throw unavailable();
  assertOriginalStartupApplicationCapsule(capsule);
  const owner = originalHttpStates.get(capsule.waiting);
  if (!owner || owner.application || usedApplications.has(capsule))
    throw unavailable();
  usedApplications.add(capsule);
  const application = buildOriginalApplication(capsule, owner, () =>
    assertOriginalStartupApplicationCapsule(capsule),
  );
  owner.application = application;
  applicationOwners.add(application);
  return application;
}
function buildOriginalApplication(
  capsule: OriginalStartupApplicationCapsule,
  http: OriginalHttpState,
  assertOriginal: () => void,
): OriginalDiagnosticApplication {
  // Fixed imports/captured original delegates occur synchronously before any resource await.
  const { NestFactory } =
    require("@nestjs/core") as typeof import("@nestjs/core");
  const { Module } =
    require("@nestjs/common") as typeof import("@nestjs/common");
  const { ExpressAdapter } =
    require("@nestjs/platform-express") as typeof import("@nestjs/platform-express");
  const { ConfigService } =
    require("@nestjs/config") as typeof import("@nestjs/config");
  const { DiagnosticProcessBoot, diagnosticServiceManagers } =
    require("./diagnostic-process-boot") as typeof import("./diagnostic-process-boot");
  const { AttachmentController, ATTACHMENT_HTTP_APPLICATION } =
    require("../http/attachment.controller") as typeof import("../http/attachment.controller");
  const { AccessTokenGuard } =
    require("../../auth/guards/access-token.guard") as typeof import("../../auth/guards/access-token.guard");
  const { OptionalAccessTokenGuard } =
    require("../../community/optional-access-token.guard") as typeof import("../../community/optional-access-token.guard");
  const { SessionService } =
    require("../../auth/session/session.service") as typeof import("../../auth/session/session.service");
  const { AccessTokenService } =
    require("../../auth/crypto/access-token") as typeof import("../../auth/crypto/access-token");
  const { HealthController } =
    require("../../health/health.controller") as typeof import("../../health/health.controller");
  const { PostgresIdentityRepository } =
    require("../../identity/postgres-identity.repository") as typeof import("../../identity/postgres-identity.repository");
  const { IDENTITY_REPOSITORY } =
    require("../../identity/identity.module") as typeof import("../../identity/identity.module");
  const { DIAGNOSTIC_HTTP_HOOKS } =
    require("../../common/http/diagnostic-http-hooks") as typeof import("../../common/http/diagnostic-http-hooks");
  const { createDiagnosticProcessorResources } =
    require("./diagnostic-processor-resources") as typeof import("./diagnostic-processor-resources");
  const { createDiagnosticUploadObservation } =
    require("./diagnostic-upload-observation") as typeof import("./diagnostic-upload-observation");
  const inspectSourceContext = (require("./controlled-source-upload") as typeof import("./controlled-source-upload")).ControlledSourceUploads.prototype.inspectDiagnosticContext,
    inspectReplayContext = (require("./controlled-completed-upload-replay") as typeof import("./controlled-completed-upload-replay")).ControlledCompletedUploadReplays.prototype.inspectDiagnosticContext;
  const { createDiagnosticR2AttachmentStorage } =
    require("../storage/diagnostic-r2-storage") as typeof import("../storage/diagnostic-r2-storage");
  const { AttachmentReadService } =
    require("../service/attachment-read-service") as typeof import("../service/attachment-read-service");
  const { AttachmentUploadService } =
    require("../service/attachment-upload-service") as typeof import("../service/attachment-upload-service");
  const { AttachmentFinalizeService } =
    require("../service/attachment-finalize-service") as typeof import("../service/attachment-finalize-service");
  const { AttachmentInitiationRepository, AttachmentInitiationUnavailable } =
    require("../initiation/attachment-initiation-repository") as typeof import("../initiation/attachment-initiation-repository");
  const { RequestAccounting } =
    require("./request-accounting") as typeof import("./request-accounting");
  const { createOwnedDiagnosticBodyParser } =
    require("./diagnostic-body-parser") as typeof import("./diagnostic-body-parser");
  const { InitiationPolicyBinding } =
    require("./initiation-policy-binding") as typeof import("./initiation-policy-binding");
  const { SourceUploadPolicyBinding } =
    require("./source-upload-policy-binding") as typeof import("./source-upload-policy-binding");
  const { FinalizePolicyBinding } =
    require("./finalize-policy-binding") as typeof import("./finalize-policy-binding");
  const { ReadPolicyBinding } =
    require("./read-policy-binding") as typeof import("./read-policy-binding");
  const {
    ATTACHMENT_INITIATION_POLICY,
  } = require("../http/attachment-initiation-policy.port");
  const {
    ATTACHMENT_UPLOAD_POLICY,
  } = require("../http/attachment-upload-policy.port");
  const {
    ATTACHMENT_FINALIZE_POLICY,
  } = require("../http/attachment-finalize-policy.port");
  const {
    ATTACHMENT_REQUEST_POLICY,
  } = require("../http/attachment-request-policy.port");
  const claimComposition = DiagnosticProcessBoot.prototype.claimComposition;
  const claimAuthority = DiagnosticProcessBoot.prototype.claimServiceAuthority;
  const closeRun = DiagnosticProcessBoot.prototype.closeRunForShutdown;
  const required = AccessTokenGuard.prototype.originalCanActivate,
    optional = OptionalAccessTokenGuard.prototype.originalCanActivate;
  const controllerMethods = Object.freeze({
    initiate: AttachmentController.prototype.originalInitiate,
    metadata: AttachmentController.prototype.originalMetadata,
    metadataPatch: AttachmentController.prototype.originalMetadataPatch,
    remove: AttachmentController.prototype.originalRemove,
    upload: AttachmentController.prototype.originalUpload,
    finalize: AttachmentController.prototype.originalFinalize,
    headContent: AttachmentController.prototype.originalHeadContent,
    getContent: AttachmentController.prototype.originalGetContent,
    headPreview: AttachmentController.prototype.originalHeadPreview,
    getPreview: AttachmentController.prototype.originalGetPreview,
  });
  const tasks = new Set<Promise<unknown>>();
  // One API-isolate capture attempt per genuine application, with no public grant.
  const cpuCaptureRequested=process.env.PHASE30_API_CPU_CAPTURE==='true';
  let cpuCaptureAttempted=false;
  let cpuCapture:ReturnType<typeof import('./diagnostic-api-cpu-capture').createApiCpuCapture>|undefined;
  let sealed = false,
    unknown = false,
    published = false,
    receipt: DiagnosticApplicationClosure | undefined;
  let app: import("@nestjs/common").INestApplication | undefined;
  let resourceOwner:
    ReturnType<typeof createDiagnosticProcessorResources> | undefined;
  let r2: ReturnType<typeof createDiagnosticR2AttachmentStorage> | undefined;
  let uploadObservation: ReturnType<typeof createDiagnosticUploadObservation> | undefined;
  let parser: ReturnType<typeof createOwnedDiagnosticBodyParser> | undefined;
  let uploads:
    | import("../service/attachment-upload-service").AttachmentUploadService
    | undefined;
  let finalizer:
    | import("../service/attachment-finalize-service").AttachmentFinalizeService
    | undefined;
  let reads:
    | import("./controlled-attachment-reads").ControlledAttachmentReads
    | undefined;
  let composition:
    import("./diagnostic-process-boot").DiagnosticComposition | undefined;
  let requiredInstance: InstanceType<typeof AccessTokenGuard> | undefined,
    optionalInstance: InstanceType<typeof OptionalAccessTokenGuard> | undefined,
    controllerInstance: InstanceType<typeof AttachmentController> | undefined;
  let resolveActual!: () => void, rejectActual!: (error: unknown) => void;
  const originalConstruction = new Promise<void>((resolve, reject) => {
    resolveActual = resolve;
    rejectActual = reject;
  });
  void originalConstruction.catch(() => {});
  let stopTask: Promise<DiagnosticApplicationClosure> | undefined;
  const fail = () => new AttachmentInitiationUnavailable();
  const check = () => {
    if (
      sealed ||
      capsule.signal.aborted ||
      performance.now() >= capsule.deadline
    )
      throw fail();
    assertOriginal();
  };
  function invoke(
    method: Function,
    instance: unknown,
    args: unknown[],
    req: IncomingMessage,
    response?: ServerResponse,
  ): any {
    check();
    // IncomingMessage closes when its body ends, before async authentication/response.
    // The original live response retains this request provenance through that work.
    const paired = http.pairs.get(req);
    if (
      !paired || !http.responses.has(paired) || req.aborted ||
      paired.destroyed || paired.writableEnded ||
      (response !== undefined && paired !== response)
    )
      throw fail();
    let yes!: (value: unknown) => void, no!: (error: unknown) => void;
    const task = new Promise((resolve, reject) => {
      yes = resolve;
      no = reject;
    });
    tasks.add(task);
    void task.then(
      () => tasks.delete(task),
      () => tasks.delete(task),
    );
    try {
      const original = method.apply(instance, args);
      void Promise.resolve(original).then(yes, no);
      return original;
    } catch (error) {
      no(error);
      throw error;
    }
  }
  const hooks: any = Object.freeze({
    requiredGuard(instance: unknown, ctx: any) {
      if (instance !== requiredInstance) throw fail();
      return invoke(
        required,
        instance,
        [ctx],
        ctx.switchToHttp().getRequest(),
        ctx.switchToHttp().getResponse(),
      );
    },
    optionalGuard(instance: unknown, ctx: any) {
      if (instance !== optionalInstance) throw fail();
      return invoke(
        optional,
        instance,
        [ctx],
        ctx.switchToHttp().getRequest(),
        ctx.switchToHttp().getResponse(),
      );
    },
    ...Object.fromEntries(
      Object.entries(controllerMethods).map(([key, method]) => [
        key,
        (instance: unknown, ...args: unknown[]) => {
          if (instance !== controllerInstance) throw fail();
          const responseIndex =
            key === "initiate"
              ? 3
              : key === "metadata"
                ? 3
                : [
                      "upload",
                      "finalize",
                      "headContent",
                      "getContent",
                      "headPreview",
                      "getPreview",
                    ].includes(key)
                  ? 1
                  : -1;
          return invoke(
            method,
            instance,
            args,
            args[0] as IncomingMessage,
            responseIndex < 0
              ? undefined
              : (args[responseIndex] as ServerResponse),
          );
        },
      ]),
    ),
  });
  class OriginalAdapter extends ExpressAdapter {
    initHttpServer(_options?: unknown) {
      check();
      this.setHttpServer(http.server);
    }
    async close() {
      const closed = await http.transportClose();
      http.inspectTransport(closed);
    }
  }
  const promotionStarted = performance.now();
  function progress(
    stage: "CONFIGURED" | "RESOURCES_READY" | "APPLICATION_CREATED" |
      "APPLICATION_INITIALIZED" | "HTTP_PUBLISHED",
  ) {
    check();
    // Fixed diagnostic metadata only. Never serialize config, requests or errors.
    console.info(JSON.stringify({
      kind: "DIAGNOSTIC_PROMOTION", runId: capsule.identity.runId, stage,
      elapsedMs: Math.floor(performance.now() - promotionStarted),
    }));
  }
  async function construct() {
    check();
    const { validateEnvironment } =
      require("../../config/env.validation") as typeof import("../../config/env.validation");
    const { buildConfiguration } =
      require("../../config/configuration") as typeof import("../../config/configuration");
    const cfg = buildConfiguration(validateEnvironment(process.env));
    if (
      cfg.app.environment !== "test" ||
      cfg.providers.storage !== "r2" ||
      cfg.attachments.enabled ||
      cfg.attachments.image ||
      cfg.attachments.video ||
      cfg.attachments.text
    )
      throw fail();
    progress("CONFIGURED");
    composition = claimComposition.call(capsule.boot, capsule.ticket);
    resourceOwner = createDiagnosticProcessorResources(
      capsule.boot,
      composition,
      capsule.processorResourcesSha256,
    );
    const resources = await resourceOwner.load();
    progress("RESOURCES_READY");
    check();
    r2 = createDiagnosticR2AttachmentStorage({
      endpoint: cfg.providers.storageApiUrl!,
      bucket: cfg.providers.storageBucket!,
      accessKeyId: cfg.providers.storageAccessKeyId!,
      secretAccessKey: cfg.providers.storageSecretAccessKey!,
    });
    const d = composition.declarations,
      p =
        composition.lowered as import("./request-plan-lowering").LoweredRequestPlan,
      ledger = composition.ledger;
    const formats = new Set<string>();
    for (const policy of p.policies)
      for (const instance of policy.instances) {
        if (instance.finalizationMode !== "PRODUCER") continue;
        const operation = d.operations.find((o) => o.key === policy.policyKey);
        if (operation?.kind !== "FINALIZE") continue;
        const attachment = d.inventory.attachments.find(
          (a) => a.id === operation.attachmentId,
        );
        if (!attachment) throw fail();
        formats.add(attachment.initiation.format);
      }
    const processors = Object.freeze({
      ...(formats.has("IMAGE")
        ? { imageProcessor: resources.imageProcessor }
        : {}),
      ...(formats.has("VIDEO")
        ? { videoProcessor: resources.videoProcessor }
        : {}),
    });
    const authority = claimAuthority.call(
        capsule.boot,
        composition,
        processors,
      ),
      managers = diagnosticServiceManagers(authority);
    // Read-only diagnostics for finite approved uploads; never an execution grant.
    if (d.operations.some(op => op.kind === "UPLOAD")) {
      const originalProvider = r2.observation, originalActive = composition.active;
      uploadObservation = createDiagnosticUploadObservation({
        progress: true,
        identity: { ...capsule.identity, deploymentId: d.deploymentId },
        identify(context) {
          try { return inspectReplayContext.call(managers.replays, context, originalActive); }
          catch { return inspectSourceContext.call(managers.source, context, originalActive); }
        },
        snapshot: originalProvider.snapshot,
        inspectClosure: receipt => originalProvider.inspectReceipt(receipt as import("../storage/diagnostic-r2-storage").DiagnosticR2Closure),
        emit: frame => console.info(JSON.stringify(frame)),
      });
    }
    reads = ledger.controlledAttachmentReads(d, p);
    const readService = new AttachmentReadService(
      capsule.sql,
      r2.storage,
      undefined,
      undefined,
      reads,
    );
    uploads = new AttachmentUploadService(
      capsule.sql,
      r2.storage,
      cfg.attachments,
      {
        controlled: managers.source,
        controlledReplays: managers.replays,
        diagnosticAuthority: authority,
        diagnosticProgress: (context, stage) => uploadObservation?.progress(context, stage),
      },
    );
    finalizer = new AttachmentFinalizeService(
      capsule.sql,
      r2.storage,
      cfg.attachments,
      {
        controlled: managers.text,
        controlledImages: managers.image,
        controlledVideos: managers.video,
        controlledStatuses: managers.statuses,
        diagnosticAuthority: authority,
        diagnosticFreshnessCost: () =>
          (require("./startup-expectation-reader") as typeof import("./startup-expectation-reader")).diagnosticApplicationFreshnessCost(capsule),
        diagnosticBeginCpuCapture: cpuCaptureRequested ? async () => {
          const noop=async()=>{};
          if(cpuCaptureAttempted)return noop;
          // Consume before any Session construction/connect; never retry/reconnect.
          cpuCaptureAttempted=true;
          try {
            check();
            if(capsule.identity.service!=='srv-dahnerh594qs73fp3420'||capsule.identity.branch!=='dev'||
              process.env.NODE_ENV!=='test'||process.env.RENDER_SERVICE_ID!==capsule.identity.service||
              process.env.RENDER_GIT_BRANCH!=='dev'||
              !['ATTACHMENTS_ENABLED','ATTACHMENTS_IMAGE_ENABLED','ATTACHMENTS_VIDEO_ENABLED','ATTACHMENTS_TEXT_ENABLED'].every(key=>process.env[key]==='false'))return noop;
            // API-only late import: shared parent/worker profiling never reaches inspector.
            const {createApiCpuCapture}=require('./diagnostic-api-cpu-capture') as typeof import('./diagnostic-api-cpu-capture');
            cpuCapture=createApiCpuCapture({
              signal:capsule.signal,deadline:capsule.deadline,
              register(task){tasks.add(task);void task.then(()=>tasks.delete(task),()=>{unknown=true;tasks.delete(task);});},
              onDebt(){unknown=true;},
              emit(value){console.info(JSON.stringify(value));},
            });
            if(sealed){cpuCapture.seal();return noop;}
            return await cpuCapture.begin();
          }catch{return noop;}
        } : undefined,
      },
    );
    const initiation = new AttachmentInitiationRepository(
      capsule.sql,
      cfg.attachments,
      undefined,
      ledger,
      authority,
    );
    const accounting = new RequestAccounting(
      ledger,
      composition.active,
      p.coarse,
    );
    parser = createOwnedDiagnosticBodyParser(accounting);
    const selector = ledger.controlledFinalizationSelector(d, p, processors);
    const application = {
      initiate: (refresh: any, input: any, context: any) =>
        readService.initiate(refresh, initiation, input, context),
      metadata: (...args: any[]) =>
        readService.metadata(
          ...(args as Parameters<typeof readService.metadata>),
        ),
      read: (...args: any[]) =>
        readService.read(...(args as Parameters<typeof readService.read>)),
      upload: (...args: any[]) => {
        const execute = () => uploads!.upload(
          ...(args as Parameters<
            import("../service/attachment-upload-service").AttachmentUploadService["upload"]
          >),
        );
        return uploadObservation
          ? uploadObservation.run(args[1], args[0].attachmentId, execute)
          : execute();
      },
      finalize: (...args: any[]) =>
        finalizer!.finalize(
          ...(args as Parameters<
            import("../service/attachment-finalize-service").AttachmentFinalizeService["finalize"]
          >),
        ),
      patchMetadata: () => {
        throw fail();
      },
      delete: (...args: Parameters<typeof readService.delete>) => {
        if(args.length!==3 || !reads!.ownsDelete(args[2]))throw fail();
        return readService.delete(...args);
      },
    };
    class FixedLeaf {}
    Module({
      controllers: [HealthController, AttachmentController],
      providers: [
        { provide: ConfigService, useValue: new ConfigService(cfg) },
        {
          provide: IDENTITY_REPOSITORY,
          // This fixed TEST leaf binds identity to its original guarded SQL owner.
          useValue: new PostgresIdentityRepository(capsule.sql),
        },
        SessionService,
        AccessTokenService,
        AccessTokenGuard,
        OptionalAccessTokenGuard,
        { provide: DIAGNOSTIC_HTTP_HOOKS, useValue: hooks },
        { provide: ATTACHMENT_HTTP_APPLICATION, useValue: application },
        {
          provide: ATTACHMENT_INITIATION_POLICY,
          useValue: new InitiationPolicyBinding(d, p, accounting, ledger),
        },
        {
          provide: ATTACHMENT_UPLOAD_POLICY,
          useValue: new SourceUploadPolicyBinding(
            d,
            p,
            accounting,
            ledger,
            managers.source,
            managers.replays,
          ),
        },
        {
          provide: ATTACHMENT_FINALIZE_POLICY,
          useValue: new FinalizePolicyBinding(
            d,
            p,
            accounting,
            ledger,
            selector,
            managers.statuses,
          ),
        },
        {
          provide: ATTACHMENT_REQUEST_POLICY,
          useValue: new ReadPolicyBinding(d, p, accounting, ledger, reads),
        },
      ],
    })(FixedLeaf);
    check();
    app = await NestFactory.create(FixedLeaf, new OriginalAdapter(), {
      bodyParser: false,
      logger: false,
      abortOnError: false,
    });
    check();
    progress("APPLICATION_CREATED");
    requiredInstance = app.get(AccessTokenGuard);
    optionalInstance = app.get(OptionalAccessTokenGuard);
    controllerInstance = app.get(AttachmentController);
    const { configureApp } =
      require("../../app.setup") as typeof import("../../app.setup");
    const originalAccounting = accounting.middleware;
    configureApp(app, {
      attachmentRequestAccounting: (req, res, next) => {
        check();
        return invoke(
          originalAccounting,
          accounting,
          [
            req,
            res,
            (error?: unknown) => {
              check();
              next(error);
            },
          ],
          req,
        );
      },
      attachmentBodyParser: parser.middleware,
    });
    await app.init();
    progress("APPLICATION_INITIALIZED");
    check();
    if (
      app.getHttpServer() !== http.server ||
      http.server.listenerCount("request") !== 1
    )
      throw fail();
    const handler = app.getHttpAdapter().getInstance();
    http.publish(capsule, handler);
    published = true;
    progress("HTTP_PUBLISHED");
  }
  const actual = construct();
  void actual.then(resolveActual, rejectActual);
  const owner: OriginalDiagnosticApplication = Object.freeze({
    ready: originalConstruction,
    stop() {
      if (!stopTask) {
        sealed = true;
        cpuCapture?.seal();
        const transport = http.transportClose();
        parser?.sealAndAbort();
        r2?.observation.sealAndAbort();
        stopTask = (async () => {
          await Promise.allSettled([originalConstruction]);
          parser?.sealAndAbort();
          r2?.observation.sealAndAbort();
          await Promise.allSettled([...tasks]);
          if(cpuCapture){await cpuCapture.join();const captured=cpuCapture.snapshot();if(captured.debt||captured.pendingNative||captured.continuations)unknown=true;}
          if (app) await app.close();
          const httpReceipt = await transport;
          http.inspectTransport(httpReceipt);
          if (parser) {
            const r = await parser.observeOriginalSettlement();
            parser.inspectReceipt(r);
          }
          if (r2) {
            const r = await r2.observation.observeOriginalSettlement();
            r2.observation.inspectReceipt(r);
            try {
              const { emitDiagnosticProviderClosed } = require('./diagnostic-provider-closure') as typeof import('./diagnostic-provider-closure');
              emitDiagnosticProviderClosed({runId:capsule.identity.runId,sourceSha:capsule.identity.sourceSha,manifestSha256:capsule.identity.manifestSha256},r2.observation.snapshot());
            } catch { /* Provider-only observation cannot alter original stop/receipt outcomes. */ }
            uploadObservation?.confirmClosure(r);
          }
          if (uploads || finalizer) {
            let remaining = 1;
            for (let n = 0; n < 300 && remaining; n++) {
              remaining =
                (uploads
                  ? await uploads.retryControlledRetirements()
                  : { remaining: 0 }
                ).remaining +
                (finalizer
                  ? await finalizer.retryControlledRetirements()
                  : { remaining: 0 }
                ).remaining;
              if (remaining) await new Promise<void>((r) => setTimeout(r, 100));
            }
            if (remaining) throw fail();
          }
          if (reads && reads.pendingTransfers) throw fail();
          if (resourceOwner) {
            const r = await resourceOwner.finishResourcePhase();
            resourceOwner.inspectClosure(r);
          }
          await capsule.pg.joinOriginalUsers();
          await closeRun.call(capsule.boot);
          if (composition) {
            const remaining = await composition.ledger.retireUnfinalizedSources(
              composition.active,
            );
            if (remaining.remaining) throw fail();
          }
          if (unknown || tasks.size) throw fail();
          receipt = Object.freeze({}) as DiagnosticApplicationClosure;
          applicationOwners.delete(owner);
          return receipt;
        })();
        void stopTask.catch(() => {
          unknown = true;
        });
      }
      return stopTask;
    },
    observeOriginalClosure() {
      if (!stopTask) throw fail();
      return stopTask;
    },
    inspectClosure(value: DiagnosticApplicationClosure) {
      if (!receipt || value !== receipt || unknown) throw fail();
      return "OWNED_DIAGNOSTIC_APPLICATION_CLOSED" as const;
    },
    snapshot: () =>
      Object.freeze({
        state: unknown
          ? "DEBT"
          : receipt
            ? "CLOSED"
            : sealed
              ? "STOPPING"
              : published
                ? "ACTIVE"
                : "PROMOTING",
        pendingOriginalTasks: tasks.size,
      }),
  });
  return owner;
}
