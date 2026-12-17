'use strict';
// Explicit isolated Linux measurement. Never imported by the application.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const pins=Object.freeze({ffmpeg:{bytes:7081296,sha256:'031ffb3a5ccd03437daf983c121b9f01d3974ed8e295057faa912925f84db5f3'},ffprobe:{bytes:6868128,sha256:'36e837d351e47d525dd6438f0141c2c7dc4bc7d49e27e3836acff137a601b9b3'}});
const sourceDirectory=__dirname;
const environment=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const wrapper=`#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
static uint64_t measured_reads, measured_preads, measured_writes, measured_polls, measured_partial_writes, measured_audit_eagain, measured_audit_poll_timeouts;
static ssize_t measured_read(int fd, void *b, size_t n) { measured_reads++;
#ifdef PHASE30_MEASUREMENT_PARTIAL_IO
  if (n > 997) n=997;
#endif
  return read(fd,b,n); }
static ssize_t measured_pread(int fd, void *b, size_t n, off_t at) { measured_preads++;
#ifdef PHASE30_MEASUREMENT_PARTIAL_IO
  if (n > 997) n=997;
#endif
  return pread(fd,b,n,at); }
static ssize_t measured_write(int fd, const void *b, size_t n) { measured_writes++; const size_t requested=n;
#ifdef PHASE30_MEASUREMENT_PARTIAL_IO
  if (n > 251) n=251;
#endif
  ssize_t result=write(fd,b,n);
  if (result > 0 && (size_t)result < requested) measured_partial_writes++;
  if (fd == 3 && result < 0 && errno == EAGAIN) measured_audit_eagain++;
  return result; }
static int measured_poll(struct pollfd *p, nfds_t n, int wait) { measured_polls++; int result=poll(p,n,wait);
  if (n == 1 && p[0].fd == 3 && (p[0].events & POLLOUT) && result == 0) { measured_audit_poll_timeouts++;
#ifdef PHASE30_MEASUREMENT_AUDIT_HANDSHAKE
    static bool sent; if (!sent) { const unsigned char marker=1; if (write(5,&marker,1) != 1) _exit(9); sent=true; }
#endif
  }
  return result; }
#define read measured_read
#define pread measured_pread
#define write measured_write
#define poll measured_poll
#define main phase30_original_entry_not_executed
#include "native-ffmpeg-version-probe.c"
#undef main
int main(int argc, char **argv) {
  if (argc != 3 || (strcmp(argv[2],"regular") != 0 && strcmp(argv[2],"pipe") != 0)) return 2;
  bool regular=strcmp(argv[2],"regular")==0;
  int input = open(argv[1], O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  struct stat info;
  if (input < 0 || fstat(input,&info) != 0 || !S_ISREG(info.st_mode) || info.st_size < 1 || info.st_size > 8388608) return 3;
  if (!regular) { if (close(input) != 0) return 7; input=4; }
  struct rusage before, after;
  uint64_t began=now_us(); guard=began+UINT64_C(15000000);
  if (getrusage(RUSAGE_SELF,&before) != 0) return 4;
  int image=sealed_image(input,3,(size_t)info.st_size,true,regular,true);
  uint64_t ended=now_us();
  if (getrusage(RUSAGE_SELF,&after) != 0 || close(image) != 0) return 5;
  int64_t user=(int64_t)(after.ru_utime.tv_sec-before.ru_utime.tv_sec)*1000000+after.ru_utime.tv_usec-before.ru_utime.tv_usec;
  int64_t system=(int64_t)(after.ru_stime.tv_sec-before.ru_stime.tv_sec)*1000000+after.ru_stime.tv_usec-before.ru_stime.tv_usec;
  printf("{\\"elapsedUs\\":%" PRIu64 ",\\"cpuUserUs\\":%" PRId64 ",\\"cpuSystemUs\\":%" PRId64 ",\\"maxRssKiB\\":%ld,\\"readCalls\\":%" PRIu64 ",\\"preadCalls\\":%" PRIu64 ",\\"writeCalls\\":%" PRIu64 ",\\"pollCalls\\":%" PRIu64 ",\\"partialWriteCalls\\":%" PRIu64 ",\\"auditEagainCalls\\":%" PRIu64 ",\\"auditPollTimeouts\\":%" PRIu64 "}\\n",ended-began,user,system,after.ru_maxrss,measured_reads,measured_preads,measured_writes,measured_polls,measured_partial_writes,measured_audit_eagain,measured_audit_poll_timeouts);
  return fflush(stdout)==0?0:6;
}
`;
function hostReports(){
 const samples=[];
 for(let i=0;i<10;i++){const cpu=process.cpuUsage(),began=performance.now();const report=process.report.getReport();const elapsedMs=performance.now()-began,used=process.cpuUsage(cpu);const glibc=report.header?.glibcVersionRuntime;
  if(typeof glibc!=='string'||!/^\d+\.\d+$/.test(glibc))throw Error('HOST_REPORT');
  samples.push({elapsedMs,cpuUserUs:used.user,cpuSystemUs:used.system,glibcVersion:glibc,reportSections:Object.keys(report).length});
 }
 return {samples,maxRssKiB:process.resourceUsage().maxRSS,scope:'FULL_REPORT_GENERATION_ONLY_NOT_WHOLE_PREFLIGHT_OR_RENDER'};
}
function measure(executable,file,pin,inputBytes,inputBranch,{holdAuditUntilPollTimeout=false}={}){return new Promise((resolve,reject)=>{
 const child=spawn(executable,[file,inputBranch],{env:environment,shell:false,stdio:['ignore','pipe','pipe','pipe','pipe','pipe']});
 let output='',errors='',bytes=0,failure,ended=false,auditEnd=false,inputClosed=false,markerBytes=0,markerEnd=false,markerClosed=false;const digest=crypto.createHash('sha256');
 const fail=code=>{failure??=Error(code);child.kill('SIGKILL');};
 const timer=setTimeout(()=>fail('MEASUREMENT_TIMEOUT'),5000);
 child.once('error',()=>fail('MEASUREMENT_SPAWN'));
 child.stdout.on('data',b=>{output+=b.toString('utf8');if(output.length>2048)fail('MEASUREMENT_OUTPUT_BOUND');});
 child.stderr.on('data',b=>{errors+=b.toString('utf8');if(errors.length>2048)fail('MEASUREMENT_ERROR_BOUND');});
 child.stdio[3].on('data',b=>{bytes+=b.length;if(bytes>pin.bytes)fail('MEASUREMENT_AUDIT_BOUND');else digest.update(b);});
 if(holdAuditUntilPollTimeout)child.stdio[3].pause();
 child.stdio[5].on('data',b=>{markerBytes+=b.length;if(!holdAuditUntilPollTimeout||markerBytes!==1||b[0]!==1)return fail('MEASUREMENT_AUDIT_HANDSHAKE');child.stdio[3].resume();});
 child.stdio[5].once('end',()=>{markerEnd=true;});const markerOriginalClosed=new Promise(resolve=>child.stdio[5].once('close',()=>{markerClosed=true;resolve();}));child.stdio[5].once('error',()=>fail('MEASUREMENT_AUDIT_HANDSHAKE'));
 child.stdio[3].once('end',()=>{auditEnd=true;});
 child.stdio[3].once('error',()=>fail('MEASUREMENT_AUDIT_ERROR'));
 child.stdio[4].once('error',()=>fail('MEASUREMENT_INPUT_ERROR'));
 child.stdio[4].once('close',()=>{inputClosed=true;});
 child.stdio[4].end(inputBranch==='pipe'?inputBytes:undefined);
 child.once('close',async(code,signal)=>{ended=true;try{
  await markerOriginalClosed;clearTimeout(timer);
  if(failure)throw failure;if(code!==0||signal||errors||!auditEnd||(inputBranch==='pipe'&&!inputClosed)||bytes!==pin.bytes||digest.digest('hex')!==pin.sha256)throw Error('MEASUREMENT_AUDIT_OR_CLOSURE');
  if(!markerEnd||!markerClosed||markerBytes!==(holdAuditUntilPollTimeout?1:0))throw Error('MEASUREMENT_AUDIT_HANDSHAKE_CLOSURE');
  const value=JSON.parse(output);const keys=['elapsedUs','cpuUserUs','cpuSystemUs','maxRssKiB','readCalls','preadCalls','writeCalls','pollCalls','partialWriteCalls','auditEagainCalls','auditPollTimeouts'];
  if(Object.keys(value).length!==keys.length||keys.some(k=>!Number.isSafeInteger(value[k])||value[k]<0)||!value.elapsedUs||!value.maxRssKiB)throw Error('MEASUREMENT_RECEIPT');
  resolve({...value,auditedBytes:bytes,auditedSha256:pin.sha256,auditEof:true,inputBranch,inputOriginalClosed:inputClosed,originalProcessClosed:ended,nativeExecuted:false,auditBackpressureHandshakeObserved:holdAuditUntilPollTimeout});
 }catch(e){reject(e);}});
 });}
async function main(){
 if(process.argv.length!==2||process.platform!=='linux'||process.arch!=='x64'||!process.env.PHASE30_PROCESSOR_DIR)throw Error('MEASUREMENT_EXPLICIT_LINUX_REQUIRED');
 const processors=fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR),sources=JSON.parse(fs.readFileSync(path.join(sourceDirectory,'source-pins.json'))).members;
 const canonical=sources.map(pin=>{const raw=fs.readFileSync(path.join(sourceDirectory,pin.file));if([...raw].some(x=>x!==9&&x!==10&&x!==13&&(x<32||x>126)))throw Error('MEASUREMENT_SOURCE_ASCII');const text=raw.toString('ascii').replace(/\r\n/g,'\n');if(text.includes('\r'))throw Error('MEASUREMENT_SOURCE_LF');const b=Buffer.from(text,'ascii');if(b.length!==pin.bytes||sha(b)!==pin.sha256)throw Error('MEASUREMENT_SOURCE_PIN');return {name:pin.file,bytes:b};});
 const inputs=Object.entries(pins).map(([tool,pin])=>{const file=path.join(processors,'bin',tool),b=fs.readFileSync(file);if(b.length!==pin.bytes||sha(b)!==pin.sha256)throw Error('MEASUREMENT_INPUT_PIN');return {tool,pin,file,bytes:b};});
 const temporary=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(temporary,'phase30-preflight-cost-')),created=[],directories=[];
 try{
  const host=hostReports(),variants={};
  for(const size of [4096,65536,'canonical','canonical-partial','canonical-backpressure']){const dir=path.join(root,String(size));fs.mkdirSync(dir);directories.push(dir);
   for(const entry of canonical){let b=entry.bytes;if(entry.name==='native-version-core.h'&&typeof size==='number'){const s=b.toString('ascii'),anchors=s.match(/unsigned char buffer\[(?:4096|65536)\];/g);if(!anchors||anchors.length!==1)throw Error('MEASUREMENT_EXPERIMENT_ANCHOR');b=Buffer.from(s.replace(anchors[0],'unsigned char buffer['+size+'];'),'ascii');}const target=path.join(dir,entry.name);fs.writeFileSync(target,b,{flag:'wx'});created.push(target);}
   const code=path.join(dir,'measurement.c'),executable=path.join(dir,'measurement');fs.writeFileSync(code,wrapper,{flag:'wx'});created.push(code);const result=spawnSync('/usr/bin/cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic',...(size==='canonical-partial'?['-DPHASE30_MEASUREMENT_PARTIAL_IO']:size==='canonical-backpressure'?['-DPHASE30_MEASUREMENT_AUDIT_HANDSHAKE']:[]),code,'-o',executable],{env:environment,shell:false,encoding:'utf8',timeout:10000,maxBuffer:8192});if(fs.existsSync(executable))created.push(executable);if(result.error||result.status!==0||result.signal)throw Error('MEASUREMENT_COMPILE:'+result.stderr);variants[size]=executable;
  }
  const canonicalObservations=[];
  for(const input of inputs)for(const branch of ['regular','pipe']){
   const sample={tool:input.tool,...await measure(variants.canonical,input.file,input.pin,input.bytes,branch)},chunks=Math.ceil(input.pin.bytes/65536);
   const actual=sample.preadCalls,expected=branch==='regular'?2*chunks+1:chunks;
   if(actual!==expected||branch==='regular'&&sample.readCalls!==0)throw Error('AssertionError CANONICAL_COPY_READ_BUDGET tool:'+input.tool+' branch:'+branch+' actual: '+actual+' expected: '+expected);
   canonicalObservations.push(sample);
  }
  const partialIOObservations=[],backpressureObservations=[];
  for(const input of inputs){
   for(const branch of ['regular','pipe']){const sample={tool:input.tool,...await measure(variants['canonical-partial'],input.file,input.pin,input.bytes,branch)};if(sample.partialWriteCalls<1)throw Error('MEASUREMENT_PARTIAL_WRITE_NOT_EXERCISED');partialIOObservations.push(sample);}
   const sample={tool:input.tool,...await measure(variants['canonical-backpressure'],input.file,input.pin,input.bytes,'regular',{holdAuditUntilPollTimeout:true})};
   if(sample.auditPollTimeouts<1||!sample.auditBackpressureHandshakeObserved)throw Error('MEASUREMENT_AUDIT_BACKPRESSURE_NOT_EXERCISED');backpressureObservations.push(sample);
  }
  const observations=[];
  for(const size of [4096,65536,65536,4096])for(const input of inputs)for(const branch of ['regular','pipe'])observations.push({bufferBytes:size,tool:input.tool,...await measure(variants[size],input.file,input.pin,input.bytes,branch)});
  for(const sample of observations){const chunks=Math.ceil(pins[sample.tool].bytes/sample.bufferBytes);if(sample.inputBranch==='regular'?(sample.preadCalls!==2*chunks+1||sample.readCalls!==0):(sample.preadCalls!==chunks||sample.readCalls<chunks+1))throw Error('MEASUREMENT_COPY_AUDIT_COUNTS');}
  console.log(JSON.stringify({kind:'PHASE30_PREFLIGHT_COST_MEASUREMENT',node:process.version,platform:process.platform,arch:process.arch,sourceSha:process.env.GITHUB_SHA??null,hostReports:host,copyAudit:{canonicalHeaderSha256:sha(canonical.find(x=>x.name==='native-version-core.h').bytes),fourKiBComparisonHeaderSha256:sha(fs.readFileSync(path.join(root,'4096','native-version-core.h'))),sixtyFourKiBComparisonHeaderSha256:sha(fs.readFileSync(path.join(root,'65536','native-version-core.h'))),wrapperSha256:sha(Buffer.from(wrapper)),order:'ABBA_4096_65536_65536_4096_EACH_TWO_PINNED_TOOLS_REGULAR_AND_PIPE',canonicalObservations,partialIOObservations,backpressureObservations,canonicalMaximumAuditChunkBytes:65536,observations,cache:'OS_CACHE_NOT_RESET',scope:'EXACT_SEALED_IMAGE_FUNCTION_ONLY_NO_EXECUTION_ADMISSION_OR_API',productionSourceModifiedByMeasurement:false},limitations:['Linux runner is not Render CPU quota','No full pipeline or runtime acceptance','Lifetime maxRSS includes process initialization','4KiB/64KiB comparison fixtures are disposable; canonical fixture retains the unmodified pinned source'] }));
 }finally{
  if(path.dirname(root)!==temporary||!path.basename(root).startsWith('phase30-preflight-cost-')||fs.realpathSync(root)!==root)throw Error('MEASUREMENT_CLEANUP_SCOPE');
  for(const file of created.reverse())fs.unlinkSync(file);for(const dir of directories.reverse())fs.rmdirSync(dir);fs.rmdirSync(root);
 }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports=Object.freeze({wrapper,hostReports});
