'use strict';
/* Actual original worker + ten sibling native custodians. Resource acceptance remains pending. */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const boundarySupport=require('./unit-boundary.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const env = Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const roles = Object.freeze([
  ['TIME_VERSION','PHASE30_BROKER_SHA256','timeBrokerSha256'],
  ['FFMPEG_VERSION','PHASE30_FFMPEG_VERSION_BROKER_SHA256','ffmpegVersionBrokerSha256'],
  ['FFPROBE_VERSION','PHASE30_FFPROBE_VERSION_BROKER_SHA256','ffprobeVersionBrokerSha256'],
  ['SOURCE_PROBE','PHASE30_SOURCE_PROBE_BROKER_SHA256','sourceProbeBrokerSha256'],
  ['SOURCE_DECODE','PHASE30_SOURCE_DECODE_BROKER_SHA256','sourceDecodeBrokerSha256'],
  ['NORMALIZE_VIDEO','PHASE30_NORMALIZE_VIDEO_BROKER_SHA256','normalizeBrokerSha256'],
  ['NORMALIZE_AUDIO','PHASE30_NORMALIZE_AUDIO_BROKER_SHA256','normalizeAudioBrokerSha256'],
  ['OUTPUT_PROBE','PHASE30_OUTPUT_PROBE_BROKER_SHA256','outputProbeBrokerSha256'],
  ['OUTPUT_DECODE','PHASE30_OUTPUT_DECODE_BROKER_SHA256','outputDecodeBrokerSha256'],
  ['THUMBNAIL','PHASE30_THUMBNAIL_BROKER_SHA256','thumbnailBrokerSha256'],
  ['THUMBNAIL_DECODE','PHASE30_THUMBNAIL_DECODE_BROKER_SHA256','thumbnailDecodeBrokerSha256'],
]);
const members = Object.freeze([
 'video-processing/controlled-video-processor.js','video-processing/whole-video-job.js','video-processing/whole-video-worker.js','video-processing/whole-video-worker-session.js','video-processing/whole-video-worker-protocol.js','video-processing/controlled-video-worker-custody.js',
 'video-processing/owned-preflight-scratch.js','video-processing/diagnostic-parent-profile.js','video-processing/job-archival-verification.js','video-processing/native-source-observer.js','video-processing/native-time-observer.js','video-processing/video-resource-observation.js','video-processing/native-time.js','video-processing/native-memory.js','video-processing/native-identity.js','video-processing/native-distribution.js','video-processing/probe.js','video-processing/time-version-admission.js','video-processing/video-command-admission.js',
 'video/mp4.js','video/binary.js','video/avc.js','video/aac.js','video/sample-tables.js','video/metadata.js','validation/metadata.js','validation/validation-error.js','validation/image.js','validation/jpeg.js','validation/png.js','validation/webp.js','validation/structure.js','processing/strip-image-metadata.js',
]);
const modes = Object.freeze(['whole-boundary','whole-profile','whole-profile-denied','whole-profile-late','adapter-sei','adapter-audio','adapter-denied-native','adapter-abort','adapter-source-mutation','adapter-native-unknown','adapter-worker-memory','adapter-worker-proc-failure','adapter-source-inode','whole-sei','whole-audio','whole-denied-native','whole-abort','whole-source-mutation','whole-native-unknown','whole-worker-memory','whole-worker-proc-failure','whole-source-inode']);
async function init(args,unitBoundary=false) {
  let finished=false;
  const unitEvidence={calls:[],originalClosed:false};
  const finish=(ok,value)=>{if(finished)return;finished=true;clearTimeout(timer);process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(ok?0:1));};
  const failure=error=>finish(false,unitBoundary?boundarySupport.unitFailure(error,unitEvidence,args[2]):{error:typeof error?.message==='string'&&/^[A-Z_]{1,80}$/.test(error.message)?error.message:'WHOLE_VIDEO_HARNESS'});
  const timer=setTimeout(()=>failure(Error(unitBoundary?'UNIT_BOUNDARY_TIMEOUT':'OWNED_NAMESPACE_TIMEOUT')),unitBoundary?55000:17000);
  try {
    const [root,hostNs,mode,pin]=unitBoundary?[args[0],null,'whole-boundary',args[2]]:args;
    if(unitBoundary){if(args.length!==3||!/^([a-f0-9]{64})$/.test(pin))throw Error('UNIT_BOUNDARY');boundarySupport.verifyUnit(args[1]);}
    if(!unitBoundary&&(args.length!==4||process.platform!=='linux'||process.getuid()!==0||process.pid!==1||!modes.includes(mode)||!/^pid:\[\d+\]$/.test(hostNs)||fs.readlinkSync('/proc/self/ns/pid')===hostNs))throw Error('NAMESPACE');
    if(fs.realpathSync(root)!==root||(!unitBoundary&&(path.dirname(root)!==fs.realpathSync(os.tmpdir())||!path.basename(root).startsWith('phase30-whole-video-'))))throw Error('OWN_ROOT');
    if(unitBoundary)boundarySupport.assertPrivateRoot(fs.lstatSync(root),process.getuid());
    const wire=fs.readFileSync(path.join(root,'fixture.json'));if(sha(wire)!==pin)throw Error('FIXTURE_PIN');const fixture=JSON.parse(wire);
    if(unitBoundary){if(fixture.processors!=='processors'||fs.realpathSync(process.execPath)!==path.join(root,'runtime/node')||fixture.nodeSha256!==fixture.members?.['runtime/node'])throw Error('PORTABLE_PIN');boundarySupport.verifyMembers(root,fixture.members);}
    else for(const [file,hash]of Object.entries(fixture.members)){const p=path.join(root,file);if(fs.realpathSync(p)!==p||sha(fs.readFileSync(p))!==hash||(fs.statSync(p).mode&0o222))throw Error('COMPILED_PIN');}
    // Each namespace case owns a distinct scratch root. An earlier UNKNOWN
    // deliberately retains its own directory and must not contaminate later cases.
    const scratchRoot=fs.mkdtempSync(path.join(root,'owned-job-'+mode+'-'));
    fs.chmodSync(scratchRoot,0o700);
    if(fs.realpathSync(scratchRoot)!==scratchRoot||path.dirname(scratchRoot)!==root)throw Error('OWNED_CASE_ROOT');
    const profileMode=mode.startsWith('whole-profile'),diagnostics=[];
    if(profileMode){process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';console.info=wire=>{const record=JSON.parse(wire);if(diagnostics.length>=40)throw Error('DIAGNOSTIC_BOUND');diagnostics.push(record);};}
    const adapterMode=mode.startsWith('adapter-'),caseMode=profileMode?(mode==='whole-profile'?'whole-sei':'whole-denied-native'):adapterMode?mode.replace('adapter-','whole-'):mode;
    if(caseMode==='whole-source-inode'){
      const promises=require('node:fs/promises'),originalOpen=promises.open;
      promises.open=async(file,flags,...rest)=>{
        if(typeof file==='string'&&path.basename(file)==='source.mp4'&&path.dirname(path.dirname(file))===scratchRoot&&flags===(fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)){
          fs.renameSync(file,file+'.original');fs.writeFileSync(file,fs.readFileSync(file+'.original'),{flag:'wx',mode:0o400});
        }
        return originalOpen(file,flags,...rest);
      };
    }
    const graph=path.join(root,'compiled'),{createWholeVideoJob}=require(path.join(graph,'video-processing/whole-video-job.js'));
    const {WHOLE_VIDEO_WORKER_GRAPH}=require(path.join(graph,'video-processing/controlled-video-worker-custody.js'));
    const controller=new AbortController(),calls=[],deadline=performance.now()+15000;
    if(unitBoundary)unitEvidence.calls=calls;
    const input=fs.readFileSync(path.join(root,caseMode==='whole-boundary'?'boundary.mp4':caseMode==='whole-audio'?'audio.mp4':'sei.mp4')),inputHash=sha(input);
    const workerFault=Object.hasOwn(fixture.workerFaults,caseMode);
    const startup={worker:{workerRoot:graph,brokerDirectory:path.join(root,workerFault?caseMode:'brokers'),temporaryRoot:scratchRoot,
      nodeSha256:fixture.nodeSha256,workerSha256:fixture.members['compiled/video-processing/whole-video-worker.js'],brokerSha256:workerFault?fixture.workerFaults[caseMode]:fixture.workerPin,
      graphSha256:Object.fromEntries(WHOLE_VIDEO_WORKER_GRAPH.map(file=>[file,fixture.members['compiled/'+file]]))},
      native:{processorsDirectory:unitBoundary?path.join(root,fixture.processors):fixture.processors,brokerDirectory:path.join(root,caseMode==='whole-native-unknown'?'unknown-brokers':'brokers'),...fixture.nativePins,
        ...(caseMode==='whole-native-unknown'?{sourceDecodeBrokerSha256:fixture.unknownPin}:{})}};
    const owner={},processor=adapterMode?new(require(path.join(graph,'video-processing/controlled-video-processor.js')).ControlledVideoProcessor)(startup):undefined;
    const manager=adapterMode?{prepare:(bytes,options)=>processor.prepareObserved(bytes,{filename:'source.mp4',mime:'video/mp4'},options),run:processor.runObserved.bind(processor),observeOriginal:processor.observeOriginal.bind(processor),inspectClosure:(handle,receipt)=>{if(processor.inspectClosure(handle,receipt)!=='OWNED_VIDEO_CLOSED')throw Error('ADAPTER_CLOSURE');return 'OWNED_JOB_CLOSED';},hasUnsettled:handle=>!processor.verifyObserved(handle,owner,'RETIREMENT')}:createWholeVideoJob(startup);
    const gate=async phase=>{calls.push(phase);return deadline;};
    if(unitBoundary)unitEvidence.startedAt=deadline-15000;
    const h=manager.prepare(input,{owner,signal:controller.signal,deadline,admitWorkerBroker:()=>gate('WORKER_BROKER'),admitWorker:()=>gate('WORKER'),
      admitNativeBroker:async(ticket,request,limit)=>{calls.push('BROKER_'+request.sequence);return limit;},
      admitNativeCommand:async(ticket,request,limit)=>{calls.push('COMMAND_'+request.sequence);if(mode==='whole-profile-late'&&request.sequence===8){const expired=performance.now()+20;await new Promise(resolve=>setTimeout(resolve,40));return expired;}if(caseMode==='whole-denied-native'&&request.sequence===8)throw Error('DENIED');if(caseMode==='whole-abort'&&request.sequence===4)controller.abort();return limit;}});
    if(caseMode==='whole-source-mutation')input.fill(0);
    const result=await manager.run(h).then(value=>({ok:true,value}),error=>{if(unitBoundary)unitEvidence.firstError=boundarySupport.errorCode(error);return {ok:false,error:error.message};});
    if(caseMode==='whole-native-unknown'){
      await new Promise(resolve=>setTimeout(resolve,40));
      if(result.ok||!manager.hasUnsettled(h)||!fs.readdirSync(scratchRoot).some(name=>name.startsWith('phase30-worker-')))throw Error('UNKNOWN_RELEASED');
      let busy=false;try{manager.prepare(input,{owner:{},signal:new AbortController().signal,deadline,admitWorkerBroker:()=>gate('REPLAY'),admitWorker:()=>gate('REPLAY'),admitNativeBroker:async()=>deadline,admitNativeCommand:async()=>deadline});}catch{busy=true;}
      if(!busy)throw Error('UNKNOWN_BUSY_RELEASED');
      return finish(true,{mode,ok:false,retained:true,calls,namespaceTeardown:true,resourceAcceptance:'PENDING'});
    }
    const receipt=await manager.observeOriginal(h);
    if(manager.inspectClosure(h,receipt)!=='OWNED_JOB_CLOSED'||manager.hasUnsettled(h))throw Error('ORIGINAL_JOB');
    if(unitBoundary)unitEvidence.originalClosed=true;
    if(result.ok){const r=result.value;
      if(adapterMode){if(!processor.verifyObserved(h,owner,'SUCCESS',r)||processor.verifyObserved({...h},owner,'SUCCESS',r)||processor.verifyObserved(h,{},'SUCCESS',r)||processor.verifyObserved(h,owner,'SUCCESS',{...r})||r.nativeRssObserved!==true||!(r.peakRssBytes>0&&r.peakRssBytes<=201326592)||calls.length!==22)throw Error('ADAPTER_RESULT_IDENTITY');let copied=false;try{processor.inspectClosure(h,{...receipt});}catch{copied=true;}if(!copied)throw Error('ADAPTER_COPIED_CLOSURE');r.thumbnail.fill(0);if(processor.verifyObserved(h,owner,'SUCCESS',r)||!processor.verifyObserved(h,owner,'RETIREMENT'))throw Error('ADAPTER_MUTATED_RESULT');}
      else{const proof=manager.inspectResult(h,receipt,r);if(r.sourceSha256!==inputHash||sha(r.normalized)!==r.normalizedSha256||sha(r.thumbnail)!==r.thumbnailSha256||r.resourceAcceptance!=='OBSERVED_LIMITS_VERIFIED'||!(r.observedPeakRssBytes>0&&r.observedPeakRssBytes<=201326592)||!(proof.scratchReservationBytes>0&&proof.scratchReservationBytes<=67108864)||calls.length!==22)throw Error('RESULT_IDENTITY');}
    }
    if(workerFault&&calls.some(call=>call.startsWith('BROKER_')))throw Error('DISPATCH_AFTER_WORKER_RESOURCE_FAILURE');
    if(caseMode==='whole-source-inode'&&calls.length)throw Error('DISPATCH_AFTER_SOURCE_REPLACEMENT');
    const scratch=fs.readdirSync(scratchRoot).filter(name=>name.startsWith('phase30-worker-'));if(scratch.length)throw Error('OWNED_SCRATCH_REMAINS');
    const boundaryFacts=caseMode==='whole-boundary'&&result.ok?{
      fixtureBytes:input.length,sourceSha256:inputHash,elapsedMs:performance.now()-(deadline-15000),
      nativeCommandCount:calls.filter(call=>call.startsWith('COMMAND_')).length,
      observedPeakRssBytes:result.value.observedPeakRssBytes,scratchReservationBytes:result.value.scratchReservationBytes,
      normalizedBytes:result.value.normalized.length,thumbnailBytes:result.value.thumbnail.length,
      normalizedSha256:result.value.normalizedSha256,thumbnailSha256:result.value.thumbnailSha256,
      scope:'OFFLINE_ORIGINAL_PROCESSOR_ONLY_NOT_HTTP_SQL_PROVIDER_OR_DEPLOYED_ACCEPTANCE'
    }:undefined;
    if(unitBoundary)boundarySupport.assertPositiveBoundary({ok:result.ok,calls,closed:true,resourceAcceptance:'PENDING',boundaryFacts});
    finish(true,{...(unitBoundary?{kind:'PHASE30_ORIGINAL_BOUNDARY_RESULT',originalJobClosed:true,fixtureManifestSha256:pin}:{}),mode,ok:result.ok,calls,closed:true,resourceAcceptance:'PENDING',...(profileMode?{diagnostics}:{}),...(boundaryFacts?{boundaryFacts}:{})});
  }catch(error){failure(error);}
}
async function prepareFixture(bundleDir) {
    if(process.platform!=='linux')throw Error('BUNDLE_LINUX');
    const assert=require('node:assert/strict');
    const processors=fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR),dist=path.resolve(__dirname,'../../dist/attachments');
    const {verifyPackage}=require('../package-phase30-native-broker.cjs'),{verifyWorkerPackage}=require('../package-phase30-worker-custodian.cjs');
    const artifacts=[],nativePins={};for(const[kind,key,field]of roles){assert.match(process.env[key]||'',/^[a-f0-9]{64}$/);const artifact=await verifyPackage(processors,process.env[key],kind);artifacts.push(artifact);nativePins[field]=process.env[key];}
    const worker=await verifyWorkerPackage(path.join(dist,'processors/worker'),process.env.PHASE30_WORKER_BROKER_SHA256);
    let root,hostNs,fixturePin;
    if(bundleDir){if(!path.isAbsolute(bundleDir)||path.resolve(bundleDir)!==bundleDir||fs.realpathSync(path.dirname(bundleDir))!==path.dirname(bundleDir))throw Error('BUNDLE_ROOT');fs.mkdirSync(bundleDir,{mode:0o700});root=bundleDir;}else root=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-whole-video-'));fs.chmodSync(root,0o700);hostNs=fs.readlinkSync('/proc/self/ns/pid');const sri={};
    function put(relative,bytes,mode=0o444){const p=path.join(root,relative);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes,{flag:'wx',mode});fs.chmodSync(p,mode);sri[relative]=sha(bytes);}
    for(const file of members)put('compiled/'+file,fs.readFileSync(path.join(dist,file)));
    put('harness.cjs',fs.readFileSync(__filename));
    put('unit-boundary.cjs',fs.readFileSync(path.join(__dirname,'unit-boundary.cjs')));
    for(const artifact of artifacts)put('brokers/'+path.basename(artifact.binaryPath),fs.readFileSync(artifact.binaryPath),0o555);
    if(!bundleDir)for(const artifact of artifacts)put('unknown-brokers/'+path.basename(artifact.binaryPath),fs.readFileSync(artifact.binaryPath),0o555);
    let unknownBytes;const workerFaults={};
    if(!bundleDir){
    const unknownPath=path.join(root,'unknown-source-decode');
    const compiled=spawnSync('/usr/bin/cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic','-DNATIVE_TIME_TEST_FORK_ACK_UNKNOWN',path.join(__dirname,'native-source-decode.c'),'-o',unknownPath],{env,shell:false,encoding:'utf8',timeout:10000,maxBuffer:16384,killSignal:'SIGKILL'});
    assert.equal(compiled.error,undefined);assert.equal(compiled.status,0,compiled.stderr);
    fs.unlinkSync(path.join(root,'unknown-brokers/native-source-decode-broker'));
    unknownBytes=fs.readFileSync(unknownPath);put('unknown-brokers/native-source-decode-broker',unknownBytes,0o555);fs.unlinkSync(unknownPath);

    for(const[mode,macro]of [['whole-worker-memory','WORKER_RESOURCE_TEST_EXCESS'],['whole-worker-proc-failure','WORKER_RESOURCE_TEST_PROC_FAILURE']]){
      const binary=path.join(root,'worker-fault-temp');
      const result=spawnSync('/usr/bin/cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic','-D'+macro,path.join(__dirname,'worker-custodian.c'),'-o',binary],{env,shell:false,encoding:'utf8',timeout:10000,maxBuffer:16384,killSignal:'SIGKILL'});
      assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);
      const bytes=fs.readFileSync(binary);put(mode+'/phase30-worker-custodian',bytes,0o555);workerFaults[mode]=sha(bytes);fs.unlinkSync(binary);
    }
    }
    put('brokers/phase30-worker-custodian',fs.readFileSync(worker.binaryPath),0o555);
    if(bundleDir){
      const state={bytes:0,files:0};boundarySupport.copyTree(processors,path.join(root,'processors'),'processors',sri,state);
      fs.mkdirSync(path.join(root,'runtime'),{mode:0o700});
      boundarySupport.copyTree(process.execPath,path.join(root,'runtime/node'),'runtime/node',sri,state);
      boundarySupport.copyTree(path.resolve(path.dirname(process.execPath),'../LICENSE'),path.join(root,'runtime/LICENSE'),'runtime/LICENSE',sri,state);
    }
    const sei=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../src/attachments/video-processing/fixtures/sei-fixture.json'))),audio=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../src/attachments/video-processing/fixtures/aac-dispatch-fixtures.json')));
    const seiBytes=Buffer.from(sei.base64,'base64'),audioBytes=Buffer.from(audio.cases.lc_positive.base64,'base64');
    assert.equal(sha(seiBytes),sei.sha256);assert.equal(sha(audioBytes),'90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43');
    if(!bundleDir){put('sei.mp4',seiBytes);put('audio.mp4',audioBytes);}
    const boundary=fs.readFileSync(path.resolve(__dirname,'../../src/attachments/runtime-probe/assets/boundary.mp4'));
    assert.equal(boundary.length,2918996);assert.equal(sha(boundary),'598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98');
    put('boundary.mp4',boundary);
    if(bundleDir)boundarySupport.verifyMembers(root,sri);
    const wire=Buffer.from(JSON.stringify({processors:bundleDir?'processors':processors,nativePins,workerFaults,...(!bundleDir?{unknownPin:sha(unknownBytes)}:{}),workerPin:process.env.PHASE30_WORKER_BROKER_SHA256,nodeSha256:bundleDir?sri['runtime/node']:sha(fs.readFileSync(process.execPath)),members:sri}));
    fs.writeFileSync(path.join(root,'fixture.json'),wire,{flag:'wx',mode:0o444});fixturePin=sha(wire);

    return {root,hostNs,fixturePin};
}
if(process.argv[2]==='--prepare-unit-boundary'){
  if(process.argv.length!==4){process.exitCode=1;console.error('BUNDLE_ARGUMENTS');}
  else void prepareFixture(process.argv[3]).then(({fixturePin})=>console.log(JSON.stringify({kind:'PHASE30_UNIT_BOUNDARY_BUNDLE',fixtureManifestSha256:fixturePin}))).catch(error=>{console.error(/^[A-Z_]{1,80}$/.test(error?.message)?error.message:'BUNDLE_PREPARATION_FAILED');process.exitCode=1;});
}else if(process.argv[2]==='--unit-boundary-init')void init(process.argv.slice(3),true);
else if(process.argv[2]==='--namespace-init')void init(process.argv.slice(3));
else if(process.argv.length>2){console.error('HARNESS_ARGUMENTS');process.exitCode=1;}else {
  const {test,before,after}=require('node:test'),assert=require('node:assert/strict');let root,hostNs,fixturePin,failed=false;
  before(async()=>{assert.equal(process.platform,'linux','NOT_RUN_LINUX: original whole worker/native custody requires Linux');assert.equal(process.getuid(),0,'Owned namespace containment requires root');({root,hostNs,fixturePin}=await prepareFixture());});
  for(const mode of modes)test('actual connected original whole video '+mode,()=>{
    const r=spawnSync('unshare',['--pid','--fork','--mount-proc','--kill-child=SIGKILL','--',process.execPath,path.join(root,'harness.cjs'),'--namespace-init',root,hostNs,mode,fixturePin],{env,shell:false,encoding:'utf8',timeout:19000,maxBuffer:32768,killSignal:'SIGKILL'});
    if(r.error||r.status!==0||r.signal||r.stderr)failed=true;
    assert.equal(r.error,undefined);assert.equal(r.status,0,r.stdout+' '+r.stderr);assert.equal(r.signal,null);assert.equal(r.stderr,'');assert.equal(r.stdout.trim().split('\n').length,1);
    const result=JSON.parse(r.stdout),caseMode=mode==='whole-profile'?'whole-sei':mode.startsWith('whole-profile-')?'whole-denied-native':mode.startsWith('adapter-')?mode.replace('adapter-','whole-'):mode;if(mode==='whole-boundary')console.log(JSON.stringify({kind:'PHASE30_ORIGINAL_BOUNDARY_RESULT',ok:result.ok,originalJobClosed:result.closed===true,nativeCallbacks:result.calls,...result.boundaryFacts,scope:'OFFLINE_ORIGINAL_PROCESSOR_ONLY_NOT_HTTP_SQL_PROVIDER_OR_DEPLOYED_ACCEPTANCE'}));assert.equal(result.ok,!['whole-denied-native','whole-abort','whole-native-unknown','whole-worker-memory','whole-worker-proc-failure','whole-source-inode'].includes(caseMode));
    if(mode==='whole-boundary'){
      boundarySupport.assertPositiveBoundary(result);
      const facts=result.boundaryFacts;assert.equal(facts.fixtureBytes,2918996);assert.equal(facts.sourceSha256,'598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98');
      assert.equal(facts.nativeCommandCount,10);assert.equal(result.closed,true);assert.equal(result.resourceAcceptance,'PENDING');
      assert.ok(Number.isFinite(facts.elapsedMs)&&facts.elapsedMs>0&&facts.elapsedMs<=15000);
      assert.ok(facts.observedPeakRssBytes>0&&facts.observedPeakRssBytes<=201326592);assert.ok(facts.scratchReservationBytes>0&&facts.scratchReservationBytes<=67108864);
      assert.ok(facts.normalizedBytes>0&&facts.normalizedBytes<=3145728);assert.ok(facts.thumbnailBytes>0&&facts.thumbnailBytes<=262144);
      for(const field of ['normalizedSha256','thumbnailSha256'])assert.match(facts[field],/^[a-f0-9]{64}$/);
    }
    if(mode.startsWith('whole-profile')){
      const profiles=result.diagnostics.filter(r=>r.kind==='DIAGNOSTIC_PARENT_OBSERVED_PREFLIGHT');
      const worker=profiles.filter(r=>r.role==='WHOLE_VIDEO_WORKER');assert.equal(worker.length,1);assert.equal(worker[0].outcome,'SOURCE_VALIDATED_ORIGINAL_RETAINED');assert.equal(worker[0].originalClosureObserved,false);
      const nativeRoles=['TIME_VERSION','FFMPEG_VERSION','FFPROBE_VERSION','SOURCE_PROBE','SOURCE_DECODE','NORMALIZE','OUTPUT_PROBE','OUTPUT_DECODE','THUMBNAIL','THUMBNAIL_DECODE'];
      const native=profiles.filter(r=>nativeRoles.includes(r.role));assert.equal(native.length,mode==='whole-profile'?10:9);assert.deepEqual(native.map(r=>r.role),nativeRoles.slice(0,native.length));
      const observations=profiles.filter(r=>['VIDEO_ADMISSION_CONSTRUCTION','VIDEO_JOB_STARTUP'].includes(r.role));
      assert.deepEqual(observations.map(r=>r.role),['VIDEO_ADMISSION_CONSTRUCTION','VIDEO_JOB_STARTUP']);
      const lazy=profiles.filter(r=>r.role==='VIDEO_LAZY_OBSERVER_CONSTRUCTION'),existing=profiles.filter(r=>r.role!=='VIDEO_LAZY_OBSERVER_CONSTRUCTION');
      // Retain the exact original worker/native/startup inventory; only four finite lazy slots can add records.
      assert.equal(existing.length,worker.length+native.length+observations.length);assert.equal(profiles.length,existing.length+lazy.length);
      assert.deepEqual(lazy.map(r=>r.construction.sequence),mode==='whole-profile'?[6,7,8,9]:[6,7,8]);
      for(const construction of lazy){
        const {kind,sequence}=construction.construction;
        assert.deepEqual(Object.keys(construction.construction).sort(),['kind','sequence']);assert.equal(kind,nativeRoles[sequence]);
        assert.equal(construction.outcome,'OBSERVATION_COMPLETE');assert.equal(construction.originalClosureObserved,false);assert.equal(construction.archiveObservation,'NOT_APPLICABLE');
        assert.deepEqual(construction.phases.map(p=>p.phase),['LAZY_FACTORY','INVOCATION_PREPARATION']);assert.equal(Object.hasOwn(construction,'gate'),false);
        assert.ok(profiles.indexOf(construction)>profiles.indexOf(native[sequence-1]));assert.ok(profiles.indexOf(construction)<profiles.indexOf(native[sequence]));
      }
      const expectedStartup={VIDEO_ADMISSION_CONSTRUCTION:['OPTIONS_AND_OBSERVER_LOAD','NORMALIZE_CONSTRUCTOR','TIME_VERSION_CONSTRUCTOR','FFMPEG_VERSION_CONSTRUCTOR','FFPROBE_VERSION_CONSTRUCTOR','SOURCE_PROBE_CONSTRUCTOR','SOURCE_DECODE_CONSTRUCTOR','BINDING_CONSTRUCTION'],VIDEO_JOB_STARTUP:['WORKER_PREPARE','WAIT_SOURCE_VALIDATED','SOURCE_RESOURCE_CHECKS','SOURCE_HASH','NATIVE_ADMISSION_CONSTRUCTION']};
      for(const observation of observations){assert.equal(observation.outcome,'OBSERVATION_COMPLETE');assert.equal(observation.originalClosureObserved,false);assert.equal(observation.archiveObservation,'NOT_APPLICABLE');assert.deepEqual(observation.phases.map(p=>p.phase),expectedStartup[observation.role]);assert.ok(profiles.indexOf(observation)<profiles.indexOf(native[0]));}
      native.forEach((r,i)=>{const failed=mode!=='whole-profile'&&i===8;assert.equal(r.outcome,failed?'FOREGROUND_FAILURE':'COMMAND_SUCCESS_ORIGINAL_CLOSED');assert.equal(r.originalClosureObserved,!failed);if(failed)assert.equal(r.phases.at(-1).phase,'COMMAND_ADMISSION');assert.equal(r.archiveObservation,i===0?'NOT_APPLICABLE':i===1?'VERIFIED_NOW':'REUSED');});
      for(const p of profiles){assert.equal(p.cpuScope,'API_PROCESS_DURING_PARENT_PHASE_NOT_CHILD_SQL_OR_EXCLUSIVE_TASK_CPU');assert.equal(p.timeBasis,'PARENT_WALL_NOT_ISOLATED_C_OR_SQL_CPU');assert.equal(p.scope,'OBSERVATION_ONLY_NOT_AUTHORIZATION_OR_JOB_ACCEPTANCE');assert.equal(p.phasesTruncated,false);assert.ok(p.phases.length>0&&p.phases.length<=16);assert.ok(Number.isSafeInteger(p.totalObservedMs)&&p.totalObservedMs>=0);for(const phase of p.phases){assert.ok(phase.cpuUsageMicros===null||(Object.keys(phase.cpuUsageMicros).sort().join(',')==='system,user'&&[phase.cpuUsageMicros.user,phase.cpuUsageMicros.system].every(n=>Number.isSafeInteger(n)&&n>=0)));assert.ok(Number.isSafeInteger(phase.observedMs)&&phase.observedMs>=0);assert.equal(phase.completed,p.outcome!=='FOREGROUND_FAILURE'||phase!==p.phases.at(-1));}}
      const terminals=result.diagnostics.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_WORKER_TERMINAL');assert.equal(terminals.length,1);const terminal=terminals[0];assert.equal(terminal.terminalStatus,'WORKER_CLOSED');assert.equal(terminal.originalClosureObserved,false);assert.equal(terminal.scope,'VALIDATED_C_TERMINAL_NOT_ORIGINAL_JOIN');assert.ok(Number.isSafeInteger(terminal.remainingOriginalBudgetMs));assert.ok(terminal.resourceSampleRecords>=0&&terminal.resourceSampleRecords<=128);if(mode==='whole-profile'){assert.equal(terminal.terminalOk,true);assert.equal(terminal.rootCode,0);assert.equal(terminal.rootSignal,0);}
      const baseline=result.diagnostics.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT');assert.equal(baseline.length,1);assert.equal(baseline[0].stage,'BEFORE_WORKER');
      const closed=result.diagnostics.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_COMMAND_CLOSED');assert.equal(closed.length,mode==='whole-profile'?10:8);for(const r of [...baseline,...closed]){assert.ok(Number.isSafeInteger(r.remainingOriginalBudgetMs));assert.ok(r.apiCurrentRssBytes>0);assert.ok(r.apiProcessLifetimeMaxRssBytes>0);assert.equal(r.apiResourceScope,'API_PARENT_SAMPLES_LIFETIME_MAX_NOT_PER_JOB_PEAK_OR_CONTAINER_USAGE');}
    }
    if(caseMode==='whole-native-unknown'){assert.equal(result.retained,true);assert.equal(result.namespaceTeardown,true);}else assert.equal(result.closed,true);
  });
  after(()=>{if(!root||failed)return;assert.equal(fs.realpathSync(root),root);assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(root).startsWith('phase30-whole-video-'));fs.rmSync(root,{recursive:true});});
}
