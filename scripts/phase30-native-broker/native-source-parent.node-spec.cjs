'use strict';
/* Genuine compiled parent + C + GNUtime + pinned FF. Namespace teardown is not quiet. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),childProcess=require('node:child_process');
const {spawnSync}=childProcess,sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const env=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const modes=Object.freeze(['probe','decode','five-sequence','denied','pending-gate','abort','late','unknown','bad-broker-pin','native-close-pending','captured-source']);
const faults=Object.freeze({abort:'NATIVE_TIME_TEST_HOLD_EXEC',late:'NATIVE_TIME_TEST_LATE_COMPLETION',unknown:'NATIVE_TIME_TEST_FORK_ACK_UNKNOWN'});
const members=Object.freeze(['video-processing/native-source-observer.js','video-processing/native-time-observer.js','video-processing/native-time.js','video-processing/native-memory.js','video-processing/native-identity.js','video-processing/native-distribution.js','video-processing/probe.js','video-processing/time-version-admission.js','video-processing/video-command-admission.js','video/mp4.js','video/binary.js','video/avc.js','video/aac.js','video/sample-tables.js','video/metadata.js','validation/metadata.js','validation/validation-error.js']);
async function namespaceInit(args){
 let done=false;const finish=(ok,value)=>{if(done)return;done=true;clearTimeout(watchdog);process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(ok?0:1));};
 const watchdog=setTimeout(()=>finish(false,{harnessError:'OWNED_NAMESPACE_TIMEOUT'}),14000);
 try{
  const [root,hostNs,mode,fixtureHash]=args;
  if(args.length!==4||process.platform!=='linux'||process.getuid()!==0||process.pid!==1||!modes.includes(mode)||!/^pid:\[\d+\]$/.test(hostNs)||fs.readlinkSync('/proc/self/ns/pid')===hostNs)throw Error('NAMESPACE');
  if(fs.realpathSync(root)!==root||path.dirname(root)!==fs.realpathSync(os.tmpdir())||!path.basename(root).startsWith('phase30-source-checks-'))throw Error('OWNED_ROOT');
  const wire=fs.readFileSync(path.join(root,'fixture.json'));if(sha(wire)!==fixtureHash)throw Error('FIXTURE_PIN');const fixture=JSON.parse(wire);
  const staged=fixture.members;if(Object.keys(staged).length!==members.length+2)throw Error('STAGED_MEMBERS');
  for(const file of [...members,'source.mp4','harness.cjs']){const relative=members.includes(file)?'compiled/'+file:file,p=path.join(root,relative);if(!Object.hasOwn(staged,relative)||fs.realpathSync(p)!==p||sha(fs.readFileSync(p))!==staged[relative])throw Error('STAGED_SOURCE_PIN');}
  const source=fs.readFileSync(path.join(root,'source.mp4'));if(source.length!==1790||sha(source)!=='90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43')throw Error('SOURCE_PIN');
  const moduleRoot=path.join(root,'compiled','video-processing');
  const native=require(path.join(moduleRoot,'native-source-observer.js'));
  childProcess.spawnSync=()=>{throw Error('FORBIDDEN_SYNC_NATIVE');};
  const abort=new AbortController(),deadline=performance.now()+(mode==='late'?500:12000),calls=[];
  let releaseGate,releaseClose,closeSeen=false,brokerClosed=false;
  const pending=new Promise(resolve=>{releaseGate=resolve;}),closePending=new Promise(resolve=>{releaseClose=resolve;});
  if(mode==='native-close-pending'){
   const promises=require('node:fs/promises'),open=promises.open,spawn=childProcess.spawn;
   promises.open=async(...values)=>{const handle=await open(...values);if(values[0]===path.join(fixture.processors,'bin','ffprobe')){const close=handle.close.bind(handle);handle.close=()=>{closeSeen=true;return closePending.then(()=>close());};}return handle;};
   childProcess.spawn=(...values)=>{const child=spawn(...values);if(values[0]==='/proc/self/fd/7')child.once('close',()=>{brokerClosed=true;});return child;};
  }
  const brokerDirectory=path.join(root,faults[mode]?mode:'brokers'),hash=fixture.brokers[faults[mode]?mode:mode==='decode'?'SOURCE_DECODE':'SOURCE_PROBE'];
  const fresh=(phase,ticket,request,limit)=>{
   calls.push({phase,kind:request?.kind,sequence:request?.sequence,nonce:request?.nonce,limit});
   if((mode==='denied'||mode==='native-close-pending')&&phase==='COMMAND')return Promise.reject(Error('DENIED'));
   if(mode==='pending-gate'&&phase==='COMMAND')return pending;
   return Promise.resolve(limit||deadline);
  };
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
   return finish(true,{mode,results,calls:calls.map(v=>({phase:v.phase,kind:v.kind,sequence:v.sequence})),unsupported,complete:true});
  }
  const factory=mode==='decode'?native.createSourceDecodeObserver:native.createSourceProbeObserver;
  const observer=factory({processorsDirectory:fixture.processors,brokerDirectory,source,sourceSha256:sha(source),brokerSha256:mode==='bad-broker-pin'?'0'.repeat(64):hash});
  if(mode==='captured-source')source.fill(0);
  const invocation=observer.prepare({signal:abort.signal,deadline,admitBroker:()=>fresh('BROKER'),admitCommand:()=>fresh('COMMAND')});
  let originalSettled=false;const original=observer.observeOriginal(invocation);void original.then(()=>{originalSettled=true;});
  const foreground=observer.run(invocation).then(value=>({ok:true,value}),error=>({ok:false,code:error.message}));
  const until=async predicate=>{const bound=performance.now()+3000;while(!predicate()){if(performance.now()>=bound)throw Error('STATE_TIMEOUT');await new Promise(resolve=>setTimeout(resolve,2));}};
  let retained=false;
  if(mode==='pending-gate'){await until(()=>calls.some(v=>v.phase==='COMMAND'));abort.abort();await foreground;await new Promise(resolve=>setTimeout(resolve,40));retained=!originalSettled&&observer.hasUnsettled(invocation);releaseGate(deadline);}
  if(mode==='abort'){await until(()=>observer.state(invocation)==='COMMAND_STARTED');abort.abort();}
  const result=await foreground;
  if(mode==='unknown'){await new Promise(resolve=>setTimeout(resolve,40));if(originalSettled||observer.state(invocation)!=='UNKNOWN'||!observer.hasUnsettled(invocation))throw Error('UNKNOWN_RELEASED');return finish(true,{mode,result,retained:true,namespaceTeardown:true});}
  if(mode==='late')retained=!originalSettled&&observer.hasUnsettled(invocation);
  if(mode==='native-close-pending'){await until(()=>brokerClosed&&closeSeen);retained=!originalSettled&&observer.hasUnsettled(invocation);releaseClose();}
  const receipt=await original,closure=observer.inspectClosure(invocation,receipt);
  finish(true,{mode,result,closure,retained,unsettled:observer.hasUnsettled(invocation),gateCalls:calls.length,brokerClosed});
 }catch(error){finish(false,{harnessError:typeof error?.message==='string'&&/^[A-Z_]{1,80}$/.test(error.message)?error.message:'SOURCE_PARENT_OBSERVER'});}
}
if(process.argv[2]==='--namespace-init')void namespaceInit(process.argv.slice(3));else{
 const{test,before,after}=require('node:test'),assert=require('node:assert/strict');let root,hostNs,fixtureHash,failed=false;
 before(async()=>{
  assert.equal(process.platform,'linux','NOT_RUN_LINUX: actual source observers require Linux');assert.equal(process.getuid(),0,'Owned namespace containment requires root');assert.ok(process.env.PHASE30_PROCESSOR_DIR);
  const processors=fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR),graph=path.resolve(__dirname,'../../dist/attachments');
  const roles=[['TIME_VERSION','PHASE30_BROKER_SHA256'],['FFMPEG_VERSION','PHASE30_FFMPEG_VERSION_BROKER_SHA256'],['FFPROBE_VERSION','PHASE30_FFPROBE_VERSION_BROKER_SHA256'],['SOURCE_PROBE','PHASE30_SOURCE_PROBE_BROKER_SHA256'],['SOURCE_DECODE','PHASE30_SOURCE_DECODE_BROKER_SHA256']];
  const packages={},pins={};for(const[kind,key]of roles){const pin=process.env[key];assert.match(pin||'',/^[a-f0-9]{64}$/);packages[kind]=await require('../package-phase30-native-broker.cjs').verifyPackage(processors,pin,kind);pins[kind]=pin;}
  root=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-source-checks-'));fs.chmodSync(root,0o755);hostNs=fs.readlinkSync('/proc/self/ns/pid');const sri={};
  for(const name of members){const target=path.join(root,'compiled',name);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o755});const bytes=fs.readFileSync(path.join(graph,name));fs.writeFileSync(target,bytes,{flag:'wx',mode:0o444});sri['compiled/'+name]=sha(bytes);}
  const script=fs.readFileSync(__filename);fs.writeFileSync(path.join(root,'harness.cjs'),script,{flag:'wx',mode:0o444});sri['harness.cjs']=sha(script);
  const source=Buffer.from(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../src/attachments/video-processing/fixtures/aac-dispatch-fixtures.json'))).cases.lc_positive.base64,'base64');assert.equal(source.length,1790);assert.equal(sha(source),'90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43');fs.writeFileSync(path.join(root,'source.mp4'),source,{flag:'wx',mode:0o444});sri['source.mp4']=sha(source);
  fs.mkdirSync(path.join(root,'brokers'),{mode:0o755});for(const artifact of Object.values(packages)){const dest=path.join(root,'brokers',path.basename(artifact.binaryPath));fs.copyFileSync(artifact.binaryPath,dest);fs.chmodSync(dest,0o555);assert.equal(sha(fs.readFileSync(dest)),artifact.brokerSha256);}
  for(const[mode,flag]of Object.entries(faults)){const dir=path.join(root,mode);fs.mkdirSync(dir,{mode:0o755});const out=path.join(dir,'native-source-probe-broker');const result=spawnSync('/usr/bin/cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic','-D'+flag,path.join(__dirname,'native-source-probe.c'),'-o',out],{env,shell:false,encoding:'utf8',timeout:10000,maxBuffer:16384,killSignal:'SIGKILL'});assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);fs.chmodSync(out,0o555);pins[mode]=sha(fs.readFileSync(out));}
  const bytes=Buffer.from(JSON.stringify({processors,brokers:pins,members:sri}));fs.writeFileSync(path.join(root,'fixture.json'),bytes,{flag:'wx',mode:0o444});fixtureHash=sha(bytes);
 });
 function run(mode){const r=spawnSync('unshare',['--pid','--fork','--mount-proc','--kill-child=SIGKILL','--',process.execPath,path.join(root,'harness.cjs'),'--namespace-init',root,hostNs,mode,fixtureHash],{env,shell:false,encoding:'utf8',timeout:16000,maxBuffer:32768,killSignal:'SIGKILL'});if(r.error||r.status!==0||r.signal||r.stderr)failed=true;assert.equal(r.error,undefined);assert.equal(r.status,0,r.stdout+' '+r.stderr);assert.equal(r.signal,null);assert.equal(r.stderr,'');assert.equal(r.stdout.trim().split('\n').length,1);return JSON.parse(r.stdout);}
 for(const mode of ['probe','decode','captured-source'])test('actual sealed GNUtime/native/source '+mode+' with positive original peak',()=>{const r=run(mode);assert.equal(r.result.ok,true);assert.equal(r.result.value.sourceSha256,'90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43');assert.ok(r.result.value.peakRssBytes>0);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);assert.equal(r.gateCalls,2);if(mode!=='decode')assert.ok(r.result.value.probe.width>0);else assert.equal(r.result.value.probe,null);});
 test('actual same finite protocol continues through SOURCE_PROBE3 and SOURCE_DECODE4 only',()=>{const r=run('five-sequence');assert.equal(r.complete,true);assert.equal(r.results.length,5);assert.equal(r.unsupported,true);});
 for(const mode of ['denied','bad-broker-pin'])test('actual source checks reject before native success: '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.closure,mode==='denied'?'NO_COMMAND_FORK':'NO_BROKER_DISPATCH');assert.equal(r.unsettled,false);assert.equal(r.gateCalls,mode==='denied'?2:0);});
 for(const mode of ['pending-gate','native-close-pending'])test('actual source original remains owned while '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.retained,true);assert.equal(r.closure,'NO_COMMAND_FORK');assert.equal(r.unsettled,false);if(mode==='native-close-pending')assert.equal(r.brokerClosed,true);});
 for(const mode of ['abort','late'])test('actual source foreground failure cannot upgrade after '+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.closure,'COMMAND_CLOSED');assert.equal(r.unsettled,false);if(mode==='late')assert.equal(r.retained,true);});
 test('actual source UNKNOWN retains original custodian until independent namespace containment',()=>{const r=run('unknown');assert.equal(r.result.ok,false);assert.equal(r.retained,true);assert.equal(r.namespaceTeardown,true);});
 after(()=>{if(!root||failed)return;assert.equal(fs.realpathSync(root),root);assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(root).startsWith('phase30-source-checks-'));fs.rmSync(root,{recursive:true});});
}
