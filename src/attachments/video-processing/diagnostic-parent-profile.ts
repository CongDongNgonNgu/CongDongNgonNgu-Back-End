import type { VideoCommandKind } from './video-command-admission';
import type { ArchivalVerificationObservation } from './job-archival-verification';
export type ProfileRole=VideoCommandKind|'VIDEO_WORKER'|'WHOLE_VIDEO_WORKER'|'VIDEO_FORWARD_GATE'|'VIDEO_JOB_STARTUP'|'VIDEO_ADMISSION_CONSTRUCTION'|'VIDEO_LAZY_OBSERVER_CONSTRUCTION';
export type ProfilePhase='HOST'|'MANIFEST'|'FF_ARCHIVES'|'TIME_BUNDLE_AND_EXECUTABLE'|'EXECUTABLES_TIME_BUNDLE_AND_BROKER'|'BROKER_ADMISSION'|'BROKER_PREPARATION_OBSERVED'|'COMMAND_ADMISSION'|'PERMIT_EXECUTION_ORIGINAL_CLOSE'|'NODE_FILE'|'WORKER_FILE'|'BROKER_FILE'|'WORKER_GRAPH'|'SCRATCH_SETUP'|'WORKER_ADMISSION'|'PERMIT_WORKER_SOURCE_VALIDATION'|'SESSION_BOOT_REFRESH'|'PG_CONNECTION_SETUP'|'PIN_LOCKS_ENTRIES_AND_FRESHNESS'|'DRAFT_AUTH_AND_LEASE'|'FINAL_FRESHNESS_COMMIT'|'WORKER_PREPARE'|'WAIT_SOURCE_VALIDATED'|'SOURCE_RESOURCE_CHECKS'|'SOURCE_HASH'|'NATIVE_ADMISSION_CONSTRUCTION'|'OPTIONS_AND_OBSERVER_LOAD'|'NORMALIZE_CONSTRUCTOR'|'TIME_VERSION_CONSTRUCTOR'|'FFMPEG_VERSION_CONSTRUCTOR'|'FFPROBE_VERSION_CONSTRUCTOR'|'SOURCE_PROBE_CONSTRUCTOR'|'SOURCE_DECODE_CONSTRUCTOR'|'BINDING_CONSTRUCTION'|'LAZY_FACTORY'|'INVOCATION_PREPARATION';
export type ProfileOutcome='COMMAND_SUCCESS_ORIGINAL_CLOSED'|'SOURCE_VALIDATED_ORIGINAL_RETAINED'|'FOREGROUND_FAILURE'|'GATE_CALLBACK_SUCCESS'|'OBSERVATION_COMPLETE';
type CpuSnapshot=Readonly<{user:number;system:number}>;
interface PhaseSample {phase:ProfilePhase;observedMs:number;completed:boolean;cpuUsageMicros:CpuSnapshot|null}
const cpuSnapshot=():CpuSnapshot|null=>{try{if(!isExactDiagnosticTest())return null;const value=process.cpuUsage();if(!value||![value.user,value.system].every(n=>Number.isSafeInteger(n)&&n>=0))return null;return{user:value.user,system:value.system};}catch{return null;}};
const cpuDelta=(before:CpuSnapshot|null,after:CpuSnapshot|null):CpuSnapshot|null=>before&&after&&after.user>=before.user&&after.system>=before.system?{user:after.user-before.user,system:after.system-before.system}:null;
export interface ParentObservedProfile {phase(value:ProfilePhase):void;archive(value:ArchivalVerificationObservation):void;finish(outcome:ProfileOutcome,originalClosureObserved:boolean):void}
const roles:readonly ProfileRole[]=['TIME_VERSION','FFMPEG_VERSION','FFPROBE_VERSION','SOURCE_PROBE','SOURCE_DECODE','NORMALIZE','OUTPUT_PROBE','OUTPUT_DECODE','THUMBNAIL','THUMBNAIL_DECODE','VIDEO_WORKER','WHOLE_VIDEO_WORKER','VIDEO_FORWARD_GATE','VIDEO_JOB_STARTUP','VIDEO_ADMISSION_CONSTRUCTION','VIDEO_LAZY_OBSERVER_CONSTRUCTION'];
const phases:readonly ProfilePhase[]=['HOST','MANIFEST','FF_ARCHIVES','TIME_BUNDLE_AND_EXECUTABLE','EXECUTABLES_TIME_BUNDLE_AND_BROKER','BROKER_ADMISSION','BROKER_PREPARATION_OBSERVED','COMMAND_ADMISSION','PERMIT_EXECUTION_ORIGINAL_CLOSE','NODE_FILE','WORKER_FILE','BROKER_FILE','WORKER_GRAPH','SCRATCH_SETUP','WORKER_ADMISSION','PERMIT_WORKER_SOURCE_VALIDATION','SESSION_BOOT_REFRESH','PG_CONNECTION_SETUP','PIN_LOCKS_ENTRIES_AND_FRESHNESS','DRAFT_AUTH_AND_LEASE','FINAL_FRESHNESS_COMMIT','WORKER_PREPARE','WAIT_SOURCE_VALIDATED','SOURCE_RESOURCE_CHECKS','SOURCE_HASH','NATIVE_ADMISSION_CONSTRUCTION','OPTIONS_AND_OBSERVER_LOAD','NORMALIZE_CONSTRUCTOR','TIME_VERSION_CONSTRUCTOR','FFMPEG_VERSION_CONSTRUCTOR','FFPROBE_VERSION_CONSTRUCTOR','SOURCE_PROBE_CONSTRUCTOR','SOURCE_DECODE_CONSTRUCTOR','BINDING_CONSTRUCTION','LAZY_FACTORY','INVOCATION_PREPARATION'];
const outcomes:readonly ProfileOutcome[]=['COMMAND_SUCCESS_ORIGINAL_CLOSED','SOURCE_VALIDATED_ORIGINAL_RETAINED','FOREGROUND_FAILURE','GATE_CALLBACK_SUCCESS','OBSERVATION_COMPLETE'];
const noop:ParentObservedProfile=Object.freeze({phase:()=>{},archive:()=>{},finish:()=>{}});
export function isExactDiagnosticTest():boolean {try{return process.env.NODE_ENV==='test'&&process.env.RENDER_SERVICE_ID==='srv-dahnerh594qs73fp3420'&&process.env.RENDER_GIT_BRANCH==='dev';}catch{return false;}}
/** No timer, async work, I/O or authority. All observation failures are inert. */
export function createParentObservedProfile(role:ProfileRole):ParentObservedProfile {return profile(role);}
type GateMetadata=Readonly<{phase:'WORKER_BROKER'|'WORKER'|'NATIVE_BROKER'|'NATIVE_COMMAND';kind?:VideoCommandKind;sequence?:number}>;
/** Per-original-finalization observation budget, never an admission counter or permit. */
export function createVideoForwardGateProfiles(){
 let count=0;
 return (gate:unknown):ParentObservedProfile=>{try{
  if(!isExactDiagnosticTest()||count>=22||!gate||typeof gate!=='object')return noop;
  const own=(o:object,k:string)=>{const d=Object.getOwnPropertyDescriptor(o,k);return d&&'value'in d?d.value:undefined;};
  const phase=own(gate,'phase');if(!['WORKER_BROKER','WORKER','NATIVE_BROKER','NATIVE_COMMAND'].includes(phase))return noop;
  let metadata:GateMetadata;
  if(phase==='WORKER_BROKER'||phase==='WORKER')metadata={phase};else{
   const request=own(gate,'request');if(!request||typeof request!=='object')return noop;
   const kind=own(request,'kind'),sequence=own(request,'sequence'),kinds=roles.slice(0,10);
   if(!Number.isInteger(sequence)||sequence<0||sequence>=10||kinds[sequence]!==kind)return noop;
   metadata={phase,kind,sequence};
  }
  count++;return profile('VIDEO_FORWARD_GATE',Object.freeze(metadata));
 }catch{return noop;}};
}
type ConstructionMetadata=Readonly<{kind:VideoCommandKind;sequence:number}>;
/** Four original lazy slots only. Observation never grants or advances a ticket. */
export function createLazyObserverConstructionProfile(kind:unknown,sequence:unknown):ParentObservedProfile {
 try{if(!isExactDiagnosticTest()||!Number.isInteger(sequence)||(sequence as number)<6||(sequence as number)>9||roles[sequence as number]!==kind)return noop;
  return profile('VIDEO_LAZY_OBSERVER_CONSTRUCTION',undefined,Object.freeze({kind:kind as VideoCommandKind,sequence:sequence as number}));
 }catch{return noop;}
}
function profile(role:ProfileRole,gate?:GateMetadata,construction?:ConstructionMetadata):ParentObservedProfile {
 if(!isExactDiagnosticTest()||!roles.includes(role))return noop;
 let began:number;try{began=performance.now();if(!Number.isFinite(began))return noop;}catch{return noop;}
 let emitted=false,invalid=false,truncated=false,active:ProfilePhase|undefined,last=began,lastCpu:CpuSnapshot|null=null;
 let archiveObservation:ArchivalVerificationObservation|'NOT_APPLICABLE'|'NOT_REACHED'=role==='TIME_VERSION'||role==='VIDEO_FORWARD_GATE'||role==='VIDEO_JOB_STARTUP'||role==='VIDEO_ADMISSION_CONSTRUCTION'||role==='VIDEO_LAZY_OBSERVER_CONSTRUCTION'||role.endsWith('WORKER')?'NOT_APPLICABLE':'NOT_REACHED';
 const samples:PhaseSample[]=[];
 const clock=()=>{const now=performance.now();if(!Number.isFinite(now)||now<last){invalid=true;return null;}return now;};
 return Object.freeze({
  phase(value:ProfilePhase){try{if(emitted||invalid||!phases.includes(value))return;const now=clock();if(now===null)return;if(samples.length>=15){truncated=true;return;}const cpu=cpuSnapshot();if(active)samples.push({phase:active,observedMs:Math.floor(now-last),completed:true,cpuUsageMicros:cpuDelta(lastCpu,cpu)});active=value;last=now;lastCpu=cpu;}catch{invalid=true;}},
  archive(value:ArchivalVerificationObservation){if(!emitted&&['VERIFIED_NOW','REUSED','STANDALONE_VERIFIED'].includes(value))archiveObservation=value;},
  finish(outcome:ProfileOutcome,originalClosureObserved:boolean){try{if(emitted||invalid||!outcomes.includes(outcome)||typeof originalClosureObserved!=='boolean')return;emitted=true;const now=clock();if(now===null||!isExactDiagnosticTest())return;const cpu=cpuSnapshot(),complete=outcome!=='FOREGROUND_FAILURE',observed=active?[...samples,{phase:active,observedMs:Math.floor(now-last),completed:complete,cpuUsageMicros:cpuDelta(lastCpu,cpu)}]:samples;
   console.info(JSON.stringify({kind:'DIAGNOSTIC_PARENT_OBSERVED_PREFLIGHT',role,outcome,originalClosureObserved,archiveObservation,...(gate?{gate}:{}),...(construction?{construction}:{}),phases:observed,totalObservedMs:Math.floor(now-began),phasesTruncated:truncated,timeBasis:'PARENT_WALL_NOT_ISOLATED_C_OR_SQL_CPU',cpuScope:'API_PROCESS_DURING_PARENT_PHASE_NOT_CHILD_SQL_OR_EXCLUSIVE_TASK_CPU',scope:'OBSERVATION_ONLY_NOT_AUTHORIZATION_OR_JOB_ACCEPTANCE'}));
  }catch{/* Never change original settlement or retry a failed logger. */}},
 });
}
/** API parent only. Lifetime max includes startup/earlier jobs; samples miss intervening peaks. */
export function apiParentMemorySnapshot(){
 const positive=(value:number)=>Number.isSafeInteger(value)&&value>0?value:null;
 let apiCurrentRssBytes:number|null=null,apiProcessLifetimeMaxRssBytes:number|null=null;
 try{apiCurrentRssBytes=positive(process.memoryUsage.rss());}catch{/* Missing observation stays null. */}
 try{if(process.platform==='linux')apiProcessLifetimeMaxRssBytes=positive(process.resourceUsage().maxRSS*1024);}catch{/* No fabricated zero or peak. */}
 return {apiCurrentRssBytes,apiProcessLifetimeMaxRssBytes,apiResourceScope:'API_PARENT_SAMPLES_LIFETIME_MAX_NOT_PER_JOB_PEAK_OR_CONTAINER_USAGE' as const};
}
