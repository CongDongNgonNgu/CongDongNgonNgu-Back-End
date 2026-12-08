import { beginFreshnessJobObservation, type FreshnessCostSnapshot } from "../test-admission/freshness-cost-observer";
import { isExactDiagnosticTest } from "../video-processing/diagnostic-parent-profile";
import {
  diagnosticServiceManagers,
  beginDiagnosticFinalization,
  beginDiagnosticStatus,
  diagnosticInvocationSignal,
  assertDiagnosticFinalizationForward,
  assertDiagnosticFinalizationFormat,
  assertDiagnosticStatusForward,
  closeDiagnosticInvocation,
  type DiagnosticServiceAuthority,
  type DiagnosticServiceInvocation,
} from "../test-admission/diagnostic-process-boot";
import {ControlledFinalizeStatuses,type ControlledFinalizeStatusContext} from '../test-admission/controlled-finalize-status';
import {SessionFailure} from '../../auth/session/session.service';
import {ControlledTextFinalizations,ControlledImageFinalizations,ControlledVideoFinalizations,type ControlledTextFinalizationContext,TextFinalizationAccess,ControlledImageFinalizationContext,ImageFinalizationAccess,ControlledVideoFinalizationContext,VideoFinalizationAccess} from '../test-admission/controlled-text-finalize';
import type {ObservedAttachmentStorage} from '../storage/attachment-storage.port';
import {createPutLocalClosure,originalPutState} from '../storage/put-supervision-proof';
import type {ProcessingQuiescence} from '../storage/processing-quiescence-proof';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {finished} from 'node:stream/promises';
import type {SqlPool} from "../../common/sql.port";
import {transaction} from '../../study-groups/study-group.store';
import {ATTACHMENT_LIMITS as L,type AttachmentFormat,type parseAttachmentCapabilities} from '../attachment-policy';
import {AttachmentQuotaLedger} from '../attachment-quota-ledger';
import {AttachmentFinalizationLedger,AttachmentFinalizationError} from '../finalization/attachment-finalization-ledger';
import {createProcessorProof,inspectProcessorResult,processorProofArtifacts,type ProcessorArtifact} from '../finalization/processor-proof';
import {AttachmentLifecycleLedger,AttachmentLifecycleError} from '../lifecycle/attachment-lifecycle-ledger';
import {lockAuthorizedDraft,readDraftStatus,projectDraft,type AttachmentDraftStatus} from '../initiation/attachment-draft-repository';
import {AttachmentInitiationUnavailable} from '../initiation/attachment-initiation-repository';
import {AttachmentStorageError,type AttachmentStorage,type AttachmentStoredObject,type AttachmentPutSupervision} from '../storage/attachment-storage.port';
import type {AttachmentPutClaim} from '../attachment-object-ledger';
import {AttachmentValidationError} from '../validation/validation-error';
import {ImageProcessingError,type ImageProcessor} from '../processing/image-processor';
import {VideoProcessingError,type NativeVideoProcessor} from '../video-processing/video-processor';
import {AttachmentPutSession} from './attachment-put-session';
export interface AttachmentModerationPolicy {
 /** Trusted internal post-validation policy, never an HTTP callback or antivirus claim. */
 review(input:{attachmentId:string;format:AttachmentFormat;artifacts:readonly ProcessorArtifact[]},signal?:AbortSignal):Promise<'ALLOW'|'REJECT'|'QUARANTINE'>;
}
export const localValidatedMediaPolicy:AttachmentModerationPolicy={review:async()=> 'ALLOW'};
const originalStatusRun=ControlledFinalizeStatuses.prototype.run;
const originalStatusOwns=ControlledFinalizeStatuses.prototype.owns;
const originalProducerRun=ControlledTextFinalizations.prototype.run;
const originalProducerOwns=ControlledTextFinalizations.prototype.owns;
interface Options {/** Internal observation only; never authorization or resource ownership. */diagnosticBeginCpuCapture?:()=>Promise<()=>Promise<void>>;diagnosticFreshnessCost?:()=>FreshnessCostSnapshot|undefined;diagnosticAuthority?:DiagnosticServiceAuthority;controlled?:ControlledTextFinalizations;controlledImages?:ControlledImageFinalizations;controlledVideos?:ControlledVideoFinalizations;controlledStatuses?:ControlledFinalizeStatuses;imageProcessor?:Pick<ImageProcessor,'process'>;videoProcessor?:Pick<NativeVideoProcessor,'process'>;moderation?:AttachmentModerationPolicy;moderationTimeoutMs?:number;/** Trusted internal local-closure attestation; synchronously enqueue only. */onUncertainPut?:(claim:AttachmentPutClaim,handle:AttachmentPutSupervision)=>void;}
interface Request {actorId:string;attachmentId:string;reauthorize:()=>Promise<void>;signal?:AbortSignal;}
const exact=(a:AttachmentStoredObject,b:AttachmentStoredObject)=>a.sizeBytes===b.sizeBytes&&a.sha256===b.sha256&&a.version===b.version&&Object.entries(a.locator).every(([k,v])=>b.locator[k as keyof typeof a.locator]===v);
/** Shared internal orchestration. All I/O/native work runs outside SQL locks;
 * immutable manifests precede PUTs, completed receipts are acknowledged even
 * after revocation, and publication rechecks current session/domain/fence.
 * Unknown provider outcomes or an unsettled moderation callback retain producer
 * ownership. Neither rejected promises, elapsed leases nor cancellation requests
 * prove quiescence. No routes or format activation occur in this class. */
export class AttachmentFinalizeService {
 /** Explicit original-observer retry only; no database scan or replacement producer. */
 async retryControlledRetirements():Promise<{remaining:number}>{
  if(!this.options.controlled&&!this.options.controlledImages&&!this.options.controlledVideos)throw new AttachmentInitiationUnavailable();
  let remaining=0;
  for(const manager of [this.options.controlled,this.options.controlledImages,this.options.controlledVideos]){
   if(manager)remaining+=(await manager.retryRetirements()).remaining;
  }
  return {remaining};
 }
 private readonly unresolvedWrites=new Set<AttachmentPutSession>();
 private readonly ledger=new AttachmentFinalizationLedger();
 private readonly lifecycle=new AttachmentLifecycleLedger();
 private readonly quotas=new AttachmentQuotaLedger();
 private readonly moderation:AttachmentModerationPolicy;
 private readonly controlledReview?:AttachmentModerationPolicy["review"];
 private readonly moderationMs:number;
 constructor(private readonly pool:SqlPool,private readonly storage:AttachmentStorage,private readonly capabilities:ReturnType<typeof parseAttachmentCapabilities>,private readonly options:Options={}){
  if(options.controlledStatuses&&!options.controlled&&!options.controlledImages&&!options.controlledVideos)throw new AttachmentInitiationUnavailable();
  this.moderation=options.moderation??localValidatedMediaPolicy;
  if(options.controlled||options.controlledImages||options.controlledVideos){const descriptor=Object.getOwnPropertyDescriptor(this.moderation,'review');if(!descriptor||!('value'in descriptor)||typeof descriptor.value!=='function')throw new AttachmentInitiationUnavailable();this.controlledReview=descriptor.value.bind(this.moderation);}
 this.moderationMs=options.moderationTimeoutMs??L.storageCallMs;
  if(!Number.isInteger(this.moderationMs)||this.moderationMs<1||this.moderationMs>L.storageCallMs)throw new AttachmentInitiationUnavailable();
 }
 private live(signal?:AbortSignal):void{if(signal?.aborted)throw new ImageProcessingError('PROCESSING_CANCELLED');}
 private async source(expected:AttachmentStoredObject,signal?:AbortSignal,controlled?:TextFinalizationAccess):Promise<Buffer>{
  this.live(signal);const storage=this.storage as ObservedAttachmentStorage;if(controlled&&typeof storage.openReadObserved!=='function')throw new AttachmentInitiationUnavailable();const response=controlled?await storage.openReadObserved(expected,{headTicket:controlled.scope.readTicket('SOURCE_PREFLIGHT_HEAD'),getTicket:controlled.scope.readTicket('SOURCE_GET')},signal):await this.storage.openRead(expected,undefined,signal);
  try{
   if(!exact(expected,response)||response.responseBytes!==expected.sizeBytes)throw new AttachmentStorageError('INTEGRITY');
   const chunks:Buffer[]=[];let size=0;const hash=createHash('sha256');
   for await(const value of response.body){this.live(signal);if(!Buffer.isBuffer(value))throw new AttachmentStorageError('INTEGRITY');size+=value.length;if(size>expected.sizeBytes)throw new AttachmentStorageError('INTEGRITY');hash.update(value);chunks.push(value);}
   this.live(signal);if(size!==expected.sizeBytes||hash.digest('hex')!==expected.sha256)throw new AttachmentStorageError('INTEGRITY');return Buffer.concat(chunks,size);
  }finally{const closed=finished(response.body,{cleanup:true}).catch(()=>undefined);response.body.destroy();await closed;}
 }
 private async review(input:Parameters<AttachmentModerationPolicy['review']>[0],signal:AbortSignal|undefined,settled:()=>void,controlled?:TextFinalizationAccess):Promise<'ALLOW'|'REJECT'|'QUARANTINE'>{
  this.live(signal);const controller=new AbortController();let timer:NodeJS.Timeout|undefined;
  const invoke=controlled?this.controlledReview!:this.moderation.review.bind(this.moderation),detached=controlled?Object.freeze({...input,artifacts:Object.freeze(input.artifacts.map(a=>Object.freeze({...a,bytes:Buffer.from(a.bytes)})))}):input,task=Promise.resolve().then(()=>controlled?controlled.scope.observeModeration(()=>invoke(detached,controller.signal)):invoke(input,controller.signal)).then(value=>{settled();return value;},(error:unknown)=>{settled();if(controlled&&error instanceof SessionFailure)throw error;throw new AttachmentInitiationUnavailable();});
  let cancel=()=>{};
  try{return await Promise.race([task,new Promise<never>((_resolve,reject)=>{const stop=()=>{controller.abort();reject(new AttachmentInitiationUnavailable());};cancel=stop;timer=setTimeout(stop,this.moderationMs);signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();})]);}
  finally{if(timer)clearTimeout(timer);signal?.removeEventListener('abort',cancel);controller.abort();}
 }
 async finalize(request:Request,context?:ControlledTextFinalizationContext|ControlledImageFinalizationContext|ControlledVideoFinalizationContext|ControlledFinalizeStatusContext):Promise<AttachmentDraftStatus>{
    if (this.options.diagnosticAuthority !== undefined) {
      const authority = this.options.diagnosticAuthority,
        configured = diagnosticServiceManagers(authority),
        statuses = this.options.controlledStatuses;
      if (
        (this.options.controlled !== undefined &&
          this.options.controlled !== configured.text) ||
        (this.options.controlledImages !== undefined &&
          this.options.controlledImages !== configured.image) ||
        (this.options.controlledVideos !== undefined &&
          this.options.controlledVideos !== configured.video) ||
        (statuses !== undefined && statuses !== configured.statuses)
      )
        throw new AttachmentInitiationUnavailable();
      const status = !!statuses && originalStatusOwns.call(statuses, context);
      const manager = status
        ? statuses
        : [
            this.options.controlledVideos,
            this.options.controlledImages,
            this.options.controlled,
          ].find((m) => m && originalProducerOwns.call(m, context));
      if (!manager) throw new AttachmentInitiationUnavailable();
      const invocation = status
          ? beginDiagnosticStatus(authority, statuses!, context)
          : beginDiagnosticFinalization(
              authority,
              manager as ControlledTextFinalizations,
              context,
            ),
        native = request.reauthorize,
        signal = AbortSignal.any([
          diagnosticInvocationSignal(invocation),
          ...(request.signal ? [request.signal] : []),
        ]),
        forward = status
          ? assertDiagnosticStatusForward
          : assertDiagnosticFinalizationForward;
      const wrapped = {
        ...request,
        signal,
        reauthorize: async () => {
          forward(invocation);
          await native();
          forward(invocation);
        },
      };
      try {
        if (status)
          return await originalStatusRun.call(
            statuses!,
            context as ControlledFinalizeStatusContext,
            { actorId: request.actorId, attachmentId: request.attachmentId },
            wrapped.reauthorize,
            signal,
          );
        let finishCpuCapture:(()=>Promise<void>)|undefined;
        if(manager === this.options.controlledVideos && isExactDiagnosticTest() && this.options.diagnosticBeginCpuCapture) {
          try { finishCpuCapture=await this.options.diagnosticBeginCpuCapture(); } catch {}
        }
        const finishFreshnessObservation = manager === this.options.controlledVideos && isExactDiagnosticTest()
          ? beginFreshnessJobObservation(this.options.diagnosticFreshnessCost)
          : undefined;
        try {
          return (await originalProducerRun.call(
            manager as ControlledTextFinalizations,
            context as ControlledTextFinalizationContext,
            { actorId: request.actorId, attachmentId: request.attachmentId },
            wrapped.reauthorize,
            (access) =>
              this.execute(
                { ...wrapped, signal: AbortSignal.any([signal, access.signal]) },
                access,
                invocation,
              ),
            signal,
          )) as AttachmentDraftStatus;
        } finally {
          finishFreshnessObservation?.();
          if(finishCpuCapture) { try { await finishCpuCapture(); } catch {} }
        }
      } finally {
        closeDiagnosticInvocation(invocation);
      }
    }
  if(this.options.controlledStatuses?.owns(context)){const format=this.options.controlledStatuses.format(context);if(!this.capabilities.enabled||!this.capabilities[format==='IMAGE'?'image':format==='VIDEO'?'video':'text'])throw new AttachmentInitiationUnavailable();return this.options.controlledStatuses.run(context,{actorId:request.actorId,attachmentId:request.attachmentId},request.reauthorize,request.signal);}
  if(this.options.controlledVideos?.owns(context))return this.options.controlledVideos.run(context as ControlledVideoFinalizationContext,{actorId:request.actorId,attachmentId:request.attachmentId},request.reauthorize,access=>this.execute({...request,signal:request.signal?AbortSignal.any([request.signal,access.signal]):access.signal},access));
  if(this.options.controlledImages?.owns(context))return this.options.controlledImages.run(context as ControlledImageFinalizationContext,{actorId:request.actorId,attachmentId:request.attachmentId},request.reauthorize,access=>this.execute({...request,signal:request.signal?AbortSignal.any([request.signal,access.signal]):access.signal},access));
  if(this.options.controlled?.owns(context))return this.options.controlled.run(context as ControlledTextFinalizationContext,{actorId:request.actorId,attachmentId:request.attachmentId},request.reauthorize,access=>this.execute({...request,signal:request.signal?AbortSignal.any([request.signal,access.signal]):access.signal},access));
  if(this.options.controlled||this.options.controlledImages||this.options.controlledVideos)throw new AttachmentInitiationUnavailable();
  if(arguments.length>=2)throw new AttachmentInitiationUnavailable();return this.execute(request);
 }
 private async execute(request:Request,controlled?:TextFinalizationAccess|ImageFinalizationAccess|VideoFinalizationAccess,invocation?:DiagnosticServiceInvocation):Promise<AttachmentDraftStatus>{
  const media=controlled&&'format' in controlled&&(controlled.format==='IMAGE'||controlled.format==='VIDEO')?controlled as ImageFinalizationAccess|VideoFinalizationAccess:undefined;
  const tx=<T>(work:(c:import("../../common/sql.port").SqlClient)=>Promise<T>)=>controlled?controlled.stage(work):transaction(this.pool,work);
  const {actorId:actor,attachmentId:id,signal}=request;await request.reauthorize();this.live(signal);
  if(invocation)assertDiagnosticFinalizationForward(invocation);else if(!this.capabilities.enabled)throw new AttachmentInitiationUnavailable();
  await tx(c=>this.quotas.consumeRead(c,actor));
  const admit=async(c:import("../../common/sql.port").SqlClient)=>{
   const row=await lockAuthorizedDraft(c,actor,id);if(invocation)assertDiagnosticFinalizationFormat(invocation,row.format);else if(!this.capabilities[row.format==='IMAGE'?'image':row.format==='VIDEO'?'video':'text'])throw new AttachmentInitiationUnavailable();
   if(controlled&&(row.format!==(media?.format??'TEXT')||row.state!=='PENDING'))throw new AttachmentFinalizationError();
   if(row.state==='READY'||row.state==='REJECTED')return {status:projectDraft(row)};
   if(row.state!=='PENDING')throw new AttachmentFinalizationError();
   const declaration=(await c.query<{declared_mime:string;lease_owner:string|null}>('SELECT declared_mime,lease_owner FROM attachments WHERE id=$1',[id])).rows[0];
   if(declaration.lease_owner){if(controlled)throw new AttachmentFinalizationError();return {status:projectDraft(row)};}
   const fence=controlled?await this.ledger.claimProcessing(c,actor,id,{processingOwner:controlled.ids.processingOwner}):await this.ledger.claimProcessing(c,actor,id);return {fence,format:row.format,declaration:{filename:row.display_filename,mime:declaration.declared_mime}};
  };
  const admitted=controlled?await controlled.claim(admit):await transaction(this.pool,admit);
  if(admitted.status)return admitted.status;
  const fence=admitted.fence!;let moderationSettled=true;
  const writes=new AttachmentPutSession(this.storage);const writesClaims:AttachmentPutClaim[]=[];
  let allowRecoveryHandoff=false,controlledFailed=false;
  let rejection:'INVALID_CONTENT'|'MODERATION_REJECTED'|'MODERATION_PENDING'|'PROCESSING_FAILED'='PROCESSING_FAILED';
  try{
   const bytes=await this.source(fence.source,signal,controlled),declaration=admitted.declaration!;let completed:Parameters<typeof createProcessorProof>[2];
   if(admitted.format==='TEXT')completed={format:'TEXT'};
   else if(admitted.format==='IMAGE'){if(media?.format==='IMAGE')completed={format:'IMAGE',result:await media.scope.runImage(bytes,declaration)};else{if(!this.options.imageProcessor)throw new ImageProcessingError('PROCESSING_UNAVAILABLE');completed={format:'IMAGE',result:await this.options.imageProcessor.process(bytes,declaration,signal)};}}
   else{if(media?.format==='VIDEO')completed={format:'VIDEO',result:await media.scope.runVideo(bytes,declaration)};else{if(!this.options.videoProcessor)throw new VideoProcessingError('PROCESSING_UNAVAILABLE');completed={format:'VIDEO',result:await this.options.videoProcessor.process(bytes,declaration,signal)};}}
   const inspected=inspectProcessorResult(bytes,declaration,completed);
   this.live(signal);moderationSettled=false;const decision=await this.review({attachmentId:id,format:admitted.format!,artifacts:inspected.artifacts},signal,()=>{moderationSettled=true;},controlled);
   if(decision!=='ALLOW'&&controlled){rejection=decision==='REJECT'?'MODERATION_REJECTED':'MODERATION_PENDING';throw new AttachmentInitiationUnavailable();}
   if(decision!=='ALLOW'){
    rejection=decision==='REJECT'?'MODERATION_REJECTED':'MODERATION_PENDING';
    await transaction(this.pool,c=>this.lifecycle.rejectProcessing(c,id,fence.leaseOwner,rejection));
    await transaction(this.pool,c=>this.lifecycle.settleProcessing(c,id,fence.leaseOwner,{producerQuiesced:true}));
    await request.reauthorize();return transaction(this.pool,c=>readDraftStatus(c,actor,id));
   }
   const proof=createProcessorProof(bytes,declaration,completed,'ALLOW');
   await request.reauthorize();this.live(signal);
   const prepare=async(c:import("../../common/sql.port").SqlClient)=>this.ledger.prepareArtifacts(c,actor,fence,proof,async claim=>{
    const variant=claim.manifest.locator.kind;
    if(media&&variant!=='normalized'&&variant!=='thumbnail')throw new AttachmentInitiationUnavailable();
    const supervision=media?media.artifacts[variant as 'normalized'|'thumbnail'].supervisionIdentity:controlled?.supervisionIdentity;
    const bound=await writes.bind(c,claim,supervision);
    controlled?.registerClaim(bound,writes.originalHandle(bound));
    writesClaims.push(bound);return bound;
   },...(media?[{
    format:media.format,attemptId:media.ids.attemptId,
    artifacts:{
     normalized:{objectId:media.artifacts.normalized.objectId,claimId:media.artifacts.normalized.claimId},
     thumbnail:{objectId:media.artifacts.thumbnail.objectId,claimId:media.artifacts.thumbnail.claimId},
    },
   }] as const:controlled?[{objectId:controlled.ids.objectId,attemptId:controlled.ids.attemptId,claimId:controlled.ids.claimId}] as const:[]));
   const plan=controlled?await controlled.stage(prepare,()=>writes.markCommitAttempt()):await transaction(this.pool,prepare);
   writes.committed();
   const artifacts=processorProofArtifacts(proof);
   for(const claim of plan.claims){
    if(controlled){if(media){const variant=claim.manifest.locator.kind;if(variant!=='normalized'&&variant!=='thumbnail')throw new AttachmentInitiationUnavailable();await media.admitPut(variant);}else await controlled.admitPut();}
    this.live(signal);const artifact=artifacts.find(a=>a.variant===claim.manifest.locator.kind);if(!artifact)throw new AttachmentStorageError('INTEGRITY');
    const body=Readable.from([artifact.bytes]);
    let receipt:AttachmentStoredObject;
    try{receipt=await writes.put(claim,{...claim.manifest,body,signal});}finally{const closed=finished(body,{cleanup:true}).catch(()=>undefined);body.destroy();await closed;}
    await tx(c=>this.lifecycle.recordPutResult(c,claim,receipt,controlled?{ensure:async()=>{throw new AttachmentInitiationUnavailable();}}:undefined));
    if(controlled){const handle=writes.originalHandle(claim),closure=await createPutLocalClosure(claim,handle,async()=>{});if(media&&claim.manifest.locator.kind==='thumbnail')media.scope.bindThumbnail(claim,handle,closure);else controlled.scope.bindNormalized(claim,handle,closure);}
    writes.acknowledged(claim);
   }
   await request.reauthorize();this.live(signal);
   const heads:AttachmentStoredObject[]=[];for(const locator of [fence.source.locator,...plan.claims.map(c=>c.manifest.locator)]){const head=controlled?await (this.storage as ObservedAttachmentStorage).headObserved(locator,controlled.scope.readTicket(locator.kind==='source'?'SOURCE_PUBLICATION_HEAD':locator.kind==='thumbnail'?'THUMBNAIL_PUBLICATION_HEAD':'NORMALIZED_PUBLICATION_HEAD'),signal):await this.storage.head(locator);if(!head)throw new AttachmentStorageError('NOT_FOUND');heads.push(head);}
   await request.reauthorize();this.live(signal);if(controlled){const quiet=media?await media.scope.sealSuccess(async()=>{}):await controlled.scope.seal(async()=>{});await controlled.publish(quiet,(c,ensureSource)=>this.ledger.publishReady(c,actor,plan,heads,{ensureSource}));}else await transaction(this.pool,c=>this.ledger.publishReady(c,actor,plan,heads));
   if(controlled){await request.reauthorize();this.live(signal);}
   return tx(c=>readDraftStatus(c,actor,id));
  }catch(error){
   const invalid=error instanceof AttachmentValidationError||(error instanceof ImageProcessingError||error instanceof VideoProcessingError)&&error.code==='PROCESSING_INVALID';
   if(invalid)rejection='INVALID_CONTENT';
   if(controlled){controlledFailed=true;await controlled.failure(rejection,async()=>{},()=>{for(const claim of writesClaims)writes.cleanupAcknowledged(claim);writes.releaseResolved();this.unresolvedWrites.delete(writes);});throw error;}
   let terminalized=false;
   try{await transaction(this.pool,c=>this.lifecycle.rejectProcessing(c,id,fence.leaseOwner,rejection));terminalized=true;}
   catch(bookkeeping){if(!(bookkeeping instanceof AttachmentLifecycleError))throw new AttachmentInitiationUnavailable();terminalized=await transaction(this.pool,c=>this.lifecycle.terminalProducer(c,id,fence.leaseOwner,'processing'));}
   const nativeQuiesced=!(error instanceof VideoProcessingError&&'producerQuiesced' in error&&error.producerQuiesced===false);
   // An unknown PUT has its original supervised handle and recovery path. An
   // unresolved read/HEAD has no such PUT authority: retain the processing fence.
   const readsQuiesced=!(error instanceof AttachmentStorageError&&!error.producerQuiesced&&!writes.hasUnresolved);
   if(nativeQuiesced&&readsQuiesced&&moderationSettled&&terminalized){
    // All native calls and the sequential derivative loop were awaited. No later
    // local continuation can dispatch an unused original handle after this catch.
    for(const proof of await writes.retireUnused(async()=>{})){
     await transaction(this.pool,c=>this.lifecycle.abandonUnsent(c,proof.claim,proof.certificate,proof.closure));writes.abandoned(proof.claim);
    }
    allowRecoveryHandoff=true;
   }
   if(!writes.hasUnresolved&&moderationSettled&&nativeQuiesced&&readsQuiesced){
    try{await transaction(this.pool,c=>this.lifecycle.settleProcessing(c,id,fence.leaseOwner,{producerQuiesced:true}));}
    catch(bookkeeping){if(!(bookkeeping instanceof AttachmentLifecycleError))throw new AttachmentInitiationUnavailable();}
   }
   if(invalid){await request.reauthorize();return transaction(this.pool,c=>readDraftStatus(c,actor,id));}
   throw error;
  }finally{if(!controlled||!controlledFailed)writes.releaseResolved();if(writes.hasUnresolved){this.unresolvedWrites.add(writes);if(allowRecoveryHandoff&&this.options.onUncertainPut)try{writes.handoffUnresolved(this.options.onUncertainPut);this.unresolvedWrites.delete(writes);}catch{/* Keep captured handles and durable fence if queue admission fails. */}}}
 }
}
