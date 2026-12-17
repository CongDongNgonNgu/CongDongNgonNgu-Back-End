'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const runnerPath=path.join(__dirname,'phase30-diagnostic-cold-proof.cjs');
test('runner rejects present loader inputs and arbitrary arguments before spawn',async()=>{
 assert.equal(fs.existsSync(runnerPath),true,'fixed runner exists');
 const {validateColdProofLaunch}=require(runnerPath);
 for(const env of [{NODE_OPTIONS:''},{NODE_OPTIONS:'--require=foreign'},{NODE_PATH:''},{NODE_PATH:'foreign'}])
  assert.throws(()=>validateColdProofLaunch([],env),/COLD_PROOF_INPUT/);
 for(const args of [[''],['--module=foreign'],['foreign.cjs']])assert.throws(()=>validateColdProofLaunch(args,{}),/COLD_PROOF_INPUT/);
 assert.doesNotThrow(()=>validateColdProofLaunch([],{}));
});
test('forbidden real runner inputs never reach child spawn',()=>{
 const cp=require('node:child_process'),original=cp.spawn;let calls=0;
 cp.spawn=()=>{calls++;throw Error('UNEXPECTED_SPAWN');};delete require.cache[require.resolve(runnerPath)];
 const {runColdProof}=require(runnerPath),savedArgs=process.argv.slice(),savedOptions=Object.getOwnPropertyDescriptor(process.env,'NODE_OPTIONS'),savedPath=Object.getOwnPropertyDescriptor(process.env,'NODE_PATH');
 try{
  process.argv.splice(2);delete process.env.NODE_OPTIONS;delete process.env.NODE_PATH;
  for(const key of ['NODE_OPTIONS','NODE_PATH'])for(const value of ['', 'foreign']){process.env[key]=value;assert.throws(()=>runColdProof(),/COLD_PROOF_INPUT/);delete process.env[key];}
  process.argv.push('foreign.cjs');assert.throws(()=>runColdProof(),/COLD_PROOF_INPUT/);assert.equal(calls,0);
 }finally{process.argv.splice(0,process.argv.length,...savedArgs);for(const [key,descriptor]of [['NODE_OPTIONS',savedOptions],['NODE_PATH',savedPath]]){delete process.env[key];if(descriptor)process.env[key]=descriptor.value;}cp.spawn=original;delete require.cache[require.resolve(runnerPath)];}
});
test('child environment rejects unknown key names without deleting evidence',()=>{
 const {validateChildEnvironment}=require(runnerPath),env={NODE_ENV:'test',EXTRA_CREDENTIAL:'synthetic'};
 assert.throws(()=>validateChildEnvironment(env),/COLD_CHILD_ENV/);assert.equal(env.EXTRA_CREDENTIAL,'synthetic');
 for(const key of ['NODE_OPTIONS','NODE_PATH','DATABASE_URL','RENDER_SERVICE_ID'])assert.throws(()=>validateChildEnvironment({NODE_ENV:'test',[key]:''}),/COLD_CHILD_ENV/);
});
test('actual compiled graph remains COLD and exits normally in a clean Node main file',async()=>{
 assert.equal(fs.existsSync(runnerPath),true,'fixed runner exists');
 const {runColdProof}=require(runnerPath);
 const result=await runColdProof();
 assert.deepEqual(result,{proof:'DIAGNOSTIC_COLD_IMPORT',execArgv:[],initial:'COLD',identity:null,afterStart:'COLD',activation:null,startupExpectation:null,startupRuntime:null,stopped:'STOPPED',tripwires:0});
});

test('watchdog escalates TERM to KILL and rejects only after original close',async()=>{
 const cp=require('node:child_process'),{EventEmitter}=require('node:events');
 const originalSpawn=cp.spawn,originalTimeout=global.setTimeout,originalClear=global.clearTimeout;
 const timers=[],cleared=[],kills=[],child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=signal=>{kills.push(signal);return true;};
 cp.spawn=()=>child;global.setTimeout=(callback,delay)=>{const handle={callback,delay};timers.push(handle);return handle;};global.clearTimeout=handle=>cleared.push(handle);
 delete require.cache[require.resolve(runnerPath)];
 try{
  const {runColdProof}=require(runnerPath);let settled=false;const result=runColdProof().then(()=>{settled=true;return 'accepted';},()=>{settled=true;return 'rejected';});
  assert.equal(timers[0].delay,30000);timers[0].callback();assert.deepEqual(kills,['SIGTERM']);
  assert.equal(timers[1].delay,5000);timers[1].callback();assert.deepEqual(kills,['SIGTERM','SIGKILL']);await Promise.resolve();assert.equal(settled,false);
  child.emit('close',null,'SIGKILL');assert.equal(await result,'rejected');assert.ok(cleared.includes(timers[0]));assert.ok(cleared.includes(timers[1]));
 }finally{cp.spawn=originalSpawn;global.setTimeout=originalTimeout;global.clearTimeout=originalClear;delete require.cache[require.resolve(runnerPath)];}
});

test('child error does not release original custody before actual close',async()=>{
 const cp=require('node:child_process'),{EventEmitter}=require('node:events');
 const originalSpawn=cp.spawn,originalTimeout=global.setTimeout,originalClear=global.clearTimeout;
 const timers=[],cleared=[],kills=[],child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=signal=>{kills.push(signal);child.emit('error',Error('synthetic kill failure'));return false;};
 cp.spawn=()=>child;global.setTimeout=(callback,delay)=>{const handle={callback,delay};timers.push(handle);return handle;};global.clearTimeout=handle=>cleared.push(handle);
 delete require.cache[require.resolve(runnerPath)];
 try{
  const {runColdProof}=require(runnerPath);let settled=false;const result=runColdProof().then(()=>{settled=true;return 'accepted';},()=>{settled=true;return 'rejected';});
  child.emit('error',Error('synthetic live child error'));await Promise.resolve();assert.equal(settled,false);assert.deepEqual(kills,['SIGTERM']);assert.equal(cleared.length,0);
  timers[1].callback();assert.deepEqual(kills,['SIGTERM','SIGKILL']);await Promise.resolve();assert.equal(settled,false);
  child.emit('close',1,null);assert.equal(await result,'rejected');assert.ok(cleared.includes(timers[0]));assert.ok(cleared.includes(timers[1]));
 }finally{cp.spawn=originalSpawn;global.setTimeout=originalTimeout;global.clearTimeout=originalClear;delete require.cache[require.resolve(runnerPath)];}
});
