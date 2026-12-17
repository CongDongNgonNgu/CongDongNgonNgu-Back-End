'use strict';
/* Executable GNUtime prototype, not a VIDEO/runtime adapter. Linux runs are real or fail. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const PIN=Object.freeze({bytes:27384,sha256:'efc0d1112e36ec76c14bf7508e287935cf1631d9d0d91fb532802d07aef51cea'});
const modes=Object.freeze(['execution-cap','delayed-permit','version','gate-denied','mutated-input','short-input','extra-input','input-no-eof','abort-audit','audit-no-eof','missing-seal','fork-ack-unknown','expired-permit','late-permit','wrong-nonce','abort-after-fork','late-completion','seal-before-fork','unprivileged-version','leading-zero-permit','overflow-permit','trailing-permit','wrong-sequence']);
const flags=Object.freeze({'execution-cap':'NATIVE_TIME_TEST_HOLD_EXEC','audit-no-eof':'NATIVE_TIME_TEST_AUDIT_NO_EOF','missing-seal':'NATIVE_TIME_TEST_MISSING_SEAL','fork-ack-unknown':'NATIVE_TIME_TEST_FORK_ACK_UNKNOWN','abort-after-fork':'NATIVE_TIME_TEST_HOLD_EXEC','late-completion':'NATIVE_TIME_TEST_LATE_COMPLETION','seal-before-fork':'NATIVE_TIME_TEST_PREFORK_EOF_READY'});
const env=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
function challenge(value){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||Reflect.ownKeys(value).length!==9)throw Error('CHALLENGE');
 for(const key of ['kind','sequence','nonce','status','clockUs','guardUs','uid','gid','parentPid']){const d=Object.getOwnPropertyDescriptor(value,key);if(!d||!d.enumerable||!('value'in d))throw Error('CHALLENGE_DATA');}
 if(value.kind!=='TIME_VERSION'||value.sequence!==0||value.status!=='CHALLENGE'||!/^[a-f0-9]{64}$/.test(value.nonce)||!Number.isSafeInteger(value.clockUs)||!Number.isSafeInteger(value.guardUs)||value.clockUs<=0||value.guardUs<=value.clockUs)throw Error('CHALLENGE_VALUE');
 if(![value.uid,value.gid,value.parentPid].every(Number.isSafeInteger)||value.uid<0||value.gid<0||value.parentPid<1)throw Error('CHALLENGE_PROCESS');
 return Object.freeze({...value});
}
function mappedLimit(originalDeadline,p1,pNow,c){
 if(![originalDeadline,p1,pNow].every(x=>typeof x==='number'&&Number.isFinite(x))||pNow<p1)throw Error('CLOCK');
 if(pNow>=originalDeadline)return 1;
 const original=Math.floor(c.clockUs+(originalDeadline-p1)*1000-2000);
 const limit=Math.min(c.guardUs,original);
 if(!Number.isSafeInteger(limit)||limit<=0)return 1;
 return limit;
}
function pinnedBytes(file){const info=fs.lstatSync(file);if(!info.isFile()||info.size!==PIN.bytes)throw Error('PIN_SIZE');const bytes=fs.readFileSync(file);if(hash(bytes)!==PIN.sha256||bytes.subarray(0,6).toString('hex')!=='7f454c460201'||bytes.readUInt16LE(16)!==3||bytes.readUInt16LE(18)!==62)throw Error('PIN_HASH_ELF');return bytes;}
function namespaceInit(args,supervisor=false){
 let finished=false;const finish=(ok,value)=>{if(finished)return;finished=true;clearTimeout(watchdog);process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(ok?0:1));};
 const watchdog=setTimeout(()=>finish(false,{harnessError:'OWNED_NAMESPACE_TIMEOUT'}),['input-no-eof','audit-no-eof'].includes(args[4])?18000:5000);
 try{
  const [binary,digest,root,hostNs,mode,timeFile]=args;
  if(args.length!==6||process.platform!=='linux'||process.getuid()!==0||(supervisor?(process.pid<=1||process.ppid!==1):process.pid!==1)||!modes.includes(mode)||!/^pid:\[\d+\]$/.test(hostNs)||fs.readlinkSync('/proc/self/ns/pid')===hostNs)throw Error('NAMESPACE');
  const directory=fs.realpathSync(root),executable=fs.realpathSync(binary);
  const expectedName=flags[mode]?'native-time-probe-'+mode:'native-time-probe';
  if(directory!==root||path.dirname(directory)!==fs.realpathSync(os.tmpdir())||!path.basename(directory).startsWith('phase30-time-observation-')||executable!==path.join(directory,expectedName)||!fs.lstatSync(executable).isFile()||!/^[a-f0-9]{64}$/.test(digest)||hash(fs.readFileSync(executable))!==digest)throw Error('BROKER_HASH');
  if(mode==='unprivileged-version'&&!supervisor){
   const observer=spawn(process.execPath,[__filename,'--observer-init',...args],{cwd:directory,env,shell:false,stdio:['ignore','pipe','pipe']});let result='',errors='';
   observer.on('error',()=>finish(false,{harnessError:'SUPERVISOR_SPAWN'}));observer.stdout.on('data',b=>{result+=b.toString('utf8');if(result.length>32768)finish(false,{harnessError:'SUPERVISOR_BOUND'});});observer.stderr.on('data',b=>{errors+=b.toString('utf8');if(errors.length>1024)finish(false,{harnessError:'SUPERVISOR_STDERR'});});
   observer.on('close',(code,signal)=>{try{if(code!==0||signal!==null||errors||result.trim().split('\n').length!==1)throw Error('SUPERVISOR');finish(true,JSON.parse(result));}catch{finish(false,{harnessError:'SUPERVISOR_RESULT'});}});return;
  }
  const original=pinnedBytes(timeFile),originalDeadline=performance.now()+(['expired-permit','late-permit'].includes(mode)?200:['execution-cap','delayed-permit'].includes(mode)?5000:800);
  const child=spawn(executable,[],{cwd:directory,env,shell:false,...(mode==='unprivileged-version'?{uid:65534,gid:65534}:{}),stdio:['pipe','pipe','pipe','pipe','pipe','pipe','pipe']});
  let frames='',total=0,diagnostic='',c,p1,auditEnd=false,auditHash=false,auditSize=0,started=false,resourceFrame,scratchFrame,terminal,nativeOutEnd=false,nativeErrEnd=false,nativeOut=Buffer.alloc(0),nativeErr=Buffer.alloc(0),gateCalls=0,permitSent=false,aborted=false,startedAt;
  const audit=crypto.createHash('sha256');
  const summary=()=>({nativeElapsedMs:startedAt===undefined?null:performance.now()-startedAt,scratch:scratchFrame,resources:resourceFrame,terminal,brokerUid:c?.uid,brokerGid:c?.gid,brokerParentPid:c?.parentPid,started,auditEnd,auditHash,auditSize,nativeOutEnd,nativeErrEnd,nativeOut:nativeOut.toString('utf8'),nativeErr:nativeErr.toString('utf8'),gateCalls,permitSent});
  function maybePermit(){
   if(!c||!scratchFrame||!auditEnd||permitSent||terminal||aborted)return;
   if(!auditHash||performance.now()>=originalDeadline){child.stdin.end();return;}
   gateCalls++; // Trusted synthetic fresh-gate boundary, NOT actual SQL/native authorization.
   if(mode==='gate-denied'){aborted=true;child.stdin.end();return;}
   const limit=mode==='expired-permit'?c.clockUs:mappedLimit(originalDeadline,p1,performance.now(),c);
   const nonce=mode==='wrong-nonce'?(c.nonce[0]==='a'?'b':'a')+c.nonce.slice(1):c.nonce;
   const deadline=mode==='leading-zero-permit'?'0'+limit:mode==='overflow-permit'?'9007199254740992':mode==='trailing-permit'?limit+' ':String(limit);
   const frame='PERMIT TIME_VERSION '+(mode==='wrong-sequence'?'1':'0')+' '+nonce+' '+deadline+'\n';
   permitSent=true;
   if(mode==='late-permit'||mode==='delayed-permit')setTimeout(()=>child.stdin.write(frame),mode==='late-permit'?250:1200);else if(mode==='seal-before-fork')child.stdin.end(frame);else child.stdin.write(frame);
  }
  child.on('error',()=>finish(false,{harnessError:'ORIGINAL_BROKER_SPAWN'}));
  for(const stream of [child.stdin,child.stdio[3]])stream.on('error',e=>{if(e.code!=='EPIPE')finish(false,{harnessError:'ORIGINAL_INPUT_PIPE'});});
  child.stderr.on('data',chunk=>{diagnostic+=chunk.toString('utf8');if(diagnostic.length>1024)finish(false,{harnessError:'BROKER_STDERR_BOUND'});});
  child.stdio[4].on('data',chunk=>{auditSize+=chunk.length;if(auditSize>PIN.bytes)return finish(false,{harnessError:'AUDIT_BOUND'});audit.update(chunk);if(mode==='abort-audit'){aborted=true;child.stdin.end();}});
  child.stdio[4].on('end',()=>{auditEnd=true;auditHash=auditSize===PIN.bytes&&audit.digest('hex')===PIN.sha256;maybePermit();});
  for(const [fd,isOut]of [[5,true],[6,false]]){
   child.stdio[fd].on('data',chunk=>{if(isOut)nativeOut=Buffer.concat([nativeOut,chunk]);else nativeErr=Buffer.concat([nativeErr,chunk]);if((isOut?nativeOut:nativeErr).length>8192)finish(false,{harnessError:'NATIVE_OUTPUT_BOUND'});});
   child.stdio[fd].on('end',()=>{if(isOut)nativeOutEnd=true;else nativeErrEnd=true;});
  }
  child.stdout.on('data',chunk=>{try{
   total+=chunk.length;if(total>4096)throw Error('BOUND');frames+=chunk.toString('ascii');let at;
   while((at=frames.indexOf('\n'))>=0){const line=frames.slice(0,at);frames=frames.slice(at+1);if(line.length>511)throw Error('FRAME');const value=JSON.parse(line);
    if(value.status==='CHALLENGE'){if(c)throw Error('DUP_CHALLENGE');p1=performance.now();c=challenge(value);if(c.uid!==(mode==='unprivileged-version'?65534:process.getuid())||c.gid!==(mode==='unprivileged-version'?65534:process.getgid())||c.parentPid!==process.pid)throw Error('BROKER_PROCESS_IDENTITY');maybePermit();continue;}
    if(c&&(value.kind!=='TIME_VERSION'||value.sequence!==0||value.nonce!==c.nonce))throw Error('IDENTITY');
    if(value.status==='SCRATCH'){if(!c||scratchFrame||permitSent||Reflect.ownKeys(value).length!==9||value.nativeBytes!==PIN.bytes||value.timeBytes!==0||value.sourceBytes!==0||value.outputCapBytes!==0||value.metricCapBytes!==0)throw Error('SCRATCH_FRAME');scratchFrame=value;maybePermit();continue;}
    if(value.status==='STARTED'){if(started||terminal||!permitSent)throw Error('STARTED');started=true;startedAt=performance.now();if(mode==='abort-after-fork'){aborted=true;child.stdin.end();}continue;}
    if(value.status==='RESOURCES'){if(resourceFrame||!started||terminal||Reflect.ownKeys(value).length!==8||![value.rootUserCpuMicros,value.rootSystemCpuMicros].every(n=>Number.isSafeInteger(n)&&n>=0)||!Number.isSafeInteger(value.rootUserCpuMicros+value.rootSystemCpuMicros)||!Number.isSafeInteger(value.selfPeakBytes)||value.selfPeakBytes<0||!Number.isSafeInteger(value.rootPeakBytes)||value.rootPeakBytes<0)throw Error('RESOURCE_FRAME');resourceFrame=value;continue;}
    if(terminal)throw Error('DUP_TERMINAL');terminal=value;
    if(value.status==='UNKNOWN')setTimeout(()=>{if(child.exitCode!==null||child.signalCode!==null)return finish(false,{harnessError:'UNKNOWN_ORIGINAL_EXITED'});finish(true,{...summary(),retainedOriginal:true,namespaceTeardown:true});},30);
    else if(!['NO_COMMAND_FORK','COMMAND_CLOSED'].includes(value.status))throw Error('STATUS');
   }if(frames.length>511)throw Error('PARTIAL');
  }catch{finish(false,{harnessError:'ORIGINAL_STATUS_PROTOCOL'});}});
  child.on('close',(code,signal)=>{if(terminal?.status==='UNKNOWN')return finish(false,{harnessError:'UNKNOWN_ORIGINAL_EXITED'});if(terminal?.status==='COMMAND_CLOSED'&&terminal.commandOk&&(!resourceFrame||resourceFrame.selfPeakBytes<1||resourceFrame.rootPeakBytes<1))return finish(false,{harnessError:'RESOURCE_POSITIVE'});if(code!==0||signal!==null||!terminal||diagnostic||frames||!nativeOutEnd||!nativeErrEnd)return finish(false,{harnessError:'ORIGINAL_BROKER_CLOSE'});finish(true,summary());});
  let input=Buffer.from(original);
  if(mode==='mutated-input')input[100]^=1;
  if(mode==='short-input')input=input.subarray(0,-1);
  if(mode==='extra-input')input=Buffer.concat([input,Buffer.from([0])]);
  if(mode==='input-no-eof')child.stdio[3].write(input);else child.stdio[3].end(input);
 }catch{finish(false,{harnessError:'NAMESPACE_INIT_OR_PIN'});}
}
if(process.argv[2]==='--namespace-init'||process.argv[2]==='--observer-init')namespaceInit(process.argv.slice(3),process.argv[2]==='--observer-init');else{
 const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
 if(process.argv.includes('--static-only')){
  const c=challenge({kind:'TIME_VERSION',sequence:0,nonce:'a'.repeat(64),status:'CHALLENGE',clockUs:1000000,guardUs:2000000,uid:0,gid:0,parentPid:1});
  test('conservative mapping subtracts original receipt/transit time and never raises the original guard',()=>{assert.equal(mappedLimit(100,10,10,c),1088000);assert.equal(mappedLimit(100,10,50,c),1088000);assert.ok(mappedLimit(10000,10,10,c)<=c.guardUs);});
  test('gate waiting consumes remaining time without changing the mapped absolute limit',()=>{for(const now of [10,50,90]){const limit=mappedLimit(100,10,now,c),nativeNow=c.clockUs+(now-10)*1000;assert.equal(limit,1088000);assert.ok(limit-nativeNow<=(100-now)*1000-2000);}assert.ok(mappedLimit(100,30,30,c)<mappedLimit(100,10,10,c));});
  test('expired original parent lifetime cannot create a renewed deadline',()=>assert.ok(mappedLimit(100,10,101,c)<c.clockUs));
  for(const v of [NaN,Infinity,'100'])test('mapping rejects '+v,()=>assert.throws(()=>mappedLimit(v,10,20,c)));
  test('challenge rejects accessors without reading them',()=>{let calls=0;const raw={...c};Object.defineProperty(raw,'clockUs',{enumerable:true,get(){calls++;return 1;}});assert.throws(()=>challenge(raw));assert.equal(calls,0);});
  test('source constant pin matches existing native-time policy',()=>{const source=fs.readFileSync(path.resolve(__dirname,'../../src/attachments/video-processing/native-time.ts'),'utf8');assert.ok(source.includes(PIN.sha256));assert.match(source,/bytes:\s*27384/);});
 }else{
  let root,binaries,timeFile,hostNs,cpuConverter;
  before(()=>{assert.equal(process.platform,'linux','NOT_RUN_LINUX: real Linux>=6.3 with executable memfd support required; Windows --static-only / node --check only');assert.equal(process.getuid(),0,'NOT_RUN_ROOT: launch whole harness root');assert.ok(process.env.PHASE30_PROCESSOR_DIR,'explicit PHASE30_PROCESSOR_DIR required');timeFile=path.join(fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR),'bin','time');pinnedBytes(timeFile);hostNs=fs.readlinkSync('/proc/self/ns/pid');root=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-time-observation-'));fs.chmodSync(root,0o755);binaries={};
   for(const mode of ['version',...Object.keys(flags)]){const name=flags[mode]?'native-time-probe-'+mode:'native-time-probe',file=path.join(root,name),args=['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic'];if(flags[mode])args.push('-D'+flags[mode]);args.push(path.join(__dirname,'native-time-probe.c'),'-o',file);const result=spawnSync('cc',args,{env,shell:false,encoding:'utf8',timeout:10000,maxBuffer:16384,killSignal:'SIGKILL'});assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);fs.chmodSync(file,0o755);binaries[mode]={file,digest:hash(fs.readFileSync(file))};}
  });
  before(()=>{cpuConverter=path.join(root,'resource-cpu-conversion');const r=spawnSync('cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic',path.join(__dirname,'resource-cpu-conversion.test.c'),'-o',cpuConverter],{env,shell:false,encoding:'utf8',timeout:10000,maxBuffer:16384,killSignal:'SIGKILL'});assert.equal(r.error,undefined);assert.equal(r.status,0,r.stderr);});
  test('pure C CPU conversion preserves zero, timeval precision and exact safe maximum',()=>{const r=spawnSync(cpuConverter,['valid'],{env,shell:false,encoding:'utf8',timeout:1000});assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');});
  for(const mode of ['negative-seconds','negative-microseconds','invalid-microseconds','seconds-overflow','conversion-overflow','sum-overflow'])test('pure C CPU conversion rejects '+mode,()=>{const r=spawnSync(cpuConverter,[mode],{env,shell:false,encoding:'utf8',timeout:1000});assert.equal(r.status,77);assert.equal(r.stderr,'RESOURCE_CPU_RANGE');});
  after(()=>{if(root){assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(root).startsWith('phase30-time-observation-'));fs.rmSync(root,{recursive:true,force:true});}});
  function run(mode){const binary=binaries[mode]??binaries.version;const r=spawnSync('unshare',['--pid','--fork','--mount-proc','--kill-child=SIGKILL','--',process.execPath,__filename,'--namespace-init',binary.file,binary.digest,root,hostNs,mode,timeFile],{env,shell:false,encoding:'utf8',timeout:['input-no-eof','audit-no-eof'].includes(mode)?22000:9000,maxBuffer:32768,killSignal:'SIGKILL'});assert.equal(r.error,undefined);assert.equal(r.status,0,r.stdout+' '+r.stderr);assert.equal(r.stderr,'');const rows=r.stdout.trim().split('\n');assert.equal(rows.length,1);return JSON.parse(rows[0]);}
  test('delayed delivery of an original permit can use preparation time without renewal',()=>{const r=run('delayed-permit');assert.equal(r.started,true);assert.equal(r.terminal.status,'COMMAND_CLOSED');assert.equal(r.terminal.commandOk,true);});
  test('broker independently caps held version execution to1s under a5s permit',()=>{const r=run('execution-cap');assert.equal(r.started,true);assert.equal(r.terminal.status,'COMMAND_CLOSED');assert.equal(r.terminal.commandOk,false);assert.equal(r.terminal.rootSignal,9);assert.ok(r.nativeElapsedMs>=700&&r.nativeElapsedMs<2000);});
  test('actual pinned native observer runs without root privileges',()=>{const r=run('unprivileged-version');assert.equal(r.brokerUid,65534);assert.equal(r.brokerGid,65534);assert.ok(r.brokerParentPid>1);assert.equal(r.terminal.status,'COMMAND_CLOSED');assert.equal(r.terminal.commandOk,true);assert.equal(r.started,true);assert.equal(r.auditHash,true);assert.match(r.nativeOut,/^time \(GNU Time\)/);});
  test('literal actual pinned GNUtime executes from the sealed audited descriptor and closes its original tree',()=>{const r=run('version');assert.equal(r.auditEnd,true);assert.equal(r.auditHash,true);assert.equal(r.auditSize,PIN.bytes);assert.equal(r.gateCalls,1);assert.equal(r.started,true);assert.equal(r.terminal.status,'COMMAND_CLOSED');assert.equal(r.terminal.commandOk,true);assert.equal(r.terminal.rootCode,0);assert.equal(r.terminal.rootSignal,0);assert.match(r.nativeOut,/^time \(GNU Time\)/);assert.equal(r.nativeErr,'');assert.equal(r.resources.nonce,r.terminal.nonce);assert.equal(r.resources.sequence,r.terminal.sequence);for(const key of ['rootUserCpuMicros','rootSystemCpuMicros'])assert.ok(Number.isSafeInteger(r.resources[key])&&r.resources[key]>=0);});
  for(const mode of ['gate-denied','mutated-input','abort-audit','expired-permit','late-permit','seal-before-fork'])test('denies actual native fork for '+mode,()=>{const r=run(mode);assert.equal(r.terminal.status,'NO_COMMAND_FORK');assert.equal(r.started,false);assert.equal(r.nativeOut,'');assert.equal(r.nativeErr,'');assert.equal(r.terminal.forked,false);if(mode==='mutated-input')assert.equal(r.auditHash,false);});
  for(const [mode,reason]of [['leading-zero-permit','CONTROL_DEADLINE'],['overflow-permit','CONTROL_DEADLINE'],['trailing-permit','CONTROL_DEADLINE'],['wrong-sequence','CONTROL_IDENTITY'],['short-input','BINARY_INPUT_SHORT'],['extra-input','BINARY_INPUT_EXTRA'],['input-no-eof','ORIGINAL_GUARD_EXPIRED'],['audit-no-eof','ORIGINAL_GUARD_EXPIRED'],['missing-seal','MEMFD_SEAL_VERIFY'],['wrong-nonce','CONTROL_IDENTITY'],['fork-ack-unknown','SCRIPTED_FORK_ACK_UNKNOWN']])test('retains original uncertainty without native success for '+mode,()=>{const r=run(mode);assert.equal(r.terminal.status,'UNKNOWN');assert.equal(r.terminal.reason,reason);assert.equal(r.retainedOriginal,true);assert.equal(r.namespaceTeardown,true);assert.equal(r.terminal.forked,mode==='fork-ack-unknown');if(mode==='audit-no-eof')assert.equal(r.gateCalls,0);});
  test('late original completion cannot become command success after the immutable deadline',()=>{const r=run('late-completion');assert.equal(r.started,true);assert.equal(r.terminal.status,'COMMAND_CLOSED');assert.equal(r.terminal.commandOk,false);assert.equal(r.terminal.rootCode,0);});
  test('parent cancellation after original fork retires the same held test child, never a replacement',()=>{const r=run('abort-after-fork');assert.equal(r.started,true);assert.equal(r.terminal.status,'COMMAND_CLOSED');assert.equal(r.terminal.commandOk,false);assert.equal(r.terminal.rootSignal,9);assert.equal(r.gateCalls,1);});
 }
}
