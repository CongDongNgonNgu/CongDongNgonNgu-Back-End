'use strict';
// Explicit TEST-only entry. Ordinary main/start and .env discovery stay untouched.
async function main(args=process.argv.slice(2)) {
 if(args.length===0)return;
 if(args.length!==4||args[0]!=='--source-sha'||args[2]!=='--manifest-sha256'||!(/^[a-f0-9]{40}$/).test(args[1])||!(/^[a-f0-9]{64}$/).test(args[3]))throw Error('DIAGNOSTIC_LAUNCH_ARGUMENTS');
 const env=process.env,flags=['ATTACHMENTS_ENABLED','ATTACHMENTS_IMAGE_ENABLED','ATTACHMENTS_VIDEO_ENABLED','ATTACHMENTS_TEXT_ENABLED'];
 if(process.platform!=='linux'||process.arch!=='x64'||process.execArgv.length!==0||['NODE_OPTIONS','NODE_PATH','LD_PRELOAD','LD_LIBRARY_PATH'].some(k=>Object.hasOwn(env,k))||env.NODE_ENV!=='test'||flags.some(k=>env[k]!=='false'))throw Error('DIAGNOSTIC_LAUNCH_PROCESS');
 // Pure closed process profile; no manifest, credentials or activation side effects.
 const {diagnosticRuntimeIdentity}=require('../dist/attachments/test-admission/diagnostic-runtime-identity');
 try{diagnosticRuntimeIdentity(env,args[1]);}catch{throw Error('DIAGNOSTIC_LAUNCH_PROCESS');}
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const file=path.resolve(__dirname,'../dist/phase30-diagnostic-manifest.json');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 let manifest;
 try {
  const before=fs.fstatSync(fd,{bigint:true});
  if(!before.isFile()||before.size<1n||before.size>65536n)throw Error('DIAGNOSTIC_LAUNCH_MANIFEST');
  manifest=Buffer.alloc(Number(before.size));let at=0;
  while(at<manifest.length){const n=fs.readSync(fd,manifest,at,manifest.length-at,at);if(!n)throw Error('DIAGNOSTIC_LAUNCH_EOF');at+=n;}
  const extra=fs.readSync(fd,Buffer.alloc(1),0,1,at),after=fs.fstatSync(fd,{bigint:true});
  if(extra||['dev','ino','size','mtimeNs','ctimeNs'].some(k=>before[k]!==after[k])||createHash('sha256').update(manifest).digest('hex')!==args[3])throw Error('DIAGNOSTIC_LAUNCH_MANIFEST');
 }finally{fs.closeSync(fd);}
 const {startDiagnosticRuntime}=require('../dist/attachments/test-admission/startup-expectation-reader');
 const owner=await startDiagnosticRuntime({activation:{expectedSourceSha:args[1],expectedManifestSha256:args[3]},manifest,config:{environment:'test',attachments:{enabled:false,image:false,video:false,text:false}}});
 if(!owner)throw Error('DIAGNOSTIC_LAUNCH_ABSENT');
 const receipt=await owner.observeOriginalClosure();
 const scope=owner.inspectClosure(receipt);
 const identity=owner.identity();
 // Separate observation preserves the original CLOSED record and its authority.
 try {
  const {apiParentMemorySnapshot}=require('../dist/attachments/video-processing/diagnostic-parent-profile');
  console.log(JSON.stringify({kind:'DIAGNOSTIC_API_TERMINAL_MEMORY',runId:identity.runId,sourceSha:identity.sourceSha,manifestSha256:identity.manifestSha256,...apiParentMemorySnapshot()}));
 } catch { /* Observation cannot prevent the inspected original closure record. */ }

 console.log(JSON.stringify({kind:'DIAGNOSTIC_RUNTIME_CLOSED',scope,runId:identity.runId,waitingNonce:identity.waitingNonce,sourceSha:identity.sourceSha,manifestSha256:identity.manifestSha256}));
}
module.exports={main};
if(require.main===module)main().catch(()=>{console.error('DIAGNOSTIC_LAUNCH_FAILED');process.exitCode=1;});
