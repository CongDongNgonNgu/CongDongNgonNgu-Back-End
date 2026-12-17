/** Fixed-size synchronous observations only; CPU includes native threads in this API process. */
export function createFreshnessCostObserver() {
 const state={calls:0,failures:0,wallMicros:0,userCpuMicros:0,systemCpuMicros:0,maxWallMicros:0,maxUserCpuMicros:0,maxSystemCpuMicros:0,observationFailures:0,overflow:false};
 type Counter=Exclude<keyof typeof state,'overflow'>;
 const add=(key:Counter,value:number)=>{if(value>Number.MAX_SAFE_INTEGER-state[key]){state[key]=Number.MAX_SAFE_INTEGER;state.overflow=true;}else state[key]+=value;};
 const wall=()=>{try{const v=performance.now();if(Number.isFinite(v)&&v>=0)return v;}catch{}add('observationFailures',1);return null;};
 const cpu=()=>{try{const v=process.cpuUsage();if(Number.isSafeInteger(v.user)&&v.user>=0&&Number.isSafeInteger(v.system)&&v.system>=0)return v;}catch{}add('observationFailures',1);return null;};
 const sample=(key:'wallMicros'|'userCpuMicros'|'systemCpuMicros',max:'maxWallMicros'|'maxUserCpuMicros'|'maxSystemCpuMicros',start:number|null,end:number|null,scale=1)=>{if(start===null||end===null)return;const value=Math.floor((end-start)*scale);if(!Number.isSafeInteger(value)||value<0){add('observationFailures',1);return;}add(key,value);state[max]=Math.max(state[max],value);};
 return Object.freeze({
  begin(){const began=wall(),before=cpu();let done=false;return (failed:boolean)=>{if(done)return;done=true;const ended=wall(),after=cpu();add('calls',1);if(failed)add('failures',1);sample('wallMicros','maxWallMicros',began,ended,1000);sample('userCpuMicros','maxUserCpuMicros',before?.user??null,after?.user??null);sample('systemCpuMicros','maxSystemCpuMicros',before?.system??null,after?.system??null);};},
  snapshot:()=>Object.freeze({...state}),
 });
}
export type FreshnessCostSnapshot=ReturnType<ReturnType<typeof createFreshnessCostObserver>['snapshot']>;
/** No guards, timer, async work or resource ownership; original settlement always wins. */
export function beginFreshnessJobObservation(snapshot:(()=>FreshnessCostSnapshot|undefined)|undefined):()=>void {
 let before:FreshnessCostSnapshot|undefined;try{before=snapshot?.();}catch{}
 let done=false;return ()=>{if(done)return;done=true;try{if(!before)return;const after=snapshot?.();if(!after)return;
  const delta=(key:'calls'|'failures'|'wallMicros'|'userCpuMicros'|'systemCpuMicros'|'observationFailures')=>!before!.overflow&&!after.overflow&&after[key]>=before![key]?after[key]-before![key]:null;
  const costComplete=delta('observationFailures')===0, runtimeComplete=after.observationFailures===0&&!after.overflow;
  console.info(JSON.stringify({kind:'DIAGNOSTIC_VIDEO_FRESHNESS_COST',calls:delta('calls'),failures:delta('failures'),wallMicros:costComplete?delta('wallMicros'):null,userCpuMicros:costComplete?delta('userCpuMicros'):null,systemCpuMicros:costComplete?delta('systemCpuMicros'):null,observationFailures:delta('observationFailures'),overflow:before.overflow||after.overflow,runtimeMaxWallMicros:runtimeComplete?after.maxWallMicros:null,runtimeMaxUserCpuMicros:runtimeComplete?after.maxUserCpuMicros:null,runtimeMaxSystemCpuMicros:runtimeComplete?after.maxSystemCpuMicros:null,costComplete,cpuScope:'API_PROCESS_INCLUDING_NATIVE_THREADS_DURING_SYNCHRONOUS_LIVE_NOT_EXCLUSIVE_JS_SQL_OR_JOB_CPU',windowScope:'ALL_READER_LIVE_CALLS_IN_VIDEO_ORIGINAL_RUN_WINDOW_INCLUDING_CONCURRENT_HEALTH_AND_MEDIA',maxScope:'READER_RUNTIME_LIFETIME_NOT_JOB_MAX',instrumentationScope:'OBSERVER_OVERHEAD_NOT_SUBTRACTED',scope:'OBSERVATION_ONLY_NOT_CAUSE_AUTHORIZATION_OR_CLOSURE'}));
 }catch{/* Observation cannot change original result/error. */}};
}
