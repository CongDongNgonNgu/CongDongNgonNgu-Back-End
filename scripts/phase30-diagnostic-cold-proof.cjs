'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const CHILD=path.join(__dirname,'phase30-diagnostic-cold-child.cjs');
function validateColdProofLaunch(args,env){
 if(!Array.isArray(args)||args.length!==0||!env||typeof env!=='object'||
  Object.hasOwn(env,'NODE_OPTIONS')||Object.hasOwn(env,'NODE_PATH'))throw Error('COLD_PROOF_INPUT');
}
// Fixed platform policy, not a caller-selected environment or platform override.
function validateChildEnvironment(env){
 const allowed=['NODE_ENV','PATH','SYSTEMROOT',...(process.platform==='win32'?['HOMEDRIVE','HOMEPATH','LOGONSERVER','SYSTEMDRIVE','TEMP','USERDOMAIN','USERNAME','USERPROFILE','WINDIR']:[])];
 if(env.NODE_ENV!=='test'||Object.keys(env).some(key=>!allowed.includes(key.toUpperCase())))throw Error('COLD_CHILD_ENV');
}
function runColdProof(){
 validateColdProofLaunch(process.argv.slice(2),process.env);
 const env={NODE_ENV:'test'};
 for(const key of ['PATH','SystemRoot']){const value=process.env[key];if(value!==undefined)env[key]=value;}
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[CHILD],{cwd:ROOT,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
  let out='',err='',failed=false,closed=false,killTimer;
  const clearWatchdogs=()=>{clearTimeout(timer);if(killTimer!==undefined)clearTimeout(killTimer);};
  const fail=()=>{
   if(failed||closed)return;failed=true;child.kill('SIGTERM');
   if(!closed)killTimer=setTimeout(()=>{if(!closed)child.kill('SIGKILL');},5000);
  };
  const timer=setTimeout(fail,30000);
  child.stdout.on('data',chunk=>{out+=chunk;if(Buffer.byteLength(out)>2048)fail();});
  child.stderr.on('data',chunk=>{err+=chunk;if(Buffer.byteLength(err)>2048)fail();});
  // Errors include failed kill/send on a live child; only actual close releases custody.
  child.on('error',fail);
  child.once('close',(code,signal)=>{
   closed=true;clearWatchdogs();
   if(failed||code!==0||signal||err.length)return reject(Error('COLD_PROOF_CHILD_FAILED'));
   let result;try{result=JSON.parse(out);}catch{return reject(Error('COLD_PROOF_OUTPUT'));}
   const expected={proof:'DIAGNOSTIC_COLD_IMPORT',execArgv:[],initial:'COLD',identity:null,afterStart:'COLD',activation:null,startupExpectation:null,startupRuntime:null,stopped:'STOPPED',tripwires:0};
   if(JSON.stringify(result)!==JSON.stringify(expected)||out!==JSON.stringify(expected)+'\n')return reject(Error('COLD_PROOF_OUTPUT'));
   resolve(result);
  });
 });
}
module.exports={validateColdProofLaunch,validateChildEnvironment,runColdProof};
if(require.main===module)runColdProof().then(result=>process.stdout.write(JSON.stringify(result)+'\n'),()=>{process.stderr.write('COLD_PROOF_FAILED\n');process.exitCode=1;});
