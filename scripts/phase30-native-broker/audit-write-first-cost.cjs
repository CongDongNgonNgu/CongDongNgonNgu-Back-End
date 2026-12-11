'use strict';
// Explicit isolated Linux experiment. Never imported by product startup; never executes FFmpeg.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {FLAGS,PINS,canonicalSource}=require('../package-phase30-native-broker.cjs');
const {wrapper:priorWrapper}=require('./preflight-cost.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const environment=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const pins=Object.freeze({ffmpeg:{bytes:7081296,sha256:'031ffb3a5ccd03437daf983c121b9f01d3974ed8e295057faa912925f84db5f3'},ffprobe:{bytes:6868128,sha256:'36e837d351e47d525dd6438f0141c2c7dc4bc7d49e27e3836acff137a601b9b3'}});
const scenarioNames=Object.freeze(['fast','partial','backpressure','slow','stalled','write-eintr','poll-eintr','closed','partial-expiry','input-short','input-extra','input-no-eof','audit-no-eof','zero-write']);
const failureReasons=Object.freeze({stalled:'ORIGINAL_GUARD_EXPIRED',closed:'FD_WRITE','partial-expiry':'ORIGINAL_GUARD_EXPIRED','input-short':'BINARY_INPUT_SHORT','input-extra':'BINARY_INPUT_EXTRA','input-no-eof':'ORIGINAL_GUARD_EXPIRED','audit-no-eof':'ORIGINAL_GUARD_EXPIRED','zero-write':'FD_WRITE'});
const metricKeys=Object.freeze(['elapsedUs','cpuUserUs','cpuSystemUs','maxRssKiB','readCalls','preadCalls','writeCalls','pollCalls','auditWriteCalls','auditPollCalls','auditPollWithoutEagain','auditEagainCalls','auditPollTimeouts','partialWriteCalls','writeEintrCalls','pollEintrCalls']);
function check(ok,code){if(!ok)throw Error(code);}
function candidateSource(source){
 const old='    } else wait_fd(fd, POLLOUT);\n    ssize_t n = write(fd, data + at, size - at);\n    if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;';
 const next='    } else {\n      fresh();\n      ssize_t n = write(fd, data + at, size - at);\n      if (n < 0 && errno == EINTR) continue;\n      if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {\n        wait_fd(fd, POLLOUT);\n        continue;\n      }\n      if (n <= 0) unknown("FD_WRITE");\n      at += (size_t)n;\n      continue;\n    }\n    ssize_t n = write(fd, data + at, size - at);\n    if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;';
 check(typeof source==='string'&&source.split(old).length===2,'EXPERIMENT_ANCHOR');return source.replace(old,next);
}
function validateSuccess(s,pin,variant,scenario){
 check(s.code===0&&s.signal===null&&!s.stderr&&!s.unknown&&s.originalProcessClosed&&s.allOriginalFdsClosed&&s.inputEofSent&&s.inputErrors.length===0,'EXPERIMENT_SUCCESS_CLOSURE');
 check(s.auditBytes===pin.bytes&&s.auditSha256===pin.sha256&&s.auditEof,'EXPERIMENT_SUCCESS_AUDIT');
 const m=s.metrics;check(m&&Object.keys(m).length===metricKeys.length&&metricKeys.every(k=>Number.isSafeInteger(m[k])&&m[k]>=0)&&m.elapsedUs>0&&m.maxRssKiB>0,'EXPERIMENT_METRICS');
 if(variant==='candidate')check(m.auditPollWithoutEagain===0,'EXPERIMENT_UNCONDITIONAL_POLL');
 if(scenario==='partial')check(m.partialWriteCalls>0,'EXPERIMENT_PARTIAL_NOT_EXERCISED');
 if(scenario==='backpressure')check(m.auditPollCalls>0&&m.auditPollTimeouts>0&&s.events.includes('T')&&(variant!=='candidate'||m.auditEagainCalls>0&&s.events.includes('A')),'EXPERIMENT_BACKPRESSURE_NOT_EXERCISED');
 if(scenario==='slow')check(m.auditPollCalls>0&&(variant!=='candidate'||m.auditEagainCalls>0),'EXPERIMENT_SLOW_NOT_EXERCISED');
 if(scenario==='write-eintr')check(m.writeEintrCalls===1&&s.events.includes('I'),'EXPERIMENT_WRITE_EINTR_NOT_EXERCISED');
 if(scenario==='poll-eintr')check(m.pollEintrCalls>0&&(variant!=='candidate'||m.auditEagainCalls>0)&&s.events.includes('J'),'EXPERIMENT_POLL_EINTR_NOT_EXERCISED');
}
function validateFailure(s,pin,scenario,variant){
 check(Object.hasOwn(failureReasons,scenario)&&s.code===null&&s.signal==='SIGKILL'&&!s.stderr&&s.originalProcessClosed&&s.allOriginalFdsClosed,'EXPERIMENT_FAILURE_CLOSURE');
 check(s.unknown?.status==='UNKNOWN'&&s.unknown.reason===failureReasons[scenario]&&s.unknown.forked===false,'EXPERIMENT_EXPECTED_UNKNOWN');
 check(s.beforeTermination&&!s.beforeTermination.auditEof&&s.beforeTermination.auditPrefixValid&&s.auditBytes<=pin.bytes,'EXPERIMENT_FAILURE_AUDIT');
 check(s.inputErrors.every(e=>e==='EPIPE'||e==='ECONNRESET'),'EXPERIMENT_FAILURE_INPUT_ERROR');
 if(scenario==='closed')check(s.events.includes('P'),'EXPERIMENT_EPIPE_NOT_EXERCISED');
 if(scenario==='zero-write')check(s.events.includes('Z'),'EXPERIMENT_ZERO_NOT_EXERCISED');
 if(scenario==='stalled')check(s.events.includes('T')&&(variant!=='candidate'||s.events.includes('A')),'EXPERIMENT_STALL_NOT_EXERCISED');
 if(scenario==='partial-expiry')check(s.events.includes('X')&&s.auditBytes>0&&s.auditBytes<pin.bytes,'EXPERIMENT_PREFIX_NOT_EXERCISED');
 if(scenario==='audit-no-eof')check(s.beforeTermination.auditBytes===pin.bytes&&s.beforeTermination.auditSha256===pin.sha256,'EXPERIMENT_MISSING_EOF_NOT_EXERCISED');
 if(scenario==='input-no-eof')check(!s.inputEofSent&&s.auditBytes===0,'EXPERIMENT_INPUT_EOF_NOT_EXERCISED');
 if(scenario==='input-short'||scenario==='input-extra')check(s.auditBytes===0,'EXPERIMENT_INVALID_INPUT_AUDITED');
}
// Reuse the existing explicit system-header list, not its experiment main or wrappers.
const includeAnchor='static uint64_t measured_reads';
check(priorWrapper.split(includeAnchor).length===2,'EXPERIMENT_PRIOR_WRAPPER_ANCHOR');
const wrapper=priorWrapper.slice(0,priorWrapper.indexOf(includeAnchor))+String.raw`
#include <sys/time.h>
static uint64_t guard;
static const char *scenario;
static uint64_t reads_count, preads_count, writes_count, polls_count, audit_writes, audit_polls, audit_unconditional, audit_eagain, audit_timeouts, partial_writes, write_eintr, poll_eintr;
static bool waiting_after_eagain;
static unsigned emitted;
static volatile sig_atomic_t signal_count;
static bool mode(const char *name) { return strcmp(scenario,name)==0; }
static void marker(char c, unsigned bit) { if (!(emitted & bit)) { if (write(5,&c,1)!=1) _exit(19); emitted|=bit; } }
static void interrupted(int signal_number) { (void)signal_number; signal_count++; }
static ssize_t measured_read(int fd, void *b, size_t n) { reads_count++; if (mode("partial") && n>997) n=997; return read(fd,b,n); }
static ssize_t measured_pread(int fd, void *b, size_t n, off_t at) { preads_count++; if (mode("partial") && n>997) n=997; return pread(fd,b,n,at); }
static ssize_t measured_write(int fd, const void *b, size_t n) {
 writes_count++; const size_t requested=n;
 if (fd==3) {
  audit_writes++;
  if (mode("write-eintr") && !write_eintr) { write_eintr++; marker('I',1u); errno=EINTR; return -1; }
  if (mode("zero-write")) { marker('Z',2u); return 0; }
 }
 if ((mode("partial") || (fd==3 && mode("partial-expiry"))) && n>251) n=251;
 ssize_t result=write(fd,b,n); int saved=errno;
 if (result>0 && (size_t)result<requested) partial_writes++;
 if (fd==3) {
  if (result<0 && (saved==EAGAIN || saved==EWOULDBLOCK)) { audit_eagain++; waiting_after_eagain=true; marker('A',4u); }
  else if (result>=0) waiting_after_eagain=false;
  if (result<0 && saved==EPIPE) marker('P',8u);
  if (result>0 && mode("partial-expiry")) { guard=1; marker('X',16u); }
 }
 errno=saved; return result;
}
static int measured_poll(struct pollfd *p, nfds_t n, int timeout) {
 polls_count++; bool audit=n==1 && p[0].fd==3 && (p[0].events & POLLOUT);
 if (audit) { audit_polls++; if (!waiting_after_eagain) audit_unconditional++; }
 int result=poll(p,n,timeout),saved=errno;
 if (audit && result==0) { audit_timeouts++; if (mode("backpressure") || mode("stalled")) marker('T',32u); }
 if (audit && result<0 && saved==EINTR) { poll_eintr++; if (mode("poll-eintr")) marker('J',64u); }
 errno=saved;return result;
}
#define read measured_read
#define pread measured_pread
#define write measured_write
#define poll measured_poll
#define main phase30_original_entry_not_executed
#include "native-ffmpeg-version-probe.c"
#undef main
int main(int argc,char **argv) {
 if (argc!=4 || (strcmp(argv[2],"regular") && strcmp(argv[2],"pipe"))) return 2;
 scenario=argv[3]; bool regular=strcmp(argv[2],"regular")==0;
 struct sigaction sa;memset(&sa,0,sizeof sa);sa.sa_handler=SIG_IGN;
 if (sigemptyset(&sa.sa_mask)!=0 || sigaction(SIGPIPE,&sa,NULL)!=0) return 3;
 if (mode("poll-eintr")) {
  sa.sa_handler=interrupted; if(sigaction(SIGALRM,&sa,NULL)!=0) return 4;
  struct itimerval timer;memset(&timer,0,sizeof timer);timer.it_value.tv_usec=1000;timer.it_interval.tv_usec=1000;
  if(setitimer(ITIMER_REAL,&timer,NULL)!=0) return 5;
 }
 int input=open(argv[1],O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);struct stat info;
 if(input<0 || fstat(input,&info)!=0 || !S_ISREG(info.st_mode) || info.st_size<1 || info.st_size>8388608) return 6;
 if(!regular) { if(close(input)!=0)return 7;input=4; }
 uint64_t began=now_us();guard=began+((mode("stalled")||mode("input-no-eof")||mode("audit-no-eof"))?UINT64_C(1000000):UINT64_C(15000000));
 struct rusage before,after;if(getrusage(RUSAGE_SELF,&before)!=0)return 8;
 int image=sealed_image(input,3,(size_t)info.st_size,true,regular,true);
 if(mode("audit-no-eof")) for(;;) { fresh(); if(poll(NULL,0,2)<0 && errno!=EINTR) return 9; }
 uint64_t ended=now_us();if(getrusage(RUSAGE_SELF,&after)!=0 || close(image)!=0)return 10;
 int64_t user=(int64_t)(after.ru_utime.tv_sec-before.ru_utime.tv_sec)*1000000+after.ru_utime.tv_usec-before.ru_utime.tv_usec;
 int64_t system=(int64_t)(after.ru_stime.tv_sec-before.ru_stime.tv_sec)*1000000+after.ru_stime.tv_usec-before.ru_stime.tv_usec;
 printf("{\"elapsedUs\":%" PRIu64 ",\"cpuUserUs\":%" PRId64 ",\"cpuSystemUs\":%" PRId64 ",\"maxRssKiB\":%ld,\"readCalls\":%" PRIu64 ",\"preadCalls\":%" PRIu64 ",\"writeCalls\":%" PRIu64 ",\"pollCalls\":%" PRIu64 ",\"auditWriteCalls\":%" PRIu64 ",\"auditPollCalls\":%" PRIu64 ",\"auditPollWithoutEagain\":%" PRIu64 ",\"auditEagainCalls\":%" PRIu64 ",\"auditPollTimeouts\":%" PRIu64 ",\"partialWriteCalls\":%" PRIu64 ",\"writeEintrCalls\":%" PRIu64 ",\"pollEintrCalls\":%" PRIu64 "}\n",ended-began,user,system,after.ru_maxrss,reads_count,preads_count,writes_count,polls_count,audit_writes,audit_polls,audit_unconditional,audit_eagain,audit_timeouts,partial_writes,write_eintr,poll_eintr);
 return fflush(stdout)==0?0:11;
}
`;
function observeOriginalClosure(child,ports){
 const closed=new Set();
 const portClosures=ports.map((port,index)=>new Promise(resolve=>port.once('close',()=>{closed.add(index);resolve();})));
 const processClosure=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 // Node's internal final-port listener can emit child.close before our listener.
 // Join the original events; never infer an individual FD close from child.close.
 return Promise.all([processClosure,...portClosures]).then(([exit])=>({...exit,originalProcessClosed:true,allOriginalFdsClosed:closed.size===ports.length,closedPortIndices:[...closed].sort((a,b)=>a-b)}));
}
function measure(executable,input,branch,scenario){return new Promise(resolve=>{
 const child=spawn(executable,[input.file,branch,scenario],{env:environment,shell:false,stdio:['ignore','pipe','pipe','pipe','pipe','pipe']});
 const audit=child.stdio[3],intake=child.stdio[4],eventsPort=child.stdio[5],digest=crypto.createHash('sha256');
 let stdout='',stderr='',auditBytes=0,auditEof=false,prefixValid=true,inputEofSent=false,unknown=null,beforeTermination=null,metrics=null,failure=null,terminationPending=false,slowTimer;
 const events=[],inputErrors=[],originalPorts=[child.stdout,child.stderr,audit,intake,eventsPort];
 const originalClosure=observeOriginalClosure(child,originalPorts);
 const stop=reason=>{failure??=reason;child.kill('SIGKILL');for(const stream of [audit,intake])stream.destroy();};
 const timer=setTimeout(()=>stop('EXPERIMENT_CHILD_TIMEOUT'),5000);
 function terminateUnknown(){
  if(terminationPending)return;terminationPending=true;
  // stdout and audit are independent original pipes. Drain the expected prefix
  // before taking a no-EOF snapshot; bounded waiting grants no success authority.
  const target=scenario==='audit-no-eof'?input.pin.bytes:scenario==='partial-expiry'?251:0,began=performance.now();
  function settle(){
   if(auditBytes<target&&performance.now()-began<100){setTimeout(settle,1);return;}
   beforeTermination={auditBytes,auditEof,auditPrefixValid:prefixValid,auditSha256:digest.copy().digest('hex')};
   child.kill('SIGKILL');audit.destroy();intake.destroy();
  }
  setImmediate(settle);
 }
 child.once('error',()=>stop('EXPERIMENT_SPAWN'));
 child.stdout.on('error',()=>stop('EXPERIMENT_STDOUT'));
 child.stderr.on('error',()=>stop('EXPERIMENT_STDERR'));
 child.stdout.on('data',b=>{
  stdout+=b.toString('utf8');if(stdout.length>4096)return stop('EXPERIMENT_STDOUT_BOUND');
  if(stdout.includes('\n')){try{const rows=stdout.trim().split('\n');check(rows.length===1,'EXPERIMENT_STDOUT_ROWS');const value=JSON.parse(rows[0]);if(value.status==='UNKNOWN'){unknown=value;terminateUnknown();}else metrics=value;}catch{stop('EXPERIMENT_STDOUT_JSON');}}
 });
 child.stderr.on('data',b=>{stderr+=b.toString('utf8');if(stderr.length>4096)stop('EXPERIMENT_STDERR_BOUND');});
 audit.on('data',b=>{
  if(!b.equals(input.bytes.subarray(auditBytes,auditBytes+b.length)))prefixValid=false;
  auditBytes+=b.length;if(auditBytes>input.pin.bytes)return stop('EXPERIMENT_AUDIT_BOUND');digest.update(b);
  if(scenario==='slow'){audit.pause();slowTimer=setTimeout(()=>audit.resume(),2);}
 });
 audit.once('end',()=>{auditEof=true;});audit.on('error',()=>stop('EXPERIMENT_AUDIT_ERROR'));
 intake.on('error',e=>{inputErrors.push(e.code||'UNKNOWN');if(!Object.hasOwn(failureReasons,scenario))stop('EXPERIMENT_INPUT_ERROR');});
 eventsPort.on('error',()=>stop('EXPERIMENT_EVENTS_ERROR'));
 eventsPort.on('data',b=>{
  for(const byte of b){const value=String.fromCharCode(byte);if(!'AIPXTJZ'.includes(value)||events.length>=16||events.includes(value))return stop('EXPERIMENT_EVENT_PROTOCOL');events.push(value);if(scenario==='backpressure'&&value==='T'||scenario==='poll-eintr'&&value==='J')audit.resume();}
 });
 if(['backpressure','poll-eintr','stalled'].includes(scenario))audit.pause();
 if(scenario==='closed')audit.destroy();
 let body=branch==='pipe'?input.bytes:undefined;
 if(scenario==='input-short')body=input.bytes.subarray(0,input.bytes.length-1);
 if(scenario==='input-extra')body=Buffer.concat([input.bytes,Buffer.from([0])]);
 if(scenario==='input-no-eof')intake.write(body);else {inputEofSent=true;intake.end(body);}
 originalClosure.then(({code,signal,originalProcessClosed,allOriginalFdsClosed,closedPortIndices})=>{
  clearTimeout(timer);clearTimeout(slowTimer);
  resolve({code,signal,stderr,unknown,metrics,auditBytes,auditSha256:digest.digest('hex'),auditEof,auditPrefixValid:prefixValid,inputEofSent,inputErrors,events,beforeTermination,originalProcessClosed,allOriginalFdsClosed,closedPortIndices,harnessFailure:failure});
 });
});}
function runTool(file,args){const out=spawnSync(file,args,{env:environment,shell:false,encoding:'utf8',timeout:10000,maxBuffer:8192,killSignal:'SIGKILL'});check(!out.error&&out.status===0&&!out.signal,'EXPERIMENT_TOOL_FAILURE'+(out.stderr?':'+out.stderr.slice(0,4096):''));return out.stdout.trim();}
function summarize(samples){
 const median=values=>{const v=[...values].sort((x,y)=>x-y);return(v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2;};
 return Object.fromEntries(['canonical','candidate'].map(variant=>{const selected=samples.filter(s=>s.variant===variant);return [variant,{samples:selected.length,medianElapsedUs:median(selected.map(s=>s.result.metrics.elapsedUs)),medianCpuUs:median(selected.map(s=>s.result.metrics.cpuUserUs+s.result.metrics.cpuSystemUs)),totalAuditPollCalls:selected.reduce((n,s)=>n+s.result.metrics.auditPollCalls,0)}];}));
}
async function main(){
 check(process.argv.length===2&&process.platform==='linux'&&process.arch==='x64'&&process.env.PHASE30_PROCESSOR_DIR&&process.env.RUNNER_TEMP,'EXPERIMENT_EXPLICIT_LINUX_REQUIRED');
 const receiptRoot=fs.realpathSync(process.env.RUNNER_TEMP),output=path.join(receiptRoot,'phase30-audit-write-first-evidence.json');check(!fs.existsSync(output),'EXPERIMENT_EXISTING_RECEIPT');
 const report={kind:'ISOLATED_AUDIT_WRITE_FIRST_EXPERIMENT',sourceSha:process.env.GITHUB_SHA??null,node:process.version,platform:process.platform,arch:process.arch,status:'IN_PROGRESS',productionFlags:[...FLAGS],nativeExecuted:false,providerAccess:false,sqlAccess:false,productionSourceModified:false,measurements:[],faultProofs:[],limitations:['Existing Linux runner is not Render CPU quota or a whole-pipeline measurement.','Lifetime maxRSS includes initialization. OS cache is not reset.','Injected write EINTR/partial/zero/expiry tests complement actual kernel EAGAIN, EPIPE and signal-interrupted poll.','UNKNOWN retains uncertainty. Explicit original-child termination and FD closure do not manufacture a quiet native-success receipt.','No production C adoption, VIDEO15s remedy, paid scaling or deployment is authorized by this experiment.']};
 let temporary,experimentRoot;const created=[],directories=[];
 try{
  const originals=PINS.map(pin=>{const file=path.join(__dirname,pin.file),raw=fs.readFileSync(file);return {file,name:pin.file,raw,bytes:canonicalSource(raw,pin)};});
  const header=originals.find(s=>s.name==='native-version-core.h');check(header,'EXPERIMENT_HEADER');
  report.sources=originals.map(entry=>({file:entry.name,bytes:entry.bytes.length,sha256:sha(entry.bytes)}));
  const candidate=Buffer.from(candidateSource(header.bytes.toString('ascii')),'ascii');
  report.canonicalHeaderSha256=sha(header.bytes);report.candidateHeaderSha256=sha(candidate);report.wrapperSha256=sha(Buffer.from(wrapper));
  const processorRoot=fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR),inputs=Object.entries(pins).map(([tool,pin])=>{const file=path.join(processorRoot,'bin',tool);check(fs.lstatSync(file).isFile(),'EXPERIMENT_INPUT_FILE');const bytes=fs.readFileSync(file);check(bytes.length===pin.bytes&&sha(bytes)===pin.sha256,'EXPERIMENT_INPUT_PIN');return {tool,pin,file,bytes};});
  report.inputs=inputs.map(x=>({tool:x.tool,...x.pin}));
  report.compiler={path:fs.realpathSync('/usr/bin/cc'),version:runTool('/usr/bin/cc',['-dumpfullversion','-dumpversion'])};report.compiler.sha256=sha(fs.readFileSync(report.compiler.path));
  temporary=fs.realpathSync(os.tmpdir());experimentRoot=fs.mkdtempSync(path.join(temporary,'phase30-audit-write-first-'));const binaries={};report.binaries=[];
  for(const variant of ['canonical','candidate']){
   const dir=path.join(experimentRoot,variant);fs.mkdirSync(dir);directories.push(dir);
   for(const entry of originals){const file=path.join(dir,entry.name);fs.writeFileSync(file,variant==='candidate'&&entry.name==='native-version-core.h'?candidate:entry.bytes,{flag:'wx'});created.push(file);}
   const code=path.join(dir,'experiment.c');fs.writeFileSync(code,wrapper,{flag:'wx'});created.push(code);binaries[variant]={};
   for(const mode of ['normal','no-eof']){const executable=path.join(dir,mode);try{runTool('/usr/bin/cc',[...FLAGS,...(mode==='no-eof'?['-DNATIVE_TIME_TEST_AUDIT_NO_EOF']:[]),code,'-o',executable]);}finally{if(fs.existsSync(executable))created.push(executable);}binaries[variant][mode]=executable;report.binaries.push({variant,mode,flags:[...FLAGS,...(mode==='no-eof'?['-DNATIVE_TIME_TEST_AUDIT_NO_EOF']:[])],sha256:sha(fs.readFileSync(executable))});}
  }
  // RED is an optimization-specific syscall assertion, after successful canonical audit.
  for(const input of inputs)for(const branch of ['regular','pipe'])for(const variant of ['canonical','candidate','candidate','canonical']){
   const result=await measure(binaries[variant].normal,input,branch,'fast'),sample={variant,tool:input.tool,branch,result};report.measurements.push(sample);check(!result.harnessFailure,result.harnessFailure);validateSuccess(result,input.pin,variant,'fast');
   if(variant==='canonical')check(result.metrics.auditPollWithoutEagain>0,'EXPERIMENT_CANONICAL_RED_NOT_OBSERVED');
  }
  report.optimizationRedGreen={canonicalUnconditionalPollAssertion:'EXPECTED_FAILURE_OBSERVED',candidateUnconditionalPollAssertion:'PASS',behavior:'Both fully audit exact pinned inputs before this comparison.'};
  for(const variant of ['canonical','candidate'])for(const scenario of scenarioNames.filter(s=>s!=='fast')){
   const branches=scenario==='partial'?['regular','pipe']:[scenario.startsWith('input-')?'pipe':'regular'];
   for(const branch of branches){const input=inputs[0],binary=binaries[variant][scenario==='audit-no-eof'?'no-eof':'normal'],result=await measure(binary,input,branch,scenario);report.faultProofs.push({variant,scenario,tool:input.tool,branch,result});check(!result.harnessFailure,result.harnessFailure);if(Object.hasOwn(failureReasons,scenario))validateFailure(result,input.pin,scenario,variant);else validateSuccess(result,input.pin,variant,scenario);}
  }
  check(report.measurements.length===16&&report.faultProofs.length===28,'EXPERIMENT_INCOMPLETE_MATRIX');
  for(const entry of originals)check(fs.readFileSync(entry.file).equals(entry.raw),'EXPERIMENT_PRODUCTION_SOURCE_CHANGED');
  report.summary=summarize(report.measurements);report.status='MEASURED_AND_FAULT_MATRIX_PASS_NOT_PRODUCTION_ADOPTED';
 }catch(error){report.status='FAILED_OR_INCOMPLETE';report.failure=error.message;throw error;}
 finally{
  try{if(experimentRoot){check(path.dirname(experimentRoot)===temporary&&path.basename(experimentRoot).startsWith('phase30-audit-write-first-')&&fs.realpathSync(experimentRoot)===experimentRoot,'EXPERIMENT_CLEANUP_SCOPE');for(const file of created.reverse())fs.unlinkSync(file);for(const dir of directories.reverse())fs.rmdirSync(dir);fs.rmdirSync(experimentRoot);}report.ownedTemporaryFilesRemoved=true;}
  catch(error){report.status='FAILED_OR_INCOMPLETE';report.cleanupFailure=error.message;throw error;}
  finally{fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({kind:report.kind,status:report.status,measurements:report.measurements.length,faultProofs:report.faultProofs.length,output}));}
 }
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports=Object.freeze({candidateSource,validateSuccess,validateFailure,scenarioNames,observeOriginalClosure});
