'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {assertUnitBoundary,hashFile,copyTree}=require('./unit-boundary.cjs');
const unit='cdnn-phase30-video-123-1.service';
const good=()=>({platform:'linux',uid:1000,euid:1000,gid:1000,egid:1000,cgroup:`0::/user.slice/user-1000.slice/user@1000.service/app.slice/${unit}\n`,status:'NoNewPrivs:\t1\n',cpu:'100000 100000\n',memory:'536870912\n',swap:'0\n',tasks:'64\n'});
test('only fixed positive unit identity and actual bounded nonroot facts are accepted',()=>{
  assert.doesNotThrow(()=>assertUnitBoundary(unit,good()));
  for(const field of ['platform','uid','euid','gid','egid','cgroup','status','cpu','memory','swap','tasks']){const facts=good();facts[field]=typeof facts[field]==='number'?0:'wrong';assert.throws(()=>assertUnitBoundary(unit,facts),/UNIT_BOUNDARY/);}
  for(const bad of ['other.service','cdnn-phase30-video-01-1.service','cdnn-phase30-video-1-1.service;id'])assert.throws(()=>assertUnitBoundary(bad,good()),/UNIT_BOUNDARY/);
});
test('portable copy hashes exact bytes, rejects existing targets and symbolic links',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'unit-boundary-test-'));
 try{fs.mkdirSync(path.join(root,'source'));fs.writeFileSync(path.join(root,'source','license'),'notice');const hashes={};copyTree(path.join(root,'source'),path.join(root,'bundle'),'processors',hashes);assert.equal(hashes['processors/license'],crypto.createHash('sha256').update('notice').digest('hex'));assert.equal(hashFile(path.join(root,'bundle','license')),hashes['processors/license']);assert.throws(()=>copyTree(path.join(root,'source'),path.join(root,'bundle'),'processors',{}));
 if(process.platform!=='win32'){fs.symlinkSync(path.join(root,'source','license'),path.join(root,'source','link'));assert.throws(()=>copyTree(path.join(root,'source'),path.join(root,'bad'),'processors',{}),/BUNDLE_MEMBER/);}
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('standalone success requires every original callback and bounded positive proof',()=>{
 const {assertPositiveBoundary}=require('./unit-boundary.cjs');
 const result={ok:true,closed:true,resourceAcceptance:'PENDING',calls:['WORKER_BROKER','WORKER',...Array.from({length:10},(_,i)=>['BROKER_'+i,'COMMAND_'+i]).flat()],boundaryFacts:{fixtureBytes:2918996,sourceSha256:'598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98',nativeCommandCount:10,elapsedMs:100,observedPeakRssBytes:100,scratchReservationBytes:100,normalizedBytes:100,thumbnailBytes:100,normalizedSha256:'a'.repeat(64),thumbnailSha256:'b'.repeat(64)}};
 assert.doesNotThrow(()=>assertPositiveBoundary(result));
 for(const key of ['ok','closed'])assert.throws(()=>assertPositiveBoundary({...result,[key]:false}),/POSITIVE_REQUIRED/);
 assert.throws(()=>assertPositiveBoundary({...result,calls:result.calls.slice(0,-1)}),/POSITIVE_REQUIRED/);
 for(const [key,value]of Object.entries({fixtureBytes:1,sourceSha256:'a'.repeat(64),nativeCommandCount:9,elapsedMs:15001,observedPeakRssBytes:201326593,scratchReservationBytes:67108865,normalizedBytes:3145729,thumbnailBytes:262145,normalizedSha256:'bad'}))assert.throws(()=>assertPositiveBoundary({...result,boundaryFacts:{...result.boundaryFacts,[key]:value}}),/POSITIVE_REQUIRED/);
});
test('portable members reject changed hashes and traversal; entry arguments cannot select fault modes',()=>{
 const {verifyMembers}=require('./unit-boundary.cjs'),{spawnSync}=require('node:child_process');const root=fs.mkdtempSync(path.join(os.tmpdir(),'boundary-pin-test-'));
 try{fs.writeFileSync(path.join(root,'fixed'),'fixed',{mode:0o444});const pin=hashFile(path.join(root,'fixed'));verifyMembers(root,{fixed:pin});assert.throws(()=>verifyMembers(root,{'../fixed':pin}),/COMPILED_PIN/);assert.throws(()=>verifyMembers(root,{fixed:'0'.repeat(64)}),/COMPILED_PIN/);}finally{fs.rmSync(root,{recursive:true,force:true});}
 const script=path.join(__dirname,'whole-video-job.node-spec.cjs');
 for(const args of [['--unknown'],['--prepare-unit-boundary'],['--unit-boundary-init','/tmp','whole-native-unknown','0'.repeat(64)],['--unit-boundary-init','/tmp','cdnn-phase30-video-1-1.service','bad']]){const r=spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:3000});assert.equal(r.status,1,r.stderr);assert.doesNotMatch(r.stdout,/"ok":true/);}
});
test('private unit roots require an actual owned directory with no group or other permissions',()=>{
 const {assertPrivateRoot}=require('./unit-boundary.cjs');
 const root={isDirectory:()=>true,uid:1000,mode:0o40700};
 assert.doesNotThrow(()=>assertPrivateRoot(root,1000));
 for(const bad of [{...root,isDirectory:()=>false},{...root,uid:1001},{...root,mode:0o40750},{...root,mode:0o40704}])assert.throws(()=>assertPrivateRoot(bad,1000),/OWN_ROOT/);
});
test('failure evidence preserves first error, bounded callbacks and only genuine recorded closure',()=>{
 const {unitFailure,assertPositiveBoundary}=require('./unit-boundary.cjs');
 const state={firstError:'PROCESSING_MEMORY_LIMIT',calls:['WORKER_BROKER','WORKER','BROKER_0','COMMAND_0'],originalClosed:false,startedAt:10};
 const row=unitFailure(Error('BOUNDARY_POSITIVE_REQUIRED'),state,'a'.repeat(64),30);
 assert.equal(row.error,'PROCESSING_MEMORY_LIMIT');assert.equal(row.ok,false);assert.equal(row.originalJobClosed,false);assert.equal(row.closed,false);assert.equal(row.elapsedMs,20);assert.deepEqual(row.calls,state.calls);assert.equal(row.fixtureManifestSha256,'a'.repeat(64));assert.throws(()=>assertPositiveBoundary(row),/POSITIVE_REQUIRED/);
 const closed=unitFailure(Error('RESULT_IDENTITY'),{...state,originalClosed:true},'a'.repeat(64),30);assert.equal(closed.originalJobClosed,true);assert.equal(closed.ok,false);assert.throws(()=>assertPositiveBoundary(closed),/POSITIVE_REQUIRED/);
 const unsafe=unitFailure(Error('secret/path'),{calls:Array(40).fill('COMMAND_0').concat(['secret/path']),originalClosed:false},'bad',30);assert.equal(unsafe.error,'WHOLE_VIDEO_HARNESS');assert.equal(unsafe.calls.length,22);assert.equal('elapsedMs' in unsafe,false);assert.equal('fixtureManifestSha256' in unsafe,false);assert.ok(JSON.stringify(unsafe).length<2048);
});
test('standalone init preserves original run failure both after genuine closure and while closure remains unknown',async()=>{
 const vm=require('node:vm'),support=require('./unit-boundary.cjs'),root=path.resolve(os.tmpdir(),'unit-boundary-vm'),node=path.join(root,'runtime/node');
 const fixture={processors:'processors',members:{'runtime/node':'0'.repeat(64)},nodeSha256:'0'.repeat(64),workerFaults:{},nativePins:{},workerPin:'1'.repeat(64)},wire=Buffer.from(JSON.stringify(fixture)),pin=crypto.createHash('sha256').update(wire).digest('hex');
 for(const unknown of [false,true]){
  let options,timeout,row,exitCode;
  const job={prepare:(_input,opts)=>{options=opts;return{};},run:async()=>{await options.admitWorkerBroker();await options.admitWorker();await options.admitNativeBroker(null,{sequence:0},0);throw Error('PROCESSING_MEMORY_LIMIT');},observeOriginal:()=>unknown?new Promise(()=>{}):Promise.resolve({}),inspectClosure:()=> 'OWNED_JOB_CLOSED',hasUnsettled:()=>false};
  const fakeFs={realpathSync:file=>file,lstatSync:()=>({isDirectory:()=>true,uid:1000,mode:0o40700}),readFileSync:file=>file===path.join(root,'fixture.json')?wire:Buffer.from('input'),mkdtempSync:()=>path.join(root,'owned-case'),chmodSync:()=>{},readdirSync:()=>[]};
  const fakeProcess={argv:['node','harness','--unit-boundary-init',root,unit,pin],platform:'linux',execPath:node,getuid:()=>1000,stdout:{write:(line,callback)=>{row=JSON.parse(line);callback();}},exit:code=>{exitCode=code;}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'whole-video-job.node-spec.cjs'),'utf8'),{require:name=>{if(name==='node:fs')return fakeFs;if(name==='./unit-boundary.cjs')return{...support,verifyUnit:()=>{},verifyMembers:()=>{}};if(name.endsWith('whole-video-job.js'))return{createWholeVideoJob:()=>job};if(name.endsWith('controlled-video-worker-custody.js'))return{WHOLE_VIDEO_WORKER_GRAPH:[]};return require(name);},process:fakeProcess,Buffer,AbortController,performance,console,setTimeout:callback=>{timeout=callback;return 1;},clearTimeout:()=>{}});
  await new Promise(resolve=>setImmediate(resolve));
  if(unknown){assert.equal(row,undefined);timeout();}
  assert.equal(exitCode,1);assert.equal(row.ok,false);assert.equal(row.error,'PROCESSING_MEMORY_LIMIT');assert.equal(row.originalJobClosed,!unknown);assert.equal(row.closed,!unknown);assert.equal(row.fixtureManifestSha256,pin);assert.deepEqual(row.calls,['WORKER_BROKER','WORKER','BROKER_0']);assert.ok(Number.isFinite(row.elapsedMs));
 }
});
test('default test hook rejects non-Linux before accessing getuid',async()=>{
 const vm=require('node:vm');let beforeHook;
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'whole-video-job.node-spec.cjs'),'utf8'),{require:name=>name==='node:test'?{test:()=>{},before:callback=>{beforeHook=callback;},after:()=>{}}:require(name),process:{argv:['node','harness'],platform:'win32'},Buffer,console});
 await assert.rejects(beforeHook,/NOT_RUN_LINUX/);
});


test('approved software license filenames retain version dots and plus signs without traversal',()=>{
 const {verifyMembers}=require('./unit-boundary.cjs'),root=fs.mkdtempSync(path.join(os.tmpdir(),'unit-license-path-'));
 try{
  const members={};
  for(const name of ['processors/source/glibc/glibc_2.36-9+deb12u10.dsc','processors/source/time-1.9/LICENSE']){
   const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'approved source notice',{mode:0o444});members[name]=hashFile(file);
  }
  assert.doesNotThrow(()=>verifyMembers(root,members));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
