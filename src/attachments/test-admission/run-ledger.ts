import {diagnosticService} from './diagnostic-runtime-identity';
import {ControlledAttachmentReads} from "./controlled-attachment-reads";
import {ControlledFinalizationSelector,finalizationProcessors,type FinalizationProcessors} from "./controlled-finalization-selector";
import {ControlledCompletedUploadReplays} from './controlled-completed-upload-replay';
import {ControlledFinalizeStatuses} from './controlled-finalize-status';
import type {PinnedDeclarations} from './pinned-declarations';
import type {LoweredRequestPlan} from './request-plan-lowering';
import {ControlledTextFinalizations,ControlledImageFinalizations,ControlledVideoFinalizations} from './controlled-text-finalize';
import type {ControlledVideoProcessor} from '../video-processing/controlled-video-processor';
import type {ImageProcessor} from '../processing/image-processor';
import {parseCleanupPreparation,validateCleanupPreparation} from './internal-cleanup-preparation';
import {ControlledSourceUploads} from './controlled-source-upload';
import type {ControlledInitiationContext,ControlledInitiationAccess,ControlledInitiationProjection,InitiationAttemptPlan,InitiationMode} from '../initiation/controlled-initiation.port';
import {parseControlTuple,type ControlTuple} from './activation-control';
import type {SqlPool, SqlClient} from "../../common/sql.port";
import {RUN_LIMITS,SLOT_ROLES} from './run-ledger-schema';
export {RUN_LIMITS} from './run-ledger-schema';
const originalHasCapturedSources=ControlledSourceUploads.prototype.hasCapturedSources;
const originalRetireUnfinalized=ControlledSourceUploads.prototype.retireUnfinalized;
type Role=typeof SLOT_ROLES[number];
type Counter=keyof typeof RUN_LIMITS;
export interface RunSlot {key:string;operationKey:string;role:Role;id:string;attachmentId?:string;}
export interface InternalSourceCleanup {key:string;sourceOperationKey:string;attachmentId:string;objectId:string;attemptId:string;claimId:string;supervisionId:string;sha256:string;byteCount:number;jobSlotKey:string;}
export interface SourceCleanupPreparation {kind:'SOURCE';key:string;creatorOperationKey:string;retirementOperationKey?:string;attachmentId:string;objectId:string;attemptId:string;claimId:string;supervisionId:string;sha256:string;byteCount:number;jobSlotKey:string;}
export interface NormalizedCleanupPreparation {kind:'NORMALIZED';format:'TEXT'|'IMAGE'|'VIDEO';key:string;creatorOperationKey:string;attachmentId:string;objectId:string;attemptId:string;claimId:string;supervisionId:string;jobSlotKey:string;}
export interface ThumbnailCleanupPreparation extends Omit<NormalizedCleanupPreparation,'kind'|'format'>{kind:'THUMBNAIL';format:'IMAGE'|'VIDEO';}
export type CanonicalCleanupPreparation=SourceCleanupPreparation|NormalizedCleanupPreparation|ThumbnailCleanupPreparation;
export type InternalCleanupPreparation=InternalSourceCleanup|CanonicalCleanupPreparation;
export interface PreparedRun {service?:'cdnn-phase30-test';runId:string;activationId:string;manifestSha256:string;sourceSha:string;
 notBefore:string;expiresAt:string;limits:Record<Counter,number>;slots:RunSlot[];requests?:RequestPreparation;bindings?:BindingPreparation;activationControlRequired?:boolean;internalCleanup?:InternalCleanupPreparation[];}
export interface RequestCandidate {key:string;method:'GET'|'HEAD'|'POST'|'PUT'|'PATCH'|'DELETE';path:string;authClass:'AUTH'|'ANON';ingressBytes:number;egressBytes:number;}
export interface RequestAttempt {key:string;candidateKey:string;}
export interface RequestPreparation {candidates:RequestCandidate[];attempts:RequestAttempt[];}
/** Process-local reservation only; not operation/identity/provider authority. */
export interface RequestReservation {readonly runId:string;readonly candidateKey:string;readonly attemptKey:string;}
export interface BindingOperation {key:string;attachmentId:string;ingressBytes:number;egressBytes:number;processingAttempts:number;slotKeys:string[];policyKey?:string;policyAttemptKey?:string;finalizationMode?:'PRODUCER'|'STATUS_ONLY';finalizationFormat?:'IMAGE'|'VIDEO';sourceUploadMode?:'CREATE_SOURCE'|'COMPLETED_REPLAY';}
export interface BindingEdge {attemptKey:string;operationKey:string;}
export interface BindingPreparation {operations:BindingOperation[];edges:BindingEdge[];}
/** Inert committed allocation binding; not HTTP matching or domain authority. */
export interface BoundOperation {readonly runId:string;readonly attemptKey:string;readonly operationKey:string;readonly attachmentId:string;readonly slots:ReadonlyArray<Readonly<RunSlot>>;}
export interface MatchedBoundOperation extends BoundOperation {readonly policyKey:string;readonly policyAttemptKey:string;readonly candidateKey:string;readonly candidate:Readonly<RequestCandidate>;}
export interface ControlledActiveRun extends ActiveRun,ControlTuple {readonly mode:'CONTROLLED';}
export interface ActiveRun {readonly runId:string;readonly activationId:string;readonly bootId:string;}
export interface Reservation {operationKey:string;slots:ReadonlyArray<{key:string;role:Role}>;charges:Partial<Record<Counter,number>>;}
const fail=():never=>{throw Error('TEST_ADMISSION_LEDGER');};
const uuid=(s:string)=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
const key=(s:string)=>typeof s==='string'&&/^[a-z0-9][a-z0-9._-]{0,79}$/.test(s);
const keys=Object.keys(RUN_LIMITS) as Counter[];

function closed(value:unknown,names:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return fail();
 const fields=Reflect.ownKeys(value);if(fields.length!==names.length||fields.some(k=>typeof k!=='string'||!names.includes(k)))return fail();
 const out=Object.create(null) as Record<string,unknown>;for(const name of names){const d=Object.getOwnPropertyDescriptor(value,name);if(!d||!d.enumerable||!('value'in d))return fail();out[name]=d.value;}return out;
}
function bounded(value:unknown,max=140,min=1):unknown[]{
 if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return fail();const n=Object.getOwnPropertyDescriptor(value,'length')?.value as unknown;
 if(typeof n!=='number'||!Number.isSafeInteger(n)||n<min||n>max||Reflect.ownKeys(value).length!==n+1)return fail();
 const out:unknown[]=[];for(let i=0;i<n;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d||!d.enumerable||!('value'in d))return fail();out.push(d.value);}return out;
}
function requestPreparation(value:unknown,limits:Record<Counter,number>):RequestPreparation{
 try{
  const root=closed(value,['candidates','attempts']),seen=new Set<string>(),observable=new Set<string>();
  const candidates=bounded(root.candidates).map(raw=>{const c=closed(raw,['key','method','path','authClass','ingressBytes','egressBytes']);
   if(typeof c.key!=='string'||!key(c.key)||seen.has(c.key)||!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(c.method as string)||typeof c.path!=='string'||c.path.length>160||!/^\/api\/v1\/attachments(?:\/[a-f0-9-]{36}(?:\/(?:content|preview|finalize|metadata))?)?$/.test(c.path)||(c.authClass!=='AUTH'&&c.authClass!=='ANON')||typeof c.ingressBytes!=='number'||!Number.isSafeInteger(c.ingressBytes)||c.ingressBytes<0||c.ingressBytes>limits.ingressBytes||typeof c.egressBytes!=='number'||!Number.isSafeInteger(c.egressBytes)||c.egressBytes<0||c.egressBytes>limits[c.authClass==='AUTH'?'authenticatedEgressBytes':'anonymousEgressBytes']||(c.authClass==='ANON'&&(c.ingressBytes!==0||!['GET','HEAD'].includes(c.method as string)||!/(?:content|preview)$/.test(c.path))))return fail();
   const signature=JSON.stringify([c.method,c.path,c.authClass]);if(observable.has(signature))return fail();observable.add(signature);seen.add(c.key);return {...c} as unknown as RequestCandidate;
  });
  const attemptKeys=new Set<string>(),used=new Set<string>(),total=Object.fromEntries(keys.map(k=>[k,0])) as Record<Counter,number>;
  const attempts=bounded(root.attempts).map(raw=>{const a=closed(raw,['key','candidateKey']);if(typeof a.key!=='string'||!key(a.key)||attemptKeys.has(a.key)||typeof a.candidateKey!=='string')return fail();const c=candidates.find(c=>c.key===a.candidateKey);if(!c)return fail();attemptKeys.add(a.key);used.add(c.key);total[c.authClass==='AUTH'?'authenticatedRequests':'anonymousRequests']++;total.ingressBytes+=c.ingressBytes;total[c.authClass==='AUTH'?'authenticatedEgressBytes':'anonymousEgressBytes']+=c.egressBytes;return {key:a.key,candidateKey:c.key};});
  if(used.size!==candidates.length||keys.some(k=>!Number.isSafeInteger(total[k])||total[k]>limits[k]))return fail();
  return {candidates:candidates.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0),attempts:attempts.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)};
 }catch{return fail();}
}


function bindingPreparation(value:unknown,requests:RequestPreparation|undefined,slots:RunSlot[],limits:Record<Counter,number>,controlled:boolean):BindingPreparation{
 try{
  if(!requests)return fail();const root=closed(value,['operations','edges']),usedSlots=new Set<string>(),operationKeys=new Set<string>(),policyAttempts=new Set<string>(),policyFacts=new Map<string,string>();
  const operations=bounded(root.operations).map(raw=>{const own=Reflect.ownKeys(raw as object),hasPolicy=own.some(k=>k==='policyKey'||k==='policyAttemptKey'),hasFormat=own.includes('finalizationFormat'),hasMode=own.includes('finalizationMode'),hasUpload=own.includes('sourceUploadMode'),o=closed(raw,['key','attachmentId','ingressBytes','egressBytes','processingAttempts','slotKeys',...(hasPolicy?['policyKey','policyAttemptKey']:[]),...(hasMode?['finalizationMode']:[]),...(hasFormat?['finalizationFormat']:[]),...(hasUpload?['sourceUploadMode']:[])]);if(typeof o.key!=='string'||!key(o.key)||operationKeys.has(o.key)||typeof o.attachmentId!=='string'||!uuid(o.attachmentId)||!Number.isSafeInteger(o.ingressBytes)||Number(o.ingressBytes)<0||Number(o.ingressBytes)>limits.ingressBytes||!Number.isSafeInteger(o.egressBytes)||Number(o.egressBytes)<0||Number(o.egressBytes)>Math.max(limits.authenticatedEgressBytes,limits.anonymousEgressBytes)||!Number.isSafeInteger(o.processingAttempts)||![0,1].includes(Number(o.processingAttempts)))return fail();operationKeys.add(o.key);
   if(hasFormat&&(!hasMode||!['IMAGE','VIDEO'].includes(o.finalizationFormat as string)||hasUpload))return fail();
   if(hasMode&&(!controlled||!hasPolicy||!['PRODUCER','STATUS_ONLY'].includes(o.finalizationMode as string)||o.ingressBytes!==0||o.egressBytes!==0||o.processingAttempts!==(o.finalizationMode==='PRODUCER'?1:0)))return fail();
   if(hasUpload&&(!controlled||!hasPolicy||hasMode||!['CREATE_SOURCE','COMPLETED_REPLAY'].includes(o.sourceUploadMode as string)||Number(o.ingressBytes)<=0||Number(o.ingressBytes)>4194304||o.egressBytes!==0||o.processingAttempts!==0))return fail();
   if(hasPolicy){if(typeof o.policyKey!=='string'||!key(o.policyKey)||typeof o.policyAttemptKey!=='string'||!key(o.policyAttemptKey))return fail();const pair=o.policyKey+':'+o.policyAttemptKey,signature=JSON.stringify([o.attachmentId,o.ingressBytes,o.egressBytes,hasMode?(hasFormat?'EXPLICIT_'+o.finalizationFormat:'EXPLICIT_FINALIZE'):hasUpload?'EXPLICIT_UPLOAD':o.processingAttempts]);if(policyAttempts.has(pair)||(policyFacts.has(o.policyKey)&&policyFacts.get(o.policyKey)!==signature))return fail();policyAttempts.add(pair);policyFacts.set(o.policyKey,signature);}
   const slotKeys=bounded(o.slotKeys,256,0).map(v=>{if(typeof v!=='string'||!key(v)||usedSlots.has(v))return fail();const slot=slots.find(s=>s.key===v);if(!slot||slot.operationKey!==o.key||slot.attachmentId!==o.attachmentId)return fail();usedSlots.add(v);return v;}).sort();
   if(hasMode){const roles=['PROCESSING_OWNER','DERIVATIVE_ATTEMPT','NORMALIZED_OBJECT','PUT_CLAIM','PUT_SUPERVISION',...(hasFormat?['THUMBNAIL_OBJECT']:[])],mapped=slots.filter(s=>slotKeys.includes(s.key));if(o.finalizationMode==='STATUS_ONLY'?slotKeys.length!==0:slotKeys.length!==(hasFormat?8:5)||roles.some(r=>mapped.filter(s=>s.role===r).length!==(hasFormat&&['PUT_CLAIM','PUT_SUPERVISION'].includes(r)?2:1)))return fail();}
   if(hasUpload){const mapped=slots.filter(s=>slotKeys.includes(s.key)),roles=['UPLOAD_OWNER','SOURCE_OBJECT','SOURCE_ATTEMPT','PUT_CLAIM','PUT_SUPERVISION'];if(o.sourceUploadMode==='COMPLETED_REPLAY'?mapped.length!==1||mapped[0].role!=='REPLAY_OWNER':mapped.length!==5||roles.some(r=>mapped.filter(s=>s.role===r).length!==1))return fail();}
   return {key:o.key,attachmentId:o.attachmentId,ingressBytes:Number(o.ingressBytes),egressBytes:Number(o.egressBytes),processingAttempts:Number(o.processingAttempts),slotKeys,...(hasFormat?{finalizationFormat:o.finalizationFormat as 'IMAGE'|'VIDEO'}:{}),...(hasUpload?{sourceUploadMode:o.sourceUploadMode as 'CREATE_SOURCE'|'COMPLETED_REPLAY'}:{}),...(hasMode?{finalizationMode:o.finalizationMode as 'PRODUCER'|'STATUS_ONLY'}:{}),...(hasPolicy?{policyKey:o.policyKey as string,policyAttemptKey:o.policyAttemptKey as string}:{})};
  });
  for(const policy of new Set(operations.filter(o=>o.finalizationMode!==undefined).map(o=>o.policyKey))){const family=operations.filter(o=>o.policyKey===policy),producers=family.filter(o=>o.finalizationMode==='PRODUCER');if(producers.length!==1||family.length<(['IMAGE','VIDEO'].includes(producers[0]?.finalizationFormat??'')?1:2)||family.some(o=>o.finalizationMode===undefined)||family.filter(o=>o.finalizationMode==='STATUS_ONLY').length!==family.length-1||family.some(o=>o.key<producers[0].key))return fail();}
  for(const policy of new Set(operations.filter(o=>o.sourceUploadMode!==undefined).map(o=>o.policyKey))){const family=operations.filter(o=>o.policyKey===policy),creators=family.filter(o=>o.sourceUploadMode==='CREATE_SOURCE');if(creators.length!==1||family.length<2||family.some(o=>o.sourceUploadMode===undefined)||family.filter(o=>o.sourceUploadMode==='COMPLETED_REPLAY').length!==family.length-1||family.some(o=>o.key<creators[0].key))return fail();}
  if(operations.filter(o=>o.finalizationFormat==='VIDEO'&&o.finalizationMode==='PRODUCER').length>1)return fail();
  if(usedSlots.size!==slots.length)return fail();const seen=new Set<string>(),usedOps=new Set<string>(),maxByAttempt=new Map<string,number>();
  const edges=bounded(root.edges,140).map(raw=>{const e=closed(raw,['attemptKey','operationKey']);if(typeof e.attemptKey!=='string'||!key(e.attemptKey)||typeof e.operationKey!=='string'||!key(e.operationKey))return fail();const signature=e.attemptKey+':'+e.operationKey;if(seen.has(signature))return fail();seen.add(signature);const a=requests.attempts.find(a=>a.key===e.attemptKey),o=operations.find(o=>o.key===e.operationKey),c=requests.candidates.find(c=>c.key===a?.candidateKey);if(!a||!o||!c||(o.finalizationMode!==undefined&&(c.method!=='POST'||c.path!=='/api/v1/attachments/'+o.attachmentId+'/finalize'||c.authClass!=='AUTH'||c.ingressBytes!==0||c.egressBytes!==0))||(o.sourceUploadMode!==undefined&&(c.method!=='PUT'||c.path!=='/api/v1/attachments/'+o.attachmentId+'/content'||c.authClass!=='AUTH'||c.egressBytes!==0))||o.ingressBytes>c.ingressBytes||o.egressBytes>c.egressBytes||(c.authClass==='ANON'&&o.processingAttempts!==0))return fail();usedOps.add(o.key);maxByAttempt.set(a.key,Math.max(maxByAttempt.get(a.key)??0,o.processingAttempts));return {attemptKey:a.key,operationKey:o.key};});
  if(usedOps.size!==operations.length||[...maxByAttempt.values()].reduce((a,b)=>a+b,0)>limits.processingAttempts)return fail();
  return {operations:operations.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0),edges:edges.sort((a,b)=>a.attemptKey<b.attemptKey?-1:a.attemptKey>b.attemptKey?1:a.operationKey<b.operationKey?-1:a.operationKey>b.operationKey?1:0)};
 }catch{return fail();}
}

/** Inert repository: trusted pool injection only; never connects on import or
 * installs DDL. Own short transactions MUST finish before product/domain work.
 * Charges/burns are conservative, never refunded. No settlement or purge API. */
export class RunLedger {
 private readonly active=new WeakSet<ActiveRun>();
 private readonly controlled=new WeakSet<ControlledActiveRun>();
 private readonly bindings=new WeakMap<BoundOperation,{active:ActiveRun;attemptKey:string}>();
 private readonly matchedBindings=new WeakMap<MatchedBoundOperation,{active:ControlledActiveRun}>();
 private readonly attachmentClaims=new WeakSet<MatchedBoundOperation>();
 private readonly initiationIssued=new WeakSet<MatchedBoundOperation>();
 private readonly initiationContexts=new WeakMap<ControlledInitiationContext,{handle:MatchedBoundOperation;actorId:string;sessionId:string;fingerprint:string;signal:AbortSignal;mode:InitiationMode}>();
 private readonly requests=new WeakMap<RequestReservation,{active:ActiveRun;attemptKey:string;candidate:Readonly<RequestCandidate>;bodyDeadline:number}>();
 private replayExecutor?:{declarations:PinnedDeclarations;lowered:LoweredRequestPlan;executor:ControlledCompletedUploadReplays};
 controlledCompletedUploadReplays(declarations:PinnedDeclarations,lowered:LoweredRequestPlan):ControlledCompletedUploadReplays{
  if(this.replayExecutor){if(this.replayExecutor.declarations!==declarations||this.replayExecutor.lowered!==lowered)return fail();return this.replayExecutor.executor;}
  const executor=new ControlledCompletedUploadReplays(this.pool,declarations,lowered,this.controlledSourceUploads(),handle=>{const h=this.requireMatchedBoundOperation(handle);return {handle:h,active:this.matchedBindings.get(h)!.active};});
  this.replayExecutor={declarations,lowered,executor};return executor;
 }
 private statusExecutor?:{declarations:PinnedDeclarations;lowered:LoweredRequestPlan;executor:ControlledFinalizeStatuses};
 controlledFinalizeStatuses(declarations:PinnedDeclarations,lowered:LoweredRequestPlan):ControlledFinalizeStatuses{
  if(this.statusExecutor){if(this.statusExecutor.declarations!==declarations||this.statusExecutor.lowered!==lowered)return fail();return this.statusExecutor.executor;}
  const executor=new ControlledFinalizeStatuses(this.pool,declarations,lowered,handle=>{const h=this.requireMatchedBoundOperation(handle);return {handle:h,active:this.matchedBindings.get(h)!.active};});
  this.statusExecutor={declarations,lowered,executor};return executor;
 }
 private readExecutor?:{declarations:PinnedDeclarations;lowered:LoweredRequestPlan;executor:ControlledAttachmentReads};
 controlledAttachmentReads(declarations:PinnedDeclarations,lowered:LoweredRequestPlan):ControlledAttachmentReads{
  const prior=this.readExecutor;if(prior){if(prior.declarations!==declarations||prior.lowered!==lowered)return fail();return prior.executor;}
  const executor=new ControlledAttachmentReads(this.pool,declarations,lowered,h=>{const handle=this.requireMatchedBoundOperation(h);return {handle,active:this.matchedBindings.get(handle)!.active};});
  this.readExecutor={declarations,lowered,executor};return executor;
 }
 private finalizationSelector?:{declarations:PinnedDeclarations;lowered:LoweredRequestPlan;processors:FinalizationProcessors;imageProcessor?:ImageProcessor;videoProcessor?:ControlledVideoProcessor;selector:ControlledFinalizationSelector};
 controlledFinalizationSelector(declarations:PinnedDeclarations,lowered:LoweredRequestPlan,processors:FinalizationProcessors):ControlledFinalizationSelector{
  const values=finalizationProcessors(processors),old=this.finalizationSelector;
  if(old){if(old.declarations!==declarations||old.lowered!==lowered||old.processors!==processors||old.imageProcessor!==values.imageProcessor||old.videoProcessor!==values.videoProcessor)return fail();return old.selector;}
  const selector=new ControlledFinalizationSelector(declarations,lowered,h=>this.requireMatchedBoundOperation(h),{
   TEXT:this.controlledTextFinalizations(),
   ...(values.imageProcessor?{IMAGE:this.controlledImageFinalizations(declarations,lowered,values.imageProcessor)}:{}),
   ...(values.videoProcessor?{VIDEO:this.controlledVideoFinalizations(declarations,lowered,values.videoProcessor)}:{})
  });
  this.finalizationSelector={declarations,lowered,processors,...values,selector};return selector;
 }
 private imageFinalizationExecutor?:{declarations:PinnedDeclarations;lowered:LoweredRequestPlan;processor:ImageProcessor;executor:ControlledImageFinalizations};
 private videoFinalizationExecutor?:{declarations:PinnedDeclarations;lowered:LoweredRequestPlan;processor:ControlledVideoProcessor;executor:ControlledVideoFinalizations};
 controlledVideoFinalizations(declarations:PinnedDeclarations,lowered:LoweredRequestPlan,processor:ControlledVideoProcessor):ControlledVideoFinalizations{
  if(this.videoFinalizationExecutor){const c=this.videoFinalizationExecutor;if(c.declarations!==declarations||c.lowered!==lowered||c.processor!==processor)return fail();return c.executor;}
  const executor=new ControlledVideoFinalizations(this.pool,declarations,lowered,processor,this.controlledSourceUploads(),handle=>{const h=this.requireMatchedBoundOperation(handle);return {handle:h,active:this.matchedBindings.get(h)!.active};});
  this.videoFinalizationExecutor={declarations,lowered,processor,executor};return executor;
 }
 controlledImageFinalizations(declarations:PinnedDeclarations,lowered:LoweredRequestPlan,processor:ImageProcessor):ControlledImageFinalizations{
  if(this.imageFinalizationExecutor){const c=this.imageFinalizationExecutor;if(c.declarations!==declarations||c.lowered!==lowered||c.processor!==processor)return fail();return c.executor;}
  const executor=new ControlledImageFinalizations(this.pool,declarations,lowered,processor,this.controlledSourceUploads(),handle=>{const h=this.requireMatchedBoundOperation(handle);return {handle:h,active:this.matchedBindings.get(h)!.active};});
  this.imageFinalizationExecutor={declarations,lowered,processor,executor};return executor;
 }
 private finalizationExecutor?:ControlledTextFinalizations;
 controlledTextFinalizations():ControlledTextFinalizations{return this.finalizationExecutor??=new ControlledTextFinalizations(this.pool,this.controlledSourceUploads(),handle=>{const h=this.requireMatchedBoundOperation(handle);return {handle:h,active:this.matchedBindings.get(h)!.active};});}
 private sourceExecutor?:ControlledSourceUploads;
 controlledSourceUploads():ControlledSourceUploads{return this.sourceExecutor??=new ControlledSourceUploads(this.pool,handle=>{const h=this.requireMatchedBoundOperation(handle);return {handle:h,active:this.matchedBindings.get(h)!.active};});}
  private readonly controlledCloses = new WeakMap<
    ControlledActiveRun,
    { state: "PENDING" | "ACK" | "UNKNOWN"; original: Promise<void> }
  >();
  /** Cleanup-only original authority. No reopening/refunds, context issuance or global closure grant. */
  closeControlled(active: ControlledActiveRun): Promise<void> {
    if (!this.active.has(active) || !this.controlled.has(active))
      return Promise.reject(Error("TEST_ADMISSION_LEDGER"));
    const cached = this.controlledCloses.get(active);
    if (cached) return cached.original;
    let yes!: () => void, no!: (error: unknown) => void;
    const original = new Promise<void>((resolve, reject) => {
      yes = resolve;
      no = reject;
    });
    void original.catch(() => {});
    const entry: {
      state: "PENDING" | "ACK" | "UNKNOWN";
      original: Promise<void>;
    } = { state: "PENDING", original };
    this.controlledCloses.set(active, entry);
    const v = [
      active.runId,
      active.activationId,
      active.sourceSha,
      active.manifestSha256,
      active.service,
      active.branch,
      active.deploymentId,
      active.bootId,
      active.notBefore,
      active.expiresAt,
    ];
    const runExact =
      "run_id=$1 AND activation_id=$2 AND source_sha=$3 AND manifest_sha256=$4 AND service_id=$5 AND $6::text='dev' AND $7::text ~ '^((dep-[a-z0-9-]{1,80})|(vps-[a-f0-9]{32}))$' AND boot_id=$8 AND not_before=$9::timestamptz AND expires_at=$10::timestamptz";
    const controlExact =
      "run_id=$1 AND activation_id=$2 AND source_sha=$3 AND manifest_sha256=$4 AND service_id=$5 AND branch=$6 AND deployment_id=$7 AND boot_id=$8 AND not_before=$9::timestamptz AND expires_at=$10::timestamptz";
    const work = this.transaction(async (c) => {
      const row = await c.query(
        "SELECT state FROM phase30_test_execution.runs WHERE " +
          runExact +
          " AND activation_control_required AND preparation_sealed AND state IN ('ACTIVE','CLOSED') FOR UPDATE",
        v,
      );
      if (
        row.rowCount !== 1 ||
        !["ACTIVE", "CLOSED"].includes(row.rows[0]?.state)
      )
        return fail();
      const control = await c.query(
        "SELECT run_id FROM phase30_test_execution.activation_controls WHERE " +
          controlExact +
          " AND state='CONSUMED' AND consumed_at IS NOT NULL FOR UPDATE",
        v,
      );
      if (control.rowCount !== 1) return fail();
      if (row.rows[0].state === "ACTIVE") {
        const closed = await c.query(
          "UPDATE phase30_test_execution.runs SET state='CLOSED' WHERE " +
            runExact +
            " AND activation_control_required AND preparation_sealed AND state='ACTIVE' RETURNING run_id",
          v,
        );
        if (closed.rowCount !== 1) return fail();
      }
    });
    void work.then(
      () => {
        entry.state = "ACK";
        yes();
      },
      (error) => {
        entry.state = "UNKNOWN";
        no(error);
      },
    );
    return original;
  }
  /** Unfinalized-custody count only. Aggregate shutdown separately joins all original producers. */
  retireUnfinalizedSources(
    active: ControlledActiveRun,
  ): Promise<{ remaining: number }> {
    if (!this.active.has(active) || !this.controlled.has(active))
      return Promise.reject(Error("TEST_ADMISSION_LEDGER"));
    const source = this.sourceExecutor;
    if (!source || !originalHasCapturedSources.call(source, active))
      return Promise.resolve({ remaining: 0 });
    return originalRetireUnfinalized.call(source, active);
  }
 constructor(private readonly pool:SqlPool){}
 private async transaction<T>(work:(client:SqlClient)=>Promise<T>):Promise<T>{
  let client:SqlClient|undefined;
  try{client=await this.pool.connect();await client.query('BEGIN');
   await client.query("SET LOCAL statement_timeout='3000ms'");await client.query("SET LOCAL lock_timeout='2000ms'");
   const value=await work(client);await client.query('COMMIT');return value;
  }catch{if(client)try{await client.query('ROLLBACK');}catch{/* No retry: commit outcome may be unknown. */}return fail();}
  finally{client?.release();}
 }
 async prepare(plan:PreparedRun):Promise<void>{
  if(!uuid(plan.runId)||!uuid(plan.activationId)||!/^[a-f0-9]{64}$/.test(plan.manifestSha256)||!/^[a-f0-9]{40}$/.test(plan.sourceSha)
   ||!Number.isFinite(Date.parse(plan.notBefore))||!Number.isFinite(Date.parse(plan.expiresAt))
   ||Date.parse(plan.expiresAt)<=Date.parse(plan.notBefore)||Date.parse(plan.expiresAt)-Date.parse(plan.notBefore)>600000
   ||!plan.limits||Object.keys(plan.limits).length!==keys.length||keys.some(k=>!Number.isSafeInteger(plan.limits[k])||plan.limits[k]<1||plan.limits[k]>RUN_LIMITS[k])
   ||!Array.isArray(plan.slots)||plan.slots.length<1||plan.slots.length>256)return fail();
  const controlField=Object.getOwnPropertyDescriptor(plan,'activationControlRequired');
  if(controlField&&(!controlField.enumerable||!('value'in controlField)||typeof controlField.value!=='boolean'))return fail();
  const activationControlRequired=controlField?.value??false;
  const serviceField=Object.getOwnPropertyDescriptor(plan,'service');
  if(serviceField&&(!serviceField.enumerable||!('value'in serviceField)||serviceField.value!=='cdnn-phase30-test'||!activationControlRequired))return fail();
  const service=serviceField?.value??'srv-dahnerh594qs73fp3420';if(!diagnosticService(service))return fail();
  const slots=plan.slots.map(s=>({...s})),limits={...plan.limits};
  const facts={runId:plan.runId,activationId:plan.activationId,manifestSha256:plan.manifestSha256,sourceSha:plan.sourceSha,notBefore:plan.notBefore,expiresAt:plan.expiresAt};
  if(new Set(slots.map(s=>s.key)).size!==slots.length||new Set(slots.map(s=>s.id)).size!==slots.length
   ||slots.some(s=>!key(s.key)||!key(s.operationKey)||!SLOT_ROLES.includes(s.role)||!uuid(s.id)||(s.attachmentId!==undefined&&!uuid(s.attachmentId))))return fail();
  const requestField=Object.getOwnPropertyDescriptor(plan,'requests');
  if(requestField&&(!requestField.enumerable||!('value'in requestField)))return fail();
  const requests=requestField?.value===undefined?undefined:requestPreparation(requestField.value,limits);
  const bindingField=Object.getOwnPropertyDescriptor(plan,'bindings');
  if(bindingField&&(!bindingField.enumerable||!('value'in bindingField)))return fail();
  const internalField=Object.getOwnPropertyDescriptor(plan,'internalCleanup');if(internalField&&(!internalField.enumerable||!('value'in internalField)))return fail();
  const internalCleanup=internalField===undefined?[]:parseCleanupPreparation(internalField.value,slots),internalKeys=new Set(internalCleanup.map(e=>e.jobSlotKey)),httpSlots=slots.filter(s=>!internalKeys.has(s.key));
  const bindings=bindingField?.value===undefined?undefined:bindingPreparation(bindingField.value,requests,httpSlots,limits,activationControlRequired);
  validateCleanupPreparation(internalCleanup,bindings,httpSlots,activationControlRequired);
  await this.transaction(async c=>{
   await c.query(`INSERT INTO phase30_test_execution.runs(run_id,activation_id,manifest_sha256,source_sha,service_id,not_before,expires_at,limits,slot_count,candidate_count,request_count,operation_count,edge_count,operation_slot_count,activation_control_required,internal_cleanup_count,internal_slot_count)
    VALUES($1,$2,$3,$4,$17,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,[facts.runId,facts.activationId,facts.manifestSha256,facts.sourceSha,facts.notBefore,facts.expiresAt,JSON.stringify(limits),slots.length,requests?.candidates.length??0,requests?.attempts.length??0,bindings?.operations.length??0,bindings?.edges.length??0,bindings?httpSlots.length:0,activationControlRequired,internalCleanup.length,internalCleanup.length,service]);
   for(const s of slots.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0))await c.query(`INSERT INTO phase30_test_execution.slots(run_id,slot_key,operation_key,role,id,attachment_id) VALUES($1,$2,$3,$4,$5,$6)`,[facts.runId,s.key,s.operationKey,s.role,s.id,s.attachmentId??null]);
   for(const cnd of requests?.candidates??[])await c.query('INSERT INTO phase30_test_execution.request_candidates(run_id,candidate_key,method,path,auth_class,ingress_bytes,egress_bytes) VALUES($1,$2,$3,$4,$5,$6,$7)',[facts.runId,cnd.key,cnd.method,cnd.path,cnd.authClass,cnd.ingressBytes,cnd.egressBytes]);
   for(const a of requests?.attempts??[])await c.query('INSERT INTO phase30_test_execution.request_attempts(run_id,attempt_key,candidate_key) VALUES($1,$2,$3)',[facts.runId,a.key,a.candidateKey]);

   for(const o of bindings?.operations??[]){await c.query('INSERT INTO phase30_test_execution.bound_operations(run_id,operation_key,attachment_id,ingress_bytes,egress_bytes,processing_attempts,slot_count,policy_key,policy_attempt_key,finalization_mode,source_upload_mode,finalization_format) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[facts.runId,o.key,o.attachmentId,o.ingressBytes,o.egressBytes,o.processingAttempts,o.slotKeys.length,o.policyKey??null,o.policyAttemptKey??null,o.finalizationMode??null,o.sourceUploadMode??null,o.finalizationFormat??null]);for(const slotKey of o.slotKeys)await c.query('INSERT INTO phase30_test_execution.operation_slots(run_id,operation_key,slot_key) VALUES($1,$2,$3)',[facts.runId,o.key,slotKey]);}
   for(const e of bindings?.edges??[])await c.query('INSERT INTO phase30_test_execution.operation_edges(run_id,attempt_key,operation_key) VALUES($1,$2,$3)',[facts.runId,e.attemptKey,e.operationKey]);
   for(const e of internalCleanup)await c.query('INSERT INTO phase30_test_execution.internal_cleanup_entries(run_id,entry_key,kind,format,creator_operation_key,retirement_operation_key,attachment_id,object_id,attempt_id,claim_id,supervision_id,sha256,byte_count,job_slot_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',[facts.runId,e.key,e.kind,e.kind!=='SOURCE'?e.format:null,e.creatorOperationKey,e.kind==='SOURCE'?e.retirementOperationKey??null:null,e.attachmentId,e.objectId,e.attemptId,e.claimId,e.supervisionId,e.kind==='SOURCE'?e.sha256:null,e.kind==='SOURCE'?e.byteCount:null,e.jobSlotKey]);
   await c.query('UPDATE phase30_test_execution.runs SET preparation_sealed=true WHERE run_id=$1',[facts.runId]);

  });
 }
 /** Atomic ledger correlation only, not process attestation or HTTP admission.
  * Future bootstrap must establish actual cold identity/boot and enforce controlled mode. */
 async activateControlled(input:unknown):Promise<ControlledActiveRun>{
  try{
   const t=parseControlTuple(input),v=[t.runId,t.activationId,t.sourceSha,t.manifestSha256,t.service,t.branch,t.deploymentId,t.bootId,t.notBefore,t.expiresAt];
   const exact="run_id=$1 AND activation_id=$2 AND source_sha=$3 AND manifest_sha256=$4 AND service_id=$5 AND branch=$6 AND deployment_id=$7 AND boot_id=$8 AND not_before=$9::timestamptz AND expires_at=$10::timestamptz";
   await this.transaction(async c=>{
    const run=await c.query("SELECT run_id FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND source_sha=$3 AND manifest_sha256=$4 AND service_id=$5 AND $6::text='dev' AND $7::text ~ '^((dep-[a-z0-9-]{1,80})|(vps-[a-f0-9]{32}))$' AND $8::uuid IS NOT NULL AND not_before=$9::timestamptz AND expires_at=$10::timestamptz AND activation_control_required AND preparation_sealed AND state='PREPARED' FOR UPDATE",v);if(run.rowCount!==1)return fail();
    const control=await c.query("SELECT run_id FROM phase30_test_execution.activation_controls WHERE "+exact+" AND state='RECEIPT_STORED' FOR UPDATE",v);if(control.rowCount!==1)return fail();
    // SQL guards check current database time after the two row locks.
    const consumed=await c.query("UPDATE phase30_test_execution.activation_controls SET state='CONSUMED' WHERE "+exact+" AND state='RECEIPT_STORED'",v);if(consumed.rowCount!==1)return fail();
    const activated=await c.query("UPDATE phase30_test_execution.runs SET state='ACTIVE',boot_id=$3 WHERE run_id=$1 AND activation_id=$2 AND activation_control_required AND preparation_sealed AND state='PREPARED' RETURNING run_id",[t.runId,t.activationId,t.bootId]);if(activated.rowCount!==1)return fail();
   });
   const handle=Object.freeze({...t,mode:'CONTROLLED' as const});this.active.add(handle);this.controlled.add(handle);return handle;
  }catch{return fail();}
 }
 /** Local ownership check only. Current expiry/ACL checks remain mandatory at use. */
 requireControlled(active:ActiveRun):ControlledActiveRun{
  if(!this.active.has(active)||!this.controlled.has(active as ControlledActiveRun))return fail();return active as ControlledActiveRun;
 }
 async activate(runId:string,activationId:string,bootId:string):Promise<ActiveRun>{
  if(![runId,activationId,bootId].every(uuid))return fail();
  await this.transaction(async c=>{const result=await c.query(`UPDATE phase30_test_execution.runs SET state='ACTIVE',boot_id=$3
   WHERE run_id=$1 AND activation_id=$2 AND state='PREPARED' AND NOT activation_control_required AND not_before<=clock_timestamp() AND expires_at>clock_timestamp() RETURNING run_id`,[runId,activationId,bootId]);if(result.rowCount!==1)fail();});
  const value=Object.freeze({runId,activationId,bootId});this.active.add(value);return value;
 }

 /** Original committed receipt lifetime only; monotonic, nonrenewable, and not fresh run/ACL/provider authority. */
 requireRequestBodyRemaining(request:RequestReservation):number{const facts=this.requests.get(request);if(!facts)return fail();return Math.max(0,facts.bodyDeadline-performance.now());}
 /** Local committed provenance only, not fresh expiry, ACL or provider authority.
  * Binding consumes the original request and immediately invalidates this view. */
 requireRequestCandidate(request:RequestReservation):Readonly<RequestCandidate>{
  const facts=this.requests.get(request);if(!facts)return fail();return facts.candidate;
 }
 /** Pre-parser accounting only. Stored immutable ceilings are charged by the
  * database transition, never supplied by the caller. No refunds or role burns.
  * Local committed accounting/provenance only; no full runtime/bootstrap authority. */
 async reserveRequest(active:ActiveRun,candidateKey:string):Promise<RequestReservation>{
  if(!this.active.has(active)||!key(candidateKey))return fail();
  const started=performance.now();
  const attempt=await this.transaction(async c=>{
   const run=(await c.query("SELECT run_id FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND state='ACTIVE' AND preparation_sealed AND request_count>0 AND not_before<=clock_timestamp() AND expires_at>clock_timestamp() FOR UPDATE",[active.runId,active.activationId,active.bootId])).rows[0];if(!run)return fail();
   const row=(await c.query("SELECT attempt_key,candidate_key FROM phase30_test_execution.request_attempts WHERE run_id=$1 AND candidate_key=$2 AND state='AVAILABLE' ORDER BY attempt_key COLLATE \"C\" LIMIT 1 FOR UPDATE",[active.runId,candidateKey])).rows[0];if(!row||typeof row.attempt_key!=='string'||!key(row.attempt_key)||row.candidate_key!==candidateKey)return fail();
   const changed=await c.query("UPDATE phase30_test_execution.request_attempts SET state='RESERVED',boot_id=$3 WHERE run_id=$1 AND attempt_key=$2 AND state='AVAILABLE' RETURNING attempt_key",[active.runId,row.attempt_key,active.bootId]);if(changed.rowCount!==1)return fail();
   const raw=(await c.query("SELECT c.candidate_key,c.method,c.path,c.auth_class,c.ingress_bytes,c.egress_bytes FROM phase30_test_execution.request_candidates c JOIN phase30_test_execution.request_attempts a USING(run_id,candidate_key) WHERE a.run_id=$1 AND a.attempt_key=$2 AND a.state='RESERVED' AND a.boot_id=$3",[active.runId,row.attempt_key,active.bootId])).rows[0];
    if(!raw||raw.candidate_key!==candidateKey)return fail();
    const bytes=(value:unknown):number=>{if((typeof value!=='string'||!/^\d+$/.test(value))&&(typeof value!=='number'||!Number.isSafeInteger(value)))return fail();const n=Number(value);if(!Number.isSafeInteger(n)||n<0)return fail();return n;};
    const parsed=requestPreparation({candidates:[{key:raw.candidate_key,method:raw.method,path:raw.path,authClass:raw.auth_class,ingressBytes:bytes(raw.ingress_bytes),egressBytes:bytes(raw.egress_bytes)}],attempts:[{key:'candidate-fact',candidateKey:raw.candidate_key}]},{...RUN_LIMITS});
    const candidate=Object.freeze({...parsed.candidates[0]});
    const timing=(await c.query("SELECT expires_at,clock_timestamp() AS observed_at FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND state='ACTIVE' AND preparation_sealed",[active.runId,active.activationId,active.bootId])).rows[0];
    if(!timing||!(timing.expires_at instanceof Date)||!(timing.observed_at instanceof Date))return fail();
    // pg Date decoding truncates microseconds; subtract one millisecond rather than round expiry up.
    const remaining=Math.floor(timing.expires_at.getTime()-timing.observed_at.getTime())-1;
    if(!Number.isSafeInteger(remaining)||remaining<=0||remaining>600000)return fail();
    return {attemptKey:String(row.attempt_key),candidateKey:String(row.candidate_key),candidate,bodyDeadline:started+remaining};
  });
  if(performance.now()>=attempt.bodyDeadline)return fail();
  const handle=Object.freeze({runId:active.runId,attemptKey:attempt.attemptKey,candidateKey:attempt.candidateKey});this.requests.set(handle,{active,attemptKey:attempt.attemptKey,candidate:attempt.candidate,bodyDeadline:attempt.bodyDeadline});return handle;
 }


 /** Consume the original local request handle before any asynchronous work.
  * Stored edges/ceilings/slots alone are not a matcher, ACL or capability grant. */
 async bindOperation(request:RequestReservation,operationKey:string):Promise<BoundOperation>{
  const facts=this.requests.get(request);this.requests.delete(request);
  if(!facts||!key(operationKey))return fail();const {active,attemptKey}=facts;
  const result=await this.transaction(async c=>{
   const run=(await c.query("SELECT run_id FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND state='ACTIVE' AND preparation_sealed AND not_before<=clock_timestamp() AND expires_at>clock_timestamp() FOR UPDATE",[active.runId,active.activationId,active.bootId])).rows[0];if(!run)return fail();
   const attempt=(await c.query("SELECT attempt_key FROM phase30_test_execution.request_attempts WHERE run_id=$1 AND attempt_key=$2 AND state='RESERVED' AND boot_id=$3 FOR UPDATE",[active.runId,attemptKey,active.bootId])).rows[0];if(!attempt)return fail();
   const operation=(await c.query("SELECT o.operation_key,o.attachment_id,o.slot_count FROM phase30_test_execution.bound_operations o JOIN phase30_test_execution.operation_edges e USING(run_id,operation_key) JOIN phase30_test_execution.request_attempts a ON a.run_id=e.run_id AND a.attempt_key=e.attempt_key JOIN phase30_test_execution.request_candidates c ON c.run_id=a.run_id AND c.candidate_key=a.candidate_key WHERE o.run_id=$1 AND e.attempt_key=$2 AND o.operation_key=$3 AND o.state='AVAILABLE' AND o.ingress_bytes<=c.ingress_bytes AND o.egress_bytes<=c.egress_bytes FOR UPDATE OF o",[active.runId,attemptKey,operationKey])).rows[0];if(!operation||operation.operation_key!==operationKey||typeof operation.attachment_id!=='string'||!uuid(operation.attachment_id)||!Number.isSafeInteger(operation.slot_count)||operation.slot_count<0||operation.slot_count>256)return fail();
   const slots=(await c.query("SELECT s.slot_key,s.operation_key,s.role,s.id,s.attachment_id FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=$1 AND m.operation_key=$2 ORDER BY s.slot_key COLLATE \"C\" FOR UPDATE OF s",[active.runId,operationKey])).rows;
   if(slots.length!==operation.slot_count)return fail();
   let changed=await c.query("UPDATE phase30_test_execution.request_attempts SET state='BOUND',bound_operation_key=$3 WHERE run_id=$1 AND attempt_key=$2 AND state='RESERVED' RETURNING attempt_key",[active.runId,attemptKey,operationKey]);if(changed.rowCount!==1)return fail();
   changed=await c.query("UPDATE phase30_test_execution.bound_operations SET state='BOUND',bound_attempt_key=$3 WHERE run_id=$1 AND operation_key=$2 AND state='AVAILABLE' RETURNING operation_key",[active.runId,operationKey,attemptKey]);if(changed.rowCount!==1)return fail();
   const result:RunSlot[]=[];
   for(const s of slots){if(typeof s.slot_key!=='string'||!key(s.slot_key)||s.operation_key!==operationKey||s.attachment_id!==operation.attachment_id||!SLOT_ROLES.includes(s.role)||!uuid(s.id))return fail();changed=await c.query("UPDATE phase30_test_execution.slots SET state='BURNED' WHERE run_id=$1 AND slot_key=$2 AND state='AVAILABLE' RETURNING id",[active.runId,s.slot_key]);if(changed.rowCount!==1)return fail();result.push(Object.freeze({key:s.slot_key,operationKey,role:s.role,id:s.id,attachmentId:s.attachment_id}));}
   return {attachmentId:operation.attachment_id,slots:Object.freeze(result)};
  });
  const handle=Object.freeze({runId:active.runId,attemptKey,operationKey,...result});this.bindings.set(handle,{active,attemptKey});return handle;
 }

 /** Trusted native binder correlation only. This does not prove native identity or policy kind. */
 issueMatchedInitiationContext(
   handle: BoundOperation,
   input: { actorId: string; sessionId: string; fingerprint: string },
   signal: AbortSignal,
   plan?: InitiationAttemptPlan,
 ): ControlledInitiationContext {
   const h = this.requireMatchedBoundOperation(handle);
   if (this.initiationIssued.has(h)) return fail();
   this.initiationIssued.add(h);
   if (!(signal instanceof AbortSignal) || signal.aborted) return fail();
   const f = closed(input, ["actorId", "sessionId", "fingerprint"]),
     slot = h.slots[0],
     c = h.candidate;
   let mode: InitiationMode = "CREATE_ALLOWED";
   if (plan !== undefined) {
     const p = closed(plan, [
       "policyKey",
       "policyAttemptKey",
       "creatorAttemptKey",
       "mode",
     ]);
     if (
       typeof p.policyKey !== "string" ||
       !key(p.policyKey) ||
       p.policyKey !== h.policyKey ||
       typeof p.policyAttemptKey !== "string" ||
       p.policyAttemptKey !== h.policyAttemptKey ||
       typeof p.creatorAttemptKey !== "string" ||
       !key(p.creatorAttemptKey) ||
       (p.mode !== "CREATE_ALLOWED" && p.mode !== "REPLAY_ONLY") ||
       p.mode !==
         (p.policyAttemptKey === p.creatorAttemptKey
           ? "CREATE_ALLOWED"
           : "REPLAY_ONLY")
     )
       return fail();
     mode = p.mode;
   }
   if (
     typeof f.actorId !== "string" ||
     !uuid(f.actorId) ||
     typeof f.sessionId !== "string" ||
     !uuid(f.sessionId) ||
     typeof f.fingerprint !== "string" ||
     !/^[a-f0-9]{64}$/.test(f.fingerprint) ||
     c.method !== "POST" ||
     c.path !== "/api/v1/attachments" ||
     c.authClass !== "AUTH" ||
     c.ingressBytes < 102400 ||
     c.egressBytes !== 0 ||
     (mode === "REPLAY_ONLY"
       ? h.slots.length !== 0
       : h.slots.length !== 1 ||
         !slot ||
         slot.role !== "ATTACHMENT" ||
         slot.id !== h.attachmentId ||
         slot.attachmentId !== h.attachmentId ||
         slot.operationKey !== h.operationKey) ||
     this.attachmentClaims.has(h)
   )
     return fail();
   const context = Object.freeze({}) as ControlledInitiationContext;
   this.initiationContexts.set(
     context,
     Object.freeze({
       handle: h,
       actorId: f.actorId,
       sessionId: f.sessionId,
       fingerprint: f.fingerprint,
       mode,
       signal,
     }),
   );
   return context;
 }
  /** Original unused context identity only. Existing continuation remains sole consumer. */
  inspectDiagnosticInitiationContext(
    context: unknown,
    active: ControlledActiveRun,
  ) {
    const f = this.initiationContexts.get(
      context as ControlledInitiationContext,
    );
    if (
      !f ||
      this.matchedBindings.get(f.handle)?.active !== active ||
      f.signal.aborted
    )
      return fail();
    return Object.freeze({
      attachmentId: f.handle.attachmentId,
      policyKey: f.handle.policyKey,
      policyAttemptKey: f.handle.policyAttemptKey,
      mode: f.mode,
      actorId: f.actorId,
      sessionId: f.sessionId,
      initiationFingerprint: f.fingerprint,
    });
  }
 /** Trusted repository callbacks only, never request callbacks or external I/O.
  * Each independent transaction locks the original ledger rows before product writes. */
 continueInitiation<T, R>(
   context: ControlledInitiationContext,
   input: { actorId: string; fingerprint: string },
   rate: (client: SqlClient, mode: InitiationMode) => Promise<void>,
   domain: (
     client: SqlClient,
     access: ControlledInitiationAccess,
   ) => Promise<T>,
   projection: ControlledInitiationProjection<R>,
   restrictiveSignal?: AbortSignal,
 ): Promise<R>;
 continueInitiation<T>(
   context: ControlledInitiationContext,
   input: { actorId: string; fingerprint: string },
   rate: (client: SqlClient, mode: InitiationMode) => Promise<void>,
   domain: (
     client: SqlClient,
     access: ControlledInitiationAccess,
   ) => Promise<T>,
 ): Promise<T>;
 async continueInitiation<T, R>(
   context: ControlledInitiationContext,
   input: { actorId: string; fingerprint: string },
   rate: (client: SqlClient, mode: InitiationMode) => Promise<void>,
   domain: (
     client: SqlClient,
     access: ControlledInitiationAccess,
   ) => Promise<T>,
   projectionInput?: ControlledInitiationProjection<R>,
   restrictiveSignal?: AbortSignal,
 ): Promise<T | R> {
   const originalFacts = this.initiationContexts.get(context);
   this.initiationContexts.delete(context);
   const facts=originalFacts && (restrictiveSignal?{...originalFacts,signal:AbortSignal.any([originalFacts.signal,restrictiveSignal])}:originalFacts);
   if (!facts || facts.signal.aborted) return fail();
   const f = closed(input, ["actorId", "fingerprint"]);
   if (
     f.actorId !== facts.actorId ||
     f.fingerprint !== facts.fingerprint ||
     typeof rate !== "function" ||
     typeof domain !== "function"
   )
     return fail();
   let projection: ControlledInitiationProjection<R> | undefined;
   if (arguments.length >= 5) {
     const p = closed(projectionInput, ["refresh", "rate", "select"]);
     if (
       typeof p.refresh !== "function" ||
       typeof p.rate !== "function" ||
       typeof p.select !== "function"
     )
       return fail();
     projection = Object.freeze({
       refresh: p.refresh,
       rate: p.rate,
       select: p.select,
     }) as ControlledInitiationProjection<R>;
   }
   const h = this.requireMatchedBoundOperation(facts.handle),
     active = this.matchedBindings.get(h)!.active;
   const locked = async (client: SqlClient) => {
     if (
       !(
         await client.query(
           "SELECT run_id FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND state='ACTIVE' AND activation_control_required AND preparation_sealed FOR UPDATE",
           [h.runId, active.activationId, active.bootId],
         )
       ).rows[0]
     )
       return fail();
     if (
       !(
         await client.query(
           "SELECT attempt_key FROM phase30_test_execution.request_attempts WHERE run_id=$1 AND attempt_key=$2 AND candidate_key=$3 AND state='BOUND' AND bound_operation_key=$4 AND boot_id=$5 FOR UPDATE",
           [
             h.runId,
             h.attemptKey,
             h.candidateKey,
             h.operationKey,
             active.bootId,
           ],
         )
       ).rows[0]
     )
       return fail();
     if (
       !(
         await client.query(
           "SELECT operation_key FROM phase30_test_execution.bound_operations WHERE run_id=$1 AND operation_key=$2 AND state='BOUND' AND bound_attempt_key=$3 AND policy_key=$4 AND policy_attempt_key=$5 AND attachment_id=$6 FOR UPDATE",
           [
             h.runId,
             h.operationKey,
             h.attemptKey,
             h.policyKey,
             h.policyAttemptKey,
             h.attachmentId,
           ],
         )
       ).rows[0]
     )
       return fail();
     const check = async () => {
       if (facts.signal.aborted) return fail();
       const row = (
         await client.query(
           "SELECT not_before,expires_at,clock_timestamp() AS observed_at FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND state='ACTIVE' AND activation_control_required AND preparation_sealed",
           [h.runId, active.activationId, active.bootId],
         )
       ).rows[0];
       if (
         facts.signal.aborted ||
         !row ||
         ![row.not_before, row.expires_at, row.observed_at].every(
           (d) => d instanceof Date && Number.isFinite(d.getTime()),
         ) ||
         row.observed_at < row.not_before ||
         row.observed_at >= row.expires_at
       )
         return fail();
     };
     await check();
     return check;
   };
   await this.transaction(async (client) => {
     const check = await locked(client);
     await rate(client, facts.mode);
     await check();
   });
   if (facts.signal.aborted) return fail();
   const continued = await this.transaction(async (client) => {
     const check = await locked(client);

     let open = true;
     let result: T;
     const access: ControlledInitiationAccess = Object.freeze({
       attachmentId: h.attachmentId,
       mode: facts.mode,
       takeAttachment: () => {
         if (!open || facts.signal.aborted || facts.mode === "REPLAY_ONLY")
           return fail();
         return this.takeMatchedAttachment(h);
       },
       fresh: async () => {
         if (!open) return fail();
         await check();
         if (!open) return fail();
       },
     });
     try {
       result = await domain(client, access);
     } finally {
       open = false;
     }
     await check();
     return result;
   });
   if (facts.signal.aborted) return fail();
   if (!projection) return continued;
   try {
     await projection.refresh();
   } catch {
     return fail();
   }
   if (facts.signal.aborted) return fail();
   await this.transaction(async (client) => {
     const check = await locked(client);
     await projection!.rate(client, h.attachmentId);
     await check();
   });
   if (facts.signal.aborted) return fail();
   const result = await this.transaction(async (client) => {
     const check = await locked(client);
     const value = await projection!.select(client, h.attachmentId);
     await check();
     return value;
   });
   if (facts.signal.aborted) return fail();
   return result;
 }
 /** One local identity claim from the original already-burned matched slots.
  * No fresh SQL expiry, ACL, policy-kind, producer or provider authority. No refund. */
 takeMatchedAttachment(handle:BoundOperation):string{
  const matched=this.requireMatchedBoundOperation(handle);if(this.attachmentClaims.has(matched))return fail();this.attachmentClaims.add(matched);
  const slot=matched.slots[0];if(matched.slots.length!==1||!slot||slot.role!=='ATTACHMENT'||slot.operationKey!==matched.operationKey||slot.attachmentId!==matched.attachmentId||slot.id!==matched.attachmentId||!uuid(slot.id))return fail();
  return slot.id;
 }
 /** Local provenance membership only; not fresh expiry, ACL or provider authority. */
 requireMatchedBoundOperation(handle:BoundOperation):MatchedBoundOperation{
  const facts=this.matchedBindings.get(handle as MatchedBoundOperation);if(!facts)return fail();this.requireControlled(facts.active);return handle as MatchedBoundOperation;
 }
 /** Bind one matched policy's finite instance set under the original coarse
  * request reservation. Caller must already establish normal auth/exact matching.
  * Every supplied instance must be compatible, not merely the selected winner. */
 async bindMatchedPolicy(request:RequestReservation,matched:{policyKey:string;instanceKeys:readonly string[]}):Promise<MatchedBoundOperation>{
  const facts=this.requests.get(request);this.requests.delete(request);
  try{
   if(!facts)return fail();const active=this.requireControlled(facts.active),attemptKey=facts.attemptKey;
   const m=closed(matched,['policyKey','instanceKeys']);if(typeof m.policyKey!=='string'||!key(m.policyKey))return fail();const policyKey=m.policyKey;
   const instanceKeys=bounded(m.instanceKeys).map(v=>{if(typeof v!=='string'||!key(v))return fail();return v;}).sort();if(new Set(instanceKeys).size!==instanceKeys.length)return fail();
   const result=await this.transaction(async c=>{
    if(!(await c.query("SELECT run_id FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3 AND state='ACTIVE' AND preparation_sealed AND not_before<=clock_timestamp() AND expires_at>clock_timestamp() FOR UPDATE",[active.runId,active.activationId,active.bootId])).rows[0])return fail();
    if(!(await c.query("SELECT attempt_key FROM phase30_test_execution.request_attempts WHERE run_id=$1 AND attempt_key=$2 AND state='RESERVED' AND boot_id=$3 FOR UPDATE",[active.runId,attemptKey,active.bootId])).rows[0])return fail();
    const raw=(await c.query("SELECT c.candidate_key,c.method,c.path,c.auth_class,c.ingress_bytes,c.egress_bytes FROM phase30_test_execution.request_candidates c JOIN phase30_test_execution.request_attempts a USING(run_id,candidate_key) WHERE a.run_id=$1 AND a.attempt_key=$2",[active.runId,attemptKey])).rows[0];
    if(!raw||raw.candidate_key!==request.candidateKey||!key(raw.candidate_key)||!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(raw.method)||typeof raw.path!=='string'||raw.path.length>160||!/^\/api\/v1\/attachments(?:\/[a-f0-9-]{36}(?:\/(?:content|preview|finalize|metadata))?)?$/.test(raw.path)||!['AUTH','ANON'].includes(raw.auth_class))return fail();
    const ingress=Number(raw.ingress_bytes),egress=Number(raw.egress_bytes);if(!Number.isSafeInteger(ingress)||ingress<0||!Number.isSafeInteger(egress)||egress<0||(raw.auth_class==='ANON'&&ingress!==0))return fail();
    const candidate=Object.freeze({key:raw.candidate_key,method:raw.method,path:raw.path,authClass:raw.auth_class,ingressBytes:ingress,egressBytes:egress}) as Readonly<RequestCandidate>;
    const rows=(await c.query("SELECT o.operation_key,o.attachment_id,o.slot_count,o.state,o.policy_key,o.policy_attempt_key FROM phase30_test_execution.bound_operations o JOIN phase30_test_execution.operation_edges e USING(run_id,operation_key) JOIN phase30_test_execution.request_attempts a ON a.run_id=e.run_id AND a.attempt_key=e.attempt_key JOIN phase30_test_execution.request_candidates c ON c.run_id=a.run_id AND c.candidate_key=a.candidate_key WHERE o.run_id=$1 AND e.attempt_key=$2 AND o.operation_key=ANY($3::text[]) AND o.ingress_bytes<=c.ingress_bytes AND o.egress_bytes<=c.egress_bytes AND (c.auth_class<>'ANON' OR o.processing_attempts=0) ORDER BY o.operation_key COLLATE \"C\" FOR UPDATE OF o",[active.runId,attemptKey,instanceKeys])).rows;
    const seen=new Set<string>();
    for(const o of rows){if(!instanceKeys.includes(o.operation_key)||seen.has(o.operation_key)||o.policy_key!==policyKey||typeof o.policy_attempt_key!=='string'||!key(o.policy_attempt_key)||!uuid(o.attachment_id)||!Number.isSafeInteger(o.slot_count)||o.slot_count<0||o.slot_count>256||!['AVAILABLE','BOUND'].includes(o.state))return fail();seen.add(o.operation_key);}
    if(rows.length!==instanceKeys.length)return fail();const operation=rows.find(o=>o.state==='AVAILABLE');if(!operation)return fail();const operationKey=String(operation.operation_key);
    const slots=(await c.query("SELECT s.slot_key,s.operation_key,s.role,s.id,s.attachment_id FROM phase30_test_execution.operation_slots m JOIN phase30_test_execution.slots s USING(run_id,slot_key) WHERE m.run_id=$1 AND m.operation_key=$2 ORDER BY s.slot_key COLLATE \"C\" FOR UPDATE OF s",[active.runId,operationKey])).rows;if(slots.length!==operation.slot_count)return fail();
    let changed=await c.query("UPDATE phase30_test_execution.request_attempts SET state='BOUND',bound_operation_key=$3 WHERE run_id=$1 AND attempt_key=$2 AND state='RESERVED' RETURNING attempt_key",[active.runId,attemptKey,operationKey]);if(changed.rowCount!==1)return fail();
    changed=await c.query("UPDATE phase30_test_execution.bound_operations SET state='BOUND',bound_attempt_key=$3 WHERE run_id=$1 AND operation_key=$2 AND state='AVAILABLE' RETURNING operation_key",[active.runId,operationKey,attemptKey]);if(changed.rowCount!==1)return fail();
    const result:RunSlot[]=[];for(const s of slots){if(typeof s.slot_key!=='string'||!key(s.slot_key)||s.operation_key!==operationKey||s.attachment_id!==operation.attachment_id||!SLOT_ROLES.includes(s.role)||!uuid(s.id))return fail();changed=await c.query("UPDATE phase30_test_execution.slots SET state='BURNED' WHERE run_id=$1 AND slot_key=$2 AND state='AVAILABLE' RETURNING id",[active.runId,s.slot_key]);if(changed.rowCount!==1)return fail();result.push(Object.freeze({key:s.slot_key,operationKey,role:s.role,id:s.id,attachmentId:s.attachment_id}));}
    return {operationKey,attachmentId:String(operation.attachment_id),slots:Object.freeze(result),policyKey,policyAttemptKey:String(operation.policy_attempt_key),candidateKey:candidate.key,candidate};
   });
   const handle=Object.freeze({runId:active.runId,attemptKey,...result});this.bindings.set(handle,{active,attemptKey});this.matchedBindings.set(handle,{active});return handle;
  }catch{return fail();}
 }
 async reserve(active:ActiveRun,input:Reservation):Promise<ReadonlyArray<Readonly<RunSlot>>>{
  if(!this.active.has(active)||!key(input.operationKey)||!Array.isArray(input.slots)||input.slots.length>256
   ||new Set(input.slots.map(s=>s.key)).size!==input.slots.length||input.slots.some(s=>!key(s.key)||!SLOT_ROLES.includes(s.role))||!input.charges)return fail();
  const charges={...input.charges},operation=input.operationKey,slots=input.slots.map(s=>({...s})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  if(Object.keys(charges).some(k=>!keys.includes(k as Counter))||Object.values(charges).some(n=>!Number.isSafeInteger(n)||n!<0)
   ||(charges.authenticatedRequests??0)+(charges.anonymousRequests??0)!==1
   ||(charges.anonymousRequests===1&&((charges.ingressBytes??0)>0||(charges.authenticatedEgressBytes??0)>0||(charges.processingAttempts??0)>0))
   ||(charges.authenticatedRequests===1&&(charges.anonymousEgressBytes??0)>0))return fail();
  return this.transaction(async c=>{
   const r=(await c.query(`SELECT limits,counters FROM phase30_test_execution.runs WHERE run_id=$1 AND activation_id=$2 AND boot_id=$3
    AND state='ACTIVE' AND not_before<=clock_timestamp() AND expires_at>clock_timestamp() FOR UPDATE`,[active.runId,active.activationId,active.bootId])).rows[0];if(!r)fail();
   const counters:Record<string,number>={};for(const k of keys){counters[k]=Number(r.counters[k])+(charges[k]??0);if(!Number.isSafeInteger(counters[k])||counters[k]>Number(r.limits[k]))fail();}
   const result:RunSlot[]=[];
   for(const s of slots){const value=(await c.query(`UPDATE phase30_test_execution.slots SET state='BURNED' WHERE run_id=$1 AND slot_key=$2 AND role=$3 AND operation_key=$4 AND state='AVAILABLE'
    RETURNING id,attachment_id`,[active.runId,s.key,s.role,operation])).rows[0];if(!value)fail();result.push({key:s.key,role:s.role,operationKey:operation,id:value.id,...(value.attachment_id?{attachmentId:value.attachment_id}:{})});}
   await c.query('UPDATE phase30_test_execution.runs SET counters=$2::jsonb,recovery_debt=recovery_debt OR $3 WHERE run_id=$1',[active.runId,JSON.stringify(counters),slots.length>0]);
   return Object.freeze(result.map(s=>Object.freeze(s)));
  });
 }
}
