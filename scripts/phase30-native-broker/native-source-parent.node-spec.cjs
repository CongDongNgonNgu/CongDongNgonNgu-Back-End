'use strict';
/* Genuine compiled parent + C + GNUtime + pinned FF. Namespace teardown is not quiet. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),childProcess=require('node:child_process');
const {spawnSync}=childProcess,sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const env=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const modes=Object.freeze(["ten-bad-thumbnail-pin","ten-wrong-thumbnail-role","ten-sei","ten-audio","thumbnail-metadata","thumbnail-edge","thumbnail-entropy","thumbnail-limit","thumbnail-unknown","thumbnail-no-eof","thumbnail-abort","thumbnail-late","ten-denied-thumbnail","ten-denied-thumbnail-decode","thumbnail-close-pending","thumbnail-close-expired","thumbnail-read-pending",'resource-zero','resource-duplicate','probe','decode','five-sequence','denied','pending-gate','abort','late','unknown','bad-broker-pin','native-close-pending','captured-source','normalized-sei','normalized-audio','normalize-denied','normalize-abort','normalize-late','normalize-unknown','normalize-limit','normalized-no-eof','normalized-close-pending','normalized-close-expired','eight-denied-output-probe','eight-denied-output-decode']);
const faults=Object.freeze({'resource-zero':'NATIVE_RESOURCE_TEST_ZERO_ROOT','resource-duplicate':'NATIVE_RESOURCE_TEST_DUPLICATE','thumbnail-metadata':'NATIVE_THUMBNAIL_TEST_METADATA','thumbnail-edge':'NATIVE_THUMBNAIL_TEST_EDGE','thumbnail-entropy':'NATIVE_THUMBNAIL_TEST_ENTROPY','thumbnail-limit':'NATIVE_NORMALIZE_TEST_OUTPUT_LIMIT','thumbnail-unknown':'NATIVE_TIME_TEST_FORK_ACK_UNKNOWN','thumbnail-no-eof':'NATIVE_NORMALIZE_TEST_OUTPUT_NO_EOF','thumbnail-abort':'NATIVE_TIME_TEST_HOLD_EXEC','thumbnail-late':'NATIVE_TIME_TEST_LATE_COMPLETION',abort:'NATIVE_TIME_TEST_HOLD_EXEC',late:'NATIVE_TIME_TEST_LATE_COMPLETION',unknown:'NATIVE_TIME_TEST_FORK_ACK_UNKNOWN','normalize-abort':'NATIVE_TIME_TEST_HOLD_EXEC','normalize-late':'NATIVE_TIME_TEST_LATE_COMPLETION','normalize-unknown':'NATIVE_TIME_TEST_FORK_ACK_UNKNOWN','normalize-limit':'NATIVE_NORMALIZE_TEST_OUTPUT_LIMIT','normalized-no-eof':'NATIVE_NORMALIZE_TEST_OUTPUT_NO_EOF'});
const members=Object.freeze(['video-processing/native-source-observer.js','video-processing/video-resource-observation.js','video-processing/native-time-observer.js','video-processing/native-time.js','video-processing/native-memory.js','video-processing/native-identity.js','video-processing/native-distribution.js','video-processing/probe.js','video-processing/time-version-admission.js','video-processing/video-command-admission.js','video/mp4.js','video/binary.js','video/avc.js','video/aac.js','video/sample-tables.js','video/metadata.js','validation/metadata.js','validation/validation-error.js','validation/image.js','validation/jpeg.js','validation/png.js','validation/webp.js','validation/structure.js','processing/strip-image-metadata.js']);
async function namespaceInit(args){
 let done=false;const finish=(ok,value)=>{if(done)return;done=true;clearTimeout(watchdog);process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(ok?0:1));};
 const watchdog=setTimeout(()=>finish(false,{harnessError:'OWNED_NAMESPACE_TIMEOUT'}),14000);
 try{
  const [root,hostNs,mode,fixtureHash]=args;
  if(args.length!==4||process.platform!=='linux'||process.getuid()!==0||process.pid!==1||!modes.includes(mode)||!/^pid:\[\d+\]$/.test(hostNs)||fs.readlinkSync('/proc/self/ns/pid')===hostNs)throw Error('NAMESPACE');
  if(fs.realpathSync(root)!==root||path.dirname(root)!==fs.realpathSync(os.tmpdir())||!path.basename(root).startsWith('phase30-source-checks-'))throw Error('OWNED_ROOT');
  const wire=fs.readFileSync(path.join(root,'fixture.json'));if(sha(wire)!==fixtureHash)throw Error('FIXTURE_PIN');const fixture=JSON.parse(wire);
  const staged=fixture.members;if(Object.keys(staged).length!==members.length+4)throw Error('STAGED_MEMBERS');
  for(const file of [...members,'source.mp4','source-sei.mp4','harness.cjs','original-read-barrier.cjs']){const relative=members.includes(file)?'compiled/'+file:file,p=path.join(root,relative);if(!Object.hasOwn(staged,relative)||fs.realpathSync(p)!==p||sha(fs.readFileSync(p))!==staged[relative])throw Error('STAGED_SOURCE_PIN');}
  const {holdOriginalRead}=require(path.join(root,'original-read-barrier.cjs'));
  const ten=mode.startsWith('ten-')||mode.startsWith('thumbnail-'),sei=mode==='normalized-sei'||mode==='ten-sei',source=fs.readFileSync(path.join(root,sei?'source-sei.mp4':'source.mp4'));
  const expectedSourceHash=sei?'6524d5e7a6fd04edbde91adf027acd6cfd0e52b0954236fa5daa99bb49aa063d':'90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43';
  if(source.length!==(sei?1109:1790)||sha(source)!==expectedSourceHash)throw Error('SOURCE_PIN');
  const moduleRoot=path.join(root,'compiled','video-processing');
  const native=require(path.join(moduleRoot,'native-source-observer.js'));
  childProcess.spawnSync=()=>{throw Error('FORBIDDEN_SYNC_NATIVE');};
  const abort=new AbortController(),deadline=performance.now()+(mode==='late'||mode==='normalize-late'?500:12000),calls=[];
  let releaseGate,releaseClose,closeSeen=false,brokerClosed=false,nativeGateLimit;
  const pending=new Promise(resolve=>{releaseGate=resolve;}),closePending=new Promise(resolve=>{releaseClose=resolve;});
  if(mode==='normalized-close-pending'||mode==='normalized-close-expired') {
   const spawn=childProcess.spawn;
   childProcess.spawn=(...values)=>{const child=spawn(...values);if(values[0]==='/proc/self/fd/7'){
    child.once('exit',()=>{brokerClosed=true;});const output=child.stdio[13],emit=output.emit.bind(output);
    output.emit=(event,...args)=>{if(event==='close'){closeSeen=true;void closePending.then(()=>emit(event,...args));return true;}return emit(event,...args);};
   }return child;};
  }
  if(mode==='native-close-pending'){
   const promises=require('node:fs/promises'),open=promises.open,spawn=childProcess.spawn;
   promises.open=async(...values)=>{const handle=await open(...values);if(values[0]===path.join(fixture.processors,'bin','ffprobe')){const close=handle.close.bind(handle);handle.close=()=>{closeSeen=true;return closePending.then(()=>close());};}return handle;};
   childProcess.spawn=(...values)=>{const child=spawn(...values);if(values[0]==='/proc/self/fd/7')child.once('close',()=>{brokerClosed=true;});return child;};
  }
  const brokerDirectory=path.join(root,faults[mode]?mode:'brokers'),hash=fixture.brokers[faults[mode]?mode:mode==='decode'?'SOURCE_DECODE':'SOURCE_PROBE'];
  const fresh=(phase,ticket,request,limit)=>{
   calls.push({phase,kind:request?.kind,sequence:request?.sequence,nonce:request?.nonce,limit});
   if((mode==='denied'||mode==='normalize-denied'||mode==='native-close-pending')&&phase==='COMMAND')return Promise.reject(Error('DENIED'));
   if(mode==='pending-gate'&&phase==='COMMAND')return pending;
   if(mode==='normalized-close-expired'&&phase==='COMMAND'){nativeGateLimit=performance.now()+1000;return Promise.resolve(nativeGateLimit);}return Promise.resolve(limit||deadline);
  };
  if(ten||['normalized-sei','normalized-audio','eight-denied-output-probe','eight-denied-output-decode'].includes(mode)) {
   const {createVideoNormalizedChecksAdmission,createVideoNativeChecksAdmission}=require(path.join(moduleRoot,'time-version-admission.js')),channel={},p=fixture.brokers;
   let current,releaseOutput,readBarrier,pendingOutput=false,thumbExited=false,nativeLimit;const rawThumbnail=[];const gates=[];
   const outputWait=new Promise(resolve=>{releaseOutput=resolve;});
   if(mode==='thumbnail-metadata'||mode==='thumbnail-close-pending'||mode==='thumbnail-close-expired'||mode==='thumbnail-read-pending'){
    const spawn=childProcess.spawn;childProcess.spawn=(...values)=>{const child=spawn(...values);if(current?.request.kind==='THUMBNAIL'){
     child.once('exit',()=>{thumbExited=true;});const port=child.stdio[13],emit=port.emit.bind(port);if(mode==='thumbnail-metadata')port.on('data',chunk=>rawThumbnail.push(Buffer.from(chunk)));
     if(mode==='thumbnail-read-pending')readBarrier=holdOriginalRead(port);
     else port.emit=(event,...args)=>{if(mode!=='thumbnail-metadata'&&event==='close'){pendingOutput=true;void outputWait.then(()=>emit(event,...args));return true;}return emit(event,...args);};
    }return child;};
   }
   const gate=(phase,ticket,request,limit)=>{if(!current||current.ticket!==ticket||current.request!==request||limit>deadline||limit<=performance.now())throw Error('NORMALIZED_GATE_IDENTITY');gates.push({phase,kind:request.kind,sequence:request.sequence,nonce:request.nonce,limit});if(phase==='COMMAND'&&(mode==='eight-denied-output-probe'&&request.kind==='OUTPUT_PROBE'||mode==='eight-denied-output-decode'&&request.kind==='OUTPUT_DECODE'))throw Error('DENIED');if(phase==='COMMAND'&&(mode==='ten-denied-thumbnail'&&request.kind==='THUMBNAIL'||mode==='ten-denied-thumbnail-decode'&&request.kind==='THUMBNAIL_DECODE'))throw Error('DENIED');if(phase==='COMMAND'&&request.kind==='THUMBNAIL'&&(mode==='thumbnail-close-expired'||mode==='thumbnail-late')){nativeLimit=performance.now()+500;return Promise.resolve(nativeLimit);}return Promise.resolve(limit);};
   const manager=(ten?createVideoNativeChecksAdmission:createVideoNormalizedChecksAdmission)({owner:{},channel,signal:abort.signal,deadline,configuration:{processorsDirectory:fixture.processors,brokerDirectory,source,sourceSha256:expectedSourceHash,timeBrokerSha256:p.TIME_VERSION,ffmpegVersionBrokerSha256:p.FFMPEG_VERSION,ffprobeVersionBrokerSha256:p.FFPROBE_VERSION,sourceProbeBrokerSha256:p.SOURCE_PROBE,sourceDecodeBrokerSha256:p.SOURCE_DECODE,normalizeBrokerSha256:p.NORMALIZE_VIDEO,normalizeAudioBrokerSha256:p.NORMALIZE_AUDIO,outputProbeBrokerSha256:p.OUTPUT_PROBE,outputDecodeBrokerSha256:p.OUTPUT_DECODE,...(ten?{thumbnailBrokerSha256:mode==='ten-bad-thumbnail-pin'?'0'.repeat(64):mode==='ten-wrong-thumbnail-role'?p.SOURCE_PROBE:p[mode]||p.THUMBNAIL,thumbnailDecodeBrokerSha256:p.THUMBNAIL_DECODE}:{})},admitBroker:(ticket,request,limit)=>gate('BROKER',ticket,request,limit),admitCommand:(ticket,request,limit)=>gate('COMMAND',ticket,request,limit)});
   const kinds=['TIME_VERSION','FFMPEG_VERSION','FFPROBE_VERSION','SOURCE_PROBE','SOURCE_DECODE','NORMALIZE','OUTPUT_PROBE','OUTPUT_DECODE',...(ten?['THUMBNAIL','THUMBNAIL_DECODE']:[])],results=[];
   let normalizedHash,thumbnailHash,publicMutationIgnored=false,metadataRemoved=false,retained=false;
   for(let sequence=0;sequence<kinds.length;sequence++) {
    const offer=manager.offerNextCommand();current=offer;if(offer.request.kind!==kinds[sequence]||offer.request.sequence!==sequence)throw Error('NORMALIZED_SEQUENCE');
    const original=manager.observeOriginal(offer.ticket);let originalDone=false;void original.then(()=>{originalDone=true;});await manager.request(channel,offer.request);let foregroundDone=false;const foreground=manager.result(offer.ticket).then(value=>({ok:true,value}),error=>({ok:false,code:error.message}));
    void foreground.then(()=>{foregroundDone=true;});
    const until=async predicate=>{const bound=performance.now()+3000;while(!predicate()){if(performance.now()>=bound)throw Error('THUMB_STATE_TIMEOUT');await new Promise(resolve=>setTimeout(resolve,2));}};
    if(sequence===8&&mode==='thumbnail-abort'){await until(()=>gates.some(v=>v.phase==='COMMAND'&&v.kind==='THUMBNAIL'));await new Promise(resolve=>setTimeout(resolve,30));abort.abort();}
    if(sequence===8&&mode.startsWith('thumbnail-close-')){await until(()=>thumbExited&&pendingOutput);await new Promise(resolve=>setTimeout(resolve,40));retained=!originalDone&&manager.hasUnsettled(offer.ticket);if(mode==='thumbnail-close-expired')await new Promise(resolve=>setTimeout(resolve,Math.max(1,nativeLimit-performance.now()+10)));releaseOutput();}
    if(sequence===8&&mode==='thumbnail-read-pending'){await until(()=>readBarrier?.pendingBytes>0&&thumbExited);await new Promise(resolve=>setTimeout(resolve,40));retained=!originalDone&&!foregroundDone&&manager.hasUnsettled(offer.ticket);readBarrier.release();}
    const result=await foreground;
    if(sequence===8&&(mode==='thumbnail-unknown'||mode==='thumbnail-no-eof')){await new Promise(resolve=>setTimeout(resolve,40));if(result.ok||originalDone||!manager.hasUnsettled(offer.ticket))throw Error('THUMB_UNKNOWN_RELEASED');return finish(true,{mode,retained:true,namespaceTeardown:true,forwardedDecode:gates.some(v=>v.kind==='THUMBNAIL_DECODE')});}
    const receipt=await original,closure=manager.inspectClosure(offer.ticket,receipt);
    if(manager.hasUnsettled(offer.ticket))throw Error('NORMALIZED_UNSETTLED');
    if(!result.ok){results.push({kind:kinds[sequence],ok:false,closure,code:result.code});break;}
    if(closure!=='COMMAND_CLOSED')throw Error('NORMALIZED_ORIGINAL_CLOSURE');
    if(sequence>2&&!(result.value.peakRssBytes>0))throw Error('NORMALIZED_METRIC');
    if(sequence===5){const value=result.value;if(!Buffer.isBuffer(value.normalized)||value.normalized.length!==value.normalizedBytes||value.normalizedBytes<1||value.normalizedBytes>3145728||sha(value.normalized)!==value.normalizedSha256||value.sourceSha256!==expectedSourceHash||value.structure.seiUnits!==0)throw Error('NORMALIZED_RESULT');normalizedHash=value.normalizedSha256;
     if(sei){for(const marker of ['TITLE','COMMENT','STREAM','SEI_ONLY'])if(!source.includes(Buffer.from('PHASE30_SYNTHETIC_'+marker))||value.normalized.includes(Buffer.from('PHASE30_SYNTHETIC_'+marker)))throw Error('NORMALIZED_METADATA');metadataRemoved=true;}
     if(mode==='normalized-audio'){value.normalized.fill(0);publicMutationIgnored=true;}
    }
    if(sequence>5&&sequence<9&&result.value.sourceSha256!==normalizedHash)throw Error('NORMALIZED_INPUT_IDENTITY');
    if(sequence===8){const value=result.value,{validateImageStructure}=require(path.join(root,'compiled/validation/image.js')),image=validateImageStructure(value.thumbnail,{filename:'thumb.jpg',mime:'image/jpeg'});if(image.metadataBytes||Math.max(image.width,image.height)>320||sha(value.thumbnail)!==value.thumbnailSha256||value.thumbnailBytes!==value.thumbnail.length||value.thumbnailBytes>262144)throw Error('THUMB_RESULT');thumbnailHash=value.thumbnailSha256;if(mode==='thumbnail-metadata'){const raw=Buffer.concat(rawThumbnail);if(!raw.includes(Buffer.from('PRIVAT'))||value.thumbnail.includes(Buffer.from('PRIVAT'))||sha(raw)===value.thumbnailSha256)throw Error('THUMB_PRIVATE_METADATA');}value.thumbnail.fill(0);publicMutationIgnored=true;}
    if(sequence===9&&result.value.sourceSha256!==thumbnailHash)throw Error('THUMB_POSTSTRIP_IDENTITY');
    results.push({kind:kinds[sequence],ok:true,closure,positivePeak:sequence>2?true:undefined});
   }
   let unsupported=false;try{manager.offerNextCommand();}catch{unsupported=true;}
   if(!unsupported)throw Error('THUMBNAIL_NOT_HELD');
   const complete=ten?manager.nativeChecksComplete:manager.normalizedChecksComplete;if(ten)return finish(true,{mode,results,complete,unsupported,retained,publicMutationIgnored,gates:gates.map(v=>({phase:v.phase,kind:v.kind,sequence:v.sequence})),state:manager.state,resources:manager.resourceSnapshot()});
   const denied=mode.startsWith('eight-denied-');if(denied?manager.normalizedChecksComplete||manager.state!=='SEALED_CLOSED':!manager.normalizedChecksComplete||manager.state!=='PROTOCOL_OPEN'||results.length!==8)throw Error('NORMALIZED_FORWARD_BOUNDARY');
   return finish(true,{mode,results,unsupported,complete:manager.normalizedChecksComplete,metadataRemoved,publicMutationIgnored,resources:manager.resourceSnapshot(),gates:gates.map(v=>({phase:v.phase,kind:v.kind,sequence:v.sequence}))});
  }
  if(mode==='five-sequence'){
   const {createVideoSourceChecksAdmission}=require(path.join(moduleRoot,'time-version-admission.js')),channel={};
   const p=fixture.brokers,manager=createVideoSourceChecksAdmission({owner:{},channel,signal:abort.signal,deadline,
    configuration:{processorsDirectory:fixture.processors,brokerDirectory,source,sourceSha256:sha(source),timeBrokerSha256:p.TIME_VERSION,ffmpegVersionBrokerSha256:p.FFMPEG_VERSION,ffprobeVersionBrokerSha256:p.FFPROBE_VERSION,sourceProbeBrokerSha256:p.SOURCE_PROBE,sourceDecodeBrokerSha256:p.SOURCE_DECODE},
    admitBroker:(ticket,request,limit)=>fresh('BROKER',ticket,request,limit),admitCommand:(ticket,request,limit)=>fresh('COMMAND',ticket,request,limit)});
   const results=[],kinds=['TIME_VERSION','FFMPEG_VERSION','FFPROBE_VERSION','SOURCE_PROBE','SOURCE_DECODE'];
   for(let sequence=0;sequence<5;sequence++){
    const offer=manager.offerNextCommand();if(offer.request.sequence!==sequence||offer.request.kind!==kinds[sequence])throw Error('OUTER_SEQUENCE');
    const original=manager.observeOriginal(offer.ticket);await manager.request(channel,offer.request);const result=await manager.result(offer.ticket),receipt=await original;
    if(manager.inspectClosure(offer.ticket,receipt)!=='COMMAND_CLOSED'||manager.hasUnsettled(offer.ticket))throw Error('ORIGINAL_SEQUENCE');
    if(sequence>2&&(!(result.peakRssBytes>0)||result.sourceSha256!==sha(source)))throw Error('ACTUAL_NATIVE_METRIC');
    results.push({kind:kinds[sequence],positivePeak:sequence>2?result.peakRssBytes>0:undefined});
   }
   let unsupported=false;try{manager.offerNextCommand();}catch{unsupported=true;}
   if(!unsupported||!manager.sourceChecksComplete||manager.state!=='PROTOCOL_OPEN'||calls.length!==10)throw Error('FINITE_CONTINUATION');
   for(let i=0;i<5;i++){const a=calls[i*2],b=calls[i*2+1];if(a.phase!=='BROKER'||b.phase!=='COMMAND'||a.kind!==kinds[i]||a.sequence!==i||a.nonce!==b.nonce||a.limit!==b.limit||a.limit>deadline)throw Error('BOUND_ORIGINAL_GATES');}
   return finish(true,{mode,results,calls:calls.map(v=>({phase:v.phase,kind:v.kind,sequence:v.sequence})),unsupported,complete:true,resources:manager.resourceSnapshot()});
  }
  const normalizeMode=mode.startsWith('normalize-')||mode==='normalized-no-eof'||mode==='normalized-close-pending'||mode==='normalized-close-expired';
  const factory=mode==='decode'?native.createSourceDecodeObserver:native.createSourceProbeObserver;
  const observer=normalizeMode?native.createNormalizeObserver({processorsDirectory:fixture.processors,brokerDirectory,source,sourceSha256:expectedSourceHash,normalizeBrokerSha256:fixture.brokers.NORMALIZE_VIDEO,normalizeAudioBrokerSha256:faults[mode]?fixture.brokers[mode]:fixture.brokers.NORMALIZE_AUDIO}):factory({processorsDirectory:fixture.processors,brokerDirectory,source,sourceSha256:sha(source),brokerSha256:mode==='bad-broker-pin'?'0'.repeat(64):hash});
  if(mode==='captured-source')source.fill(0);
  const invocation=observer.prepare({signal:abort.signal,deadline,admitBroker:()=>fresh('BROKER'),admitCommand:()=>fresh('COMMAND')});
  let originalSettled=false;const original=observer.observeOriginal(invocation);void original.then(()=>{originalSettled=true;});
  const foreground=observer.run(invocation).then(value=>({ok:true,value}),error=>({ok:false,code:error.message}));
  const until=async predicate=>{const bound=performance.now()+3000;while(!predicate()){if(performance.now()>=bound)throw Error('STATE_TIMEOUT');await new Promise(resolve=>setTimeout(resolve,2));}};
  let retained=false;
  if(mode==='pending-gate'){await until(()=>calls.some(v=>v.phase==='COMMAND'));abort.abort();await foreground;await new Promise(resolve=>setTimeout(resolve,40));retained=!originalSettled&&observer.hasUnsettled(invocation);releaseGate(deadline);}
  if(mode==='abort'||mode==='normalize-abort'){await until(()=>observer.state(invocation)==='COMMAND_STARTED');abort.abort();}
  if(mode==='normalized-close-pending'||mode==='normalized-close-expired'){await until(()=>brokerClosed&&closeSeen);await new Promise(resolve=>setTimeout(resolve,40));retained=!originalSettled&&observer.hasUnsettled(invocation);if(mode==='normalized-close-expired')await new Promise(resolve=>setTimeout(resolve,Math.max(1,nativeGateLimit-performance.now()+10)));releaseClose();}
  const result=await foreground;
  if(mode==='resource-duplicate'||mode==='unknown'||mode==='normalize-unknown'||mode==='normalized-no-eof'){await new Promise(resolve=>setTimeout(resolve,40));if(originalSettled||observer.state(invocation)!=='UNKNOWN'||!observer.hasUnsettled(invocation))throw Error('UNKNOWN_RELEASED');return finish(true,{mode,result,retained:true,namespaceTeardown:true});}
  if(mode==='late'||mode==='normalize-late')retained=!originalSettled&&observer.hasUnsettled(invocation);
  if(mode==='native-close-pending'){await until(()=>brokerClosed&&closeSeen);retained=!originalSettled&&observer.hasUnsettled(invocation);releaseClose();}
  const receipt=await original,closure=observer.inspectClosure(invocation,receipt);
  let resources;if(result.ok){resources=observer.resourceObservation(invocation,receipt);if(resources.selfPeakBytes<1||resources.rootPeakBytes<1)throw Error('RESOURCE_POSITIVE');let copied=false;try{observer.resourceObservation(invocation,{...receipt});}catch{copied=true;}if(!copied)throw Error('RESOURCE_RECEIPT_COPY');}
  finish(true,{mode,result,closure,resources,retained,unsettled:observer.hasUnsettled(invocation),gateCalls:calls.length,brokerClosed});
 }catch(error){finish(false,{harnessError:typeof error?.message==='string'&&/^[A-Z_]{1,80}$/.test(error.message)?error.message:'SOURCE_PARENT_OBSERVER'});}
}
if(process.argv[2]==='--namespace-init')void namespaceInit(process.argv.slice(3));else{
 const{test,before,after}=require('node:test'),assert=require('node:assert/strict');let root,hostNs,fixtureHash,failed=false;
 before(async()=>{
  assert.equal(process.platform,'linux','NOT_RUN_LINUX: actual source observers require Linux');assert.equal(process.getuid(),0,'Owned namespace containment requires root');assert.ok(process.env.PHASE30_PROCESSOR_DIR);
  const processors=fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR),graph=path.resolve(__dirname,'../../dist/attachments');
  const roles=[['TIME_VERSION','PHASE30_BROKER_SHA256'],['FFMPEG_VERSION','PHASE30_FFMPEG_VERSION_BROKER_SHA256'],['FFPROBE_VERSION','PHASE30_FFPROBE_VERSION_BROKER_SHA256'],['SOURCE_PROBE','PHASE30_SOURCE_PROBE_BROKER_SHA256'],['SOURCE_DECODE','PHASE30_SOURCE_DECODE_BROKER_SHA256'],['NORMALIZE_VIDEO','PHASE30_NORMALIZE_VIDEO_BROKER_SHA256'],['NORMALIZE_AUDIO','PHASE30_NORMALIZE_AUDIO_BROKER_SHA256'],['OUTPUT_PROBE','PHASE30_OUTPUT_PROBE_BROKER_SHA256'],['OUTPUT_DECODE','PHASE30_OUTPUT_DECODE_BROKER_SHA256'],['THUMBNAIL','PHASE30_THUMBNAIL_BROKER_SHA256'],['THUMBNAIL_DECODE','PHASE30_THUMBNAIL_DECODE_BROKER_SHA256']];
  const packages={},pins={};for(const[kind,key]of roles){const pin=process.env[key];assert.match(pin||'',/^[a-f0-9]{64}$/);packages[kind]=await require('../package-phase30-native-broker.cjs').verifyPackage(processors,pin,kind);pins[kind]=pin;}
  root=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-source-checks-'));fs.chmodSync(root,0o755);hostNs=fs.readlinkSync('/proc/self/ns/pid');const sri={};
  for(const name of members){const target=path.join(root,'compiled',name);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o755});const bytes=fs.readFileSync(path.join(graph,name));fs.writeFileSync(target,bytes,{flag:'wx',mode:0o444});sri['compiled/'+name]=sha(bytes);}
  const script=fs.readFileSync(__filename);fs.writeFileSync(path.join(root,'harness.cjs'),script,{flag:'wx',mode:0o444});sri['harness.cjs']=sha(script);const readBarrier=fs.readFileSync(path.join(__dirname,'original-read-barrier.cjs'));fs.writeFileSync(path.join(root,'original-read-barrier.cjs'),readBarrier,{flag:'wx',mode:0o444});sri['original-read-barrier.cjs']=sha(readBarrier);
  const source=Buffer.from(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../src/attachments/video-processing/fixtures/aac-dispatch-fixtures.json'))).cases.lc_positive.base64,'base64');assert.equal(source.length,1790);assert.equal(sha(source),'90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43');fs.writeFileSync(path.join(root,'source.mp4'),source,{flag:'wx',mode:0o444});sri['source.mp4']=sha(source);const raw=Buffer.from(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../src/attachments/video-processing/fixtures/sei-fixture.json'))).base64,'base64'),sei=Buffer.concat([raw.subarray(0,958),raw.subarray(1031,1082),raw.subarray(958,1031),raw.subarray(1082)]);assert.equal(sha(sei),'6524d5e7a6fd04edbde91adf027acd6cfd0e52b0954236fa5daa99bb49aa063d');fs.writeFileSync(path.join(root,'source-sei.mp4'),sei,{flag:'wx',mode:0o444});sri['source-sei.mp4']=sha(sei);
  fs.mkdirSync(path.join(root,'brokers'),{mode:0o755});for(const artifact of Object.values(packages)){const dest=path.join(root,'brokers',path.basename(artifact.binaryPath));fs.copyFileSync(artifact.binaryPath,dest);fs.chmodSync(dest,0o555);assert.equal(sha(fs.readFileSync(dest)),artifact.brokerSha256);}
  for(const[mode,flag]of Object.entries(faults)){const dir=path.join(root,mode);fs.mkdirSync(dir,{mode:0o755});const normal=mode.startsWith('normalize-')||mode==='normalized-no-eof';const thumb=mode.startsWith('thumbnail-');if(thumb)for(const artifact of Object.values(packages)){const target=path.join(dir,path.basename(artifact.binaryPath));fs.copyFileSync(artifact.binaryPath,target);fs.chmodSync(target,0o555);}const out=path.join(dir,thumb?'native-thumbnail-broker':normal?'native-normalize-audio-broker':'native-source-probe-broker');if(thumb){fs.chmodSync(out,0o700);fs.unlinkSync(out);}const result=spawnSync('/usr/bin/cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic','-D'+flag,path.join(__dirname,thumb?'native-thumbnail.c':normal?'native-normalize-audio.c':'native-source-probe.c'),'-o',out],{env,shell:false,encoding:'utf8',timeout:10000,maxBuffer:16384,killSignal:'SIGKILL'});assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);fs.chmodSync(out,0o555);pins[mode]=sha(fs.readFileSync(out));}
  const bytes=Buffer.from(JSON.stringify({processors,brokers:pins,members:sri}));fs.writeFileSync(path.join(root,'fixture.json'),bytes,{flag:'wx',mode:0o444});fixtureHash=sha(bytes);
 });
 function run(mode){const r=spawnSync('unshare',['--pid','--fork','--mount-proc','--kill-child=SIGKILL','--',process.execPath,path.join(root,'harness.cjs'),'--namespace-init',root,hostNs,mode,fixtureHash],{env,shell:false,encoding:'utf8',timeout:16000,maxBuffer:32768,killSignal:'SIGKILL'});if(r.error||r.status!==0||r.signal||r.stderr)failed=true;assert.equal(r.error,undefined);assert.equal(r.status,0,r.stdout+' '+r.stderr);assert.equal(r.signal,null);assert.equal(r.stderr,'');assert.equal(r.stdout.trim().split('\n').length,1);return JSON.parse(r.stdout);}
 for(const mode of ['probe','decode','captured-source'])test('actual sealed GNUtime/native/source '+mode+' with positive original peak',()=>{const r=run(mode);assert.equal(r.result.ok,true);assert.equal(r.result.value.sourceSha256,'90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43');assert.ok(r.result.value.peakRssBytes>0);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);assert.equal(r.gateCalls,2);if(mode!=='decode')assert.ok(r.result.value.probe.width>0);else assert.equal(r.result.value.probe,null);});
 test('actual same finite protocol continues through SOURCE_PROBE3 and SOURCE_DECODE4 only',()=>{const r=run('five-sequence');assert.equal(r.complete,true);assert.equal(r.results.length,5);assert.equal(r.unsupported,true);});
 for(const mode of ['denied','bad-broker-pin'])test('actual source checks reject before native success: '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.closure,mode==='denied'?'NO_COMMAND_FORK':'NO_BROKER_DISPATCH');assert.equal(r.unsettled,false);assert.equal(r.gateCalls,mode==='denied'?2:0);});
 for(const mode of ['pending-gate','native-close-pending'])test('actual source original remains owned while '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.retained,true);assert.equal(r.closure,'NO_COMMAND_FORK');assert.equal(r.unsettled,false);if(mode==='native-close-pending')assert.equal(r.brokerClosed,true);});
 for(const mode of ['abort','late'])test('actual source foreground failure cannot upgrade after '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);if(mode==='late')assert.equal(r.retained,true);});
 test('actual zero resource sample rejects success without erasing original command closure',()=>{const r=run('resource-zero');assert.equal(r.result.ok,false);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);});
 test('actual duplicate resource frame retains original uncertainty',()=>{const r=run('resource-duplicate');assert.equal(r.result.ok,false);assert.equal(r.retained,true);assert.equal(r.namespaceTeardown,true);});
 test('actual source UNKNOWN retains original custodian until independent namespace containment',()=>{const r=run('unknown');assert.equal(r.result.ok,false);assert.equal(r.retained,true);assert.equal(r.namespaceTeardown,true);});
 for(const mode of ['normalized-sei','normalized-audio'])test('actual eight-command normalized continuation: '+mode,()=>{const r=run(mode);assert.equal(r.complete,true);assert.equal(r.unsupported,true);assert.deepEqual(r.results.map(v=>v.kind),['TIME_VERSION','FFMPEG_VERSION','FFPROBE_VERSION','SOURCE_PROBE','SOURCE_DECODE','NORMALIZE','OUTPUT_PROBE','OUTPUT_DECODE']);assert.ok(r.results.every(v=>v.ok&&v.closure==='COMMAND_CLOSED'));assert.equal(r.gates.length,16);if(mode==='normalized-sei')assert.equal(r.metadataRemoved,true);else assert.equal(r.publicMutationIgnored,true);});
 for(const mode of ['eight-denied-output-probe','eight-denied-output-decode'])test('actual normalized output gate denial has no successor: '+mode,()=>{const r=run(mode);assert.equal(r.complete,false);assert.equal(r.unsupported,true);assert.equal(r.results.at(-1).ok,false);assert.equal(r.results.at(-1).closure,'NO_COMMAND_FORK');assert.equal(r.results.length,mode.endsWith('probe')?7:8);});
 for(const mode of ['normalize-denied','normalize-abort','normalize-late','normalize-limit'])test('actual normalize failure cannot forward bytes: '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.closure,mode==='normalize-denied'?'NO_COMMAND_FORK':'COMMAND_CLOSED');assert.equal(r.unsettled,false);if(mode==='normalize-late')assert.equal(r.retained,true);});
 for(const mode of ['normalize-unknown','normalized-no-eof'])test('actual normalized uncertainty retains original output custody: '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.retained,true);assert.equal(r.namespaceTeardown,true);});
 test('actual broker exit cannot complete before original normalized output close acknowledgement',()=>{const r=run('normalized-close-pending');assert.equal(r.result.ok,true);assert.equal(r.brokerClosed,true);assert.equal(r.retained,true);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);assert.ok(r.result.value.normalizedBytes>0);});
 test('actual original output close cannot restore success after its native gate expires',()=>{const r=run('normalized-close-expired');assert.equal(r.result.ok,false);assert.equal(r.brokerClosed,true);assert.equal(r.retained,true);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);});
 for(const mode of ['ten-sei','ten-audio','thumbnail-metadata','thumbnail-close-pending','thumbnail-read-pending'])test('actual full ten-command private thumbnail continuation: '+mode,()=>{const r=run(mode);assert.equal(r.complete,true,JSON.stringify(r.results));assert.equal(r.state,'PROTOCOL_COMPLETE');assert.equal(r.unsupported,true);assert.equal(r.results.length,10);assert.ok(r.results.every(v=>v.ok&&v.closure==='COMMAND_CLOSED'));assert.equal(r.publicMutationIgnored,true);assert.equal(r.gates.length,20);if(mode.includes('pending'))assert.equal(r.retained,true);});
 for(const mode of ['ten-bad-thumbnail-pin','ten-wrong-thumbnail-role','thumbnail-edge','thumbnail-entropy','thumbnail-limit','thumbnail-abort','thumbnail-late','thumbnail-close-expired','ten-denied-thumbnail','ten-denied-thumbnail-decode'])test('actual thumbnail failure has no forward grant: '+mode,()=>{const r=run(mode);assert.equal(r.complete,false);assert.equal(r.unsupported,true);assert.equal(r.results.at(-1).ok,false);assert.equal(r.results.length,mode==='ten-denied-thumbnail-decode'||mode==='thumbnail-entropy'?10:9);if(mode==='ten-bad-thumbnail-pin'||mode==='ten-wrong-thumbnail-role')assert.equal(r.results.at(-1).closure,'NO_BROKER_DISPATCH');if(mode.includes('denied'))assert.equal(r.results.at(-1).closure,'NO_COMMAND_FORK');});
 for(const mode of ['thumbnail-unknown','thumbnail-no-eof'])test('actual thumbnail UNKNOWN retains observer without command9: '+mode,()=>{const r=run(mode);assert.equal(r.retained,true);assert.equal(r.namespaceTeardown,true);assert.equal(r.forwardedDecode,false);});
 after(()=>{if(!root||failed)return;assert.equal(fs.realpathSync(root),root);assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(root).startsWith('phase30-source-checks-'));fs.rmSync(root,{recursive:true});});
}
