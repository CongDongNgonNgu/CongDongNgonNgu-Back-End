'use strict';
// Actual pinned-native /proc/self/fd compatibility only. No runtime/custody/resource grant.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const modes=Object.freeze(['sei-pipeline','audio-pipeline','missing-format','readonly-output']);
const environment=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const repository=path.resolve(__dirname,'../..'),compiled=path.join(repository,'dist','attachments');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const declaration={filename:'synthetic.mp4',mime:'video/mp4'};
function fixture(audio=false){
 const file=path.join(repository,'src','attachments','video-processing','fixtures',audio?'aac-dispatch-fixtures.json':'sei-fixture.json');
 const record=JSON.parse(fs.readFileSync(file,'utf8')),raw=Buffer.from(audio?record.cases.lc_positive.base64:record.base64,'base64');
 if(audio){if(raw.length!==1790||hash(raw)!=='90c1e51c956e7c943a0e184523627ad17d139648482ec6b758f47da114de6d43')throw Error('FIXTURE_PIN');return raw;}
 if(raw.length!==1109||hash(raw)!=='6fdf690001c1fc38f1dfc9ea9dd6e3006b4962940eea972f09ef2cd4c3881e58')throw Error('FIXTURE_PIN');
 const prefixed=Buffer.concat([raw.subarray(0,958),raw.subarray(1031,1082),raw.subarray(958,1031),raw.subarray(1082)]);
 if(hash(prefixed)!=='6524d5e7a6fd04edbde91adf027acd6cfd0e52b0954236fa5daa99bb49aa063d')throw Error('FIXTURE_PREFIX_PIN');return prefixed;
}
function heldBytes(fd,maximum){const info=fs.fstatSync(fd);if(!info.isFile()||info.size<1||info.size>maximum)throw Error('HELD_FILE_BOUND');const b=Buffer.alloc(info.size+1),n=fs.readSync(fd,b,0,b.length,0);if(n!==info.size)throw Error('HELD_FILE_CHANGED');return b.subarray(0,n);}
function sameInode(fd,expected){const current=fs.fstatSync(fd);if(!current.isFile()||current.dev!==expected.dev||current.ino!==expected.ino)throw Error('FD_SUBSTITUTION');}
function offsetZero(fd){if(!/^pos:\s+0$/m.test(fs.readFileSync('/proc/self/fdinfo/'+fd,'utf8')))throw Error('FD_OFFSET_REUSED');}
const base=Object.freeze(['-hide_banner','-nostdin','-y','-v','error','-threads','1','-filter_threads','1','-filter_complex_threads','1','-max_alloc','33554432','-xerror','-err_detect','explode']);
function normalizeArgs(audio,format=true){return [...base,'-protocol_whitelist','file,pipe','-i','/proc/self/fd/3','-map','0:v:0','-map','0:a:0?','-map_metadata','-1','-map_metadata:s','-1','-map_chapters','-1','-metadata:s:v:0','language=und','-metadata:s:v:0','handler_name=VideoHandler',...(audio?['-metadata:s:a:0','language=und','-metadata:s:a:0','handler_name=SoundHandler']:[]),'-c','copy','-bsf:v','filter_units=remove_types=6','-movflags','+faststart',...(format?['-f','mp4']:[]),'/proc/self/fd/4'];}
function topBoxes(b){let at=0;const types=[];while(at<b.length){const n=b.readUInt32BE(at);if(n<8||at+n>b.length)throw Error('TOP_BOX');types.push(b.toString('ascii',at+4,at+8));at+=n;}return types;}
function namespaceInit(args){
 let finished=false;const finish=(ok,result)=>{if(finished)return;finished=true;clearTimeout(watchdog);process.stdout.write(JSON.stringify(result)+'\n',()=>process.exit(ok?0:1));};
 const watchdog=setTimeout(()=>finish(false,{harnessError:'OWNED_NAMESPACE_TIMEOUT'}),10000);
 try{
  const [root,hostNs,processors,mode,expectedScript]=args;
  if(args.length!==5||process.platform!=='linux'||process.getuid()!==0||process.pid!==1||!modes.includes(mode)||!/^pid:\[\d+\]$/.test(hostNs)||fs.readlinkSync('/proc/self/ns/pid')===hostNs||hash(fs.readFileSync(__filename))!==expectedScript)throw Error('NAMESPACE_OR_SCRIPT');
  if(fs.realpathSync(root)!==root||path.dirname(root)!==fs.realpathSync(os.tmpdir())||!path.basename(root).startsWith('phase30-native-fd-compat-')||fs.realpathSync(processors)!==processors)throw Error('OWNED_ROOT');
  const {validateMp4Structure}=require(path.join(compiled,'video','mp4.js')),{inspectProbe}=require(path.join(compiled,'video-processing','probe.js'));
  const {validateImageStructure}=require(path.join(compiled,'validation','image.js')),{stripImageMetadata}=require(path.join(compiled,'processing','strip-image-metadata.js'));
  const {measuredNativeInvocation,parseCompletedNativePeak}=require(path.join(compiled,'video-processing','native-memory.js'));
  const {NATIVE_TIME}=require(path.join(compiled,'video-processing','native-time.js')),{MINIMAL_NATIVE}=require(path.join(compiled,'video-processing','native-identity.js'));
  const open=[];const own=(file,flags,mode=0o600)=>{const fd=fs.openSync(file,flags,mode);open.push(fd);return fd;},close=fd=>{fs.closeSync(fd);open.splice(open.indexOf(fd),1);};
  function stagedExecutable(name,pin){
   const original=own(path.join(processors,'bin',name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),bytes=heldBytes(original,pin.bytes);
   if(bytes.length!==pin.bytes||hash(bytes)!==pin.sha256)throw Error('ORIGINAL_EXECUTABLE_PIN');
   const staged=path.join(root,'pinned-'+name);fs.writeFileSync(staged,bytes,{flag:'wx',mode:0o555});fs.chmodSync(staged,0o555);close(original);
   const fd=own(staged,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);if(hash(heldBytes(fd,pin.bytes))!==pin.sha256||(fs.fstatSync(fd).mode&0o777)!==0o555)throw Error('STAGED_EXECUTABLE_PIN_MODE');return fd;
  }
  const time=stagedExecutable('time',NATIVE_TIME),native={};
  for(const name of ['ffmpeg','ffprobe']){const fd=stagedExecutable(name,MINIMAL_NATIVE[name]);native[name]={fd,identity:fs.fstatSync(fd)};}
  const sourcePath=path.join(root,'source'),sourceHeld=path.join(root,'held-source'),normalPath=path.join(root,'normal'),normalHeld=path.join(root,'held-normal'),thumbPath=path.join(root,'thumb');
  const source=fixture(mode==='audio-pipeline'),structure=validateMp4Structure(source,declaration);fs.writeFileSync(sourcePath,source,{flag:'wx',mode:0o644});fs.chmodSync(sourcePath,0o644);
  const input=own(sourcePath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),inputIdentity=fs.fstatSync(input);
  fs.renameSync(sourcePath,sourceHeld);fs.writeFileSync(sourcePath,'DECOY_SOURCE',{flag:'wx',mode:0o600});
  const output=own(normalPath,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW);const outputIdentity=fs.fstatSync(output);
  fs.renameSync(normalPath,normalHeld);fs.writeFileSync(normalPath,'DECOY_OUTPUT',{flag:'wx',mode:0o600});
  let sequence=0;const peaks=[];const stages=[];
  function command(stage,name,args,inputFd,outputFd,unprivileged=false){
   const metricPath=path.join(root,'metric-'+(++sequence)),metric=own(metricPath,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW);if(unprivileged)fs.chmodSync(metricPath,0o666);
   const inputIdentity=inputFd===undefined?undefined:fs.fstatSync(inputFd),outIdentity=outputFd===undefined?undefined:fs.fstatSync(outputFd);
   sameInode(native[name].fd,native[name].identity);if(inputFd!==undefined)offsetZero(inputFd);
   const invocation=measuredNativeInvocation('/proc/self/fd/7',args,'/proc/self/fd/5','linux','/proc/self/fd/6');
   const result=spawnSync(invocation.executable,invocation.args,{cwd:root,env:{...environment,TMPDIR:root},shell:false,encoding:'utf8',timeout:1500,maxBuffer:131072,killSignal:'SIGKILL',...(unprivileged?{uid:65534,gid:65534}:{}),stdio:['ignore','pipe','pipe',inputFd??'ignore',outputFd??'ignore',metric,time,native[name].fd]});
   if(result.error||result.signal!==null)throw Error('COMPAT_COMMAND_UNCERTAIN_'+stage+':'+(typeof result.error?.code==='string'&&/^[A-Z0-9_]+$/.test(result.error.code)?result.error.code:'NO_ERROR_CODE')+':'+(result.signal||'NO_SIGNAL'));
   if(inputFd!==undefined){sameInode(inputFd,inputIdentity);offsetZero(inputFd);}if(outputFd!==undefined){sameInode(outputFd,outIdentity);offsetZero(outputFd);}
   const peak=parseCompletedNativePeak(heldBytes(metric,128));peaks.push(peak);stages.push(stage);close(metric);return result;
  }
  const successful=(stage,name,args,inputFd,outputFd)=>{const r=command(stage,name,args,inputFd,outputFd);if(r.status!==0||r.stderr)throw Error('COMPAT_COMMAND_FAILED_'+stage+':'+r.stderr.slice(0,256));return r.stdout;};
  if(mode==='missing-format'||mode==='readonly-output'){
   let target=output;if(mode==='readonly-output'){fs.chmodSync(normalHeld,0o444);close(output);target=own(normalHeld,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}
   const r=command(mode,'ffmpeg',normalizeArgs(structure.audioSamples>0,mode!=='missing-format'),input,target,mode==='readonly-output');
   if(r.status===0||!r.stderr||!(mode==='readonly-output'?/Permission denied/.test(r.stderr):/format/i.test(r.stderr)))throw Error('EXPECTED_NATIVE_REJECTION');
   if(fs.fstatSync(target).size!==0)throw Error('REJECTED_OUTPUT_WRITTEN');
   for(const fd of [...open].reverse())close(fd);return finish(true,{scope:'FD_COMPATIBILITY_ONLY',mode,rejected:true,measuredCommands:stages.length,positiveMetric:peaks.every(n=>n>0)});
  }
  const probe=(fd,normalized)=>inspectProbe(JSON.parse(successful(normalized?'OUTPUT_PROBE':'SOURCE_PROBE','ffprobe',['-v','error','-protocol_whitelist','file,pipe','-threads','1','-max_alloc','33554432','-show_streams','-show_format','-show_chapters','-of','json','/proc/self/fd/3'],fd)),normalized);
  const decode=(stage,fd,thumbnail=false)=>successful(stage,'ffmpeg',[...base,'-protocol_whitelist','file,pipe','-i','/proc/self/fd/3',...(thumbnail?[]:['-map','0:v:0','-map','0:a:0?','-sn','-dn']),'-threads','1','-f','null','-'],fd);
  const probed=probe(input,false);if(probed.width!==structure.width||probed.height!==structure.height||probed.frameRate!==structure.frameRate)throw Error('SOURCE_PROBE_MISMATCH');decode('SOURCE_DECODE',input);
  successful('NORMALIZE','ffmpeg',normalizeArgs(structure.audioSamples>0),input,output);sameInode(output,outputIdentity);
  const normal=heldBytes(output,20971520),parsed=validateMp4Structure(normal,declaration),boxes=topBoxes(normal);
  if(parsed.seiUnits!==0||parsed.width!==probed.width||parsed.height!==probed.height||parsed.videoSamples!==structure.videoSamples||parsed.audioSamples!==structure.audioSamples||parsed.durationSeconds!==structure.durationSeconds||parsed.frameRate!==structure.frameRate||boxes.indexOf('moov')<0||boxes.indexOf('moov')>boxes.indexOf('mdat'))throw Error('NORMAL_OUTPUT_OR_FASTSTART');
  if(mode==='sei-pipeline')for(const marker of ['TITLE','COMMENT','STREAM','SEI_ONLY'])if(!source.includes(Buffer.from('PHASE30_SYNTHETIC_'+marker))||normal.includes(Buffer.from('PHASE30_SYNTHETIC_'+marker)))throw Error('METADATA_NOT_REMOVED');
  const normalRead=own('/proc/self/fd/'+output,fs.constants.O_RDONLY);sameInode(normalRead,outputIdentity);close(output);probe(normalRead,true);decode('OUTPUT_DECODE',normalRead);
  const thumbnail=own(thumbPath,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW),thumbIdentity=fs.fstatSync(thumbnail);
  successful('THUMBNAIL','ffmpeg',[...base,'-protocol_whitelist','file,pipe','-i','/proc/self/fd/3','-map','0:v:0','-frames:v','1','-an','-map_metadata','-1','-vf',"scale=w='min(320,iw)':h='min(320,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",'-threads','1','-c:v','mjpeg','-q:v','4','-update','1','-f','image2','/proc/self/fd/4'],normalRead,thumbnail);
  const stripped=stripImageMetadata(heldBytes(thumbnail,262144),'jpeg').bytes;fs.ftruncateSync(thumbnail,0);if(fs.writeSync(thumbnail,stripped,0,stripped.length,0)!==stripped.length)throw Error('THUMBNAIL_WRITE');
  const image=validateImageStructure(heldBytes(thumbnail,262144),{filename:'thumbnail.jpg',mime:'image/jpeg'});if(image.metadataBytes||Math.max(image.width,image.height)>320)throw Error('THUMBNAIL_INVALID');
  const thumbRead=own('/proc/self/fd/'+thumbnail,fs.constants.O_RDONLY);sameInode(thumbRead,thumbIdentity);close(thumbnail);decode('THUMBNAIL_DECODE',thumbRead,true);
  sameInode(input,inputIdentity);if(fs.readFileSync(sourcePath,'utf8')!=='DECOY_SOURCE'||fs.readFileSync(normalPath,'utf8')!=='DECOY_OUTPUT')throw Error('PATH_SUBSTITUTION');
  for(const fd of [...open].reverse())close(fd);
  finish(true,{scope:'FD_COMPATIBILITY_ONLY',mode,stages,width:parsed.width,height:parsed.height,videoSamples:parsed.videoSamples,audioSamples:parsed.audioSamples,durationSeconds:parsed.durationSeconds,thumbnailWidth:image.width,thumbnailHeight:image.height,faststart:true,pathSubstitutionRejected:true,independentOffsets:true,measuredCommands:peaks.length,maximumIndividualNativePeak:Math.max(...peaks)});
 }catch(error){finish(false,{scope:'FD_COMPATIBILITY_ONLY',harnessError:String(error?.message||'UNCLASSIFIED').slice(0,512)});}
}
if(process.argv[2]==='--namespace-init')namespaceInit(process.argv.slice(3));else{
 const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
 if(process.argv.includes('--static-only'))test('existing owned SEI/AAC fixtures retain exact pins and original structural validation',()=>{const {validateMp4Structure}=require(path.join(compiled,'video','mp4.js'));assert.equal(validateMp4Structure(fixture(),declaration).seiUnits,1);assert.equal(validateMp4Structure(fixture(true),declaration).audioSamples,25);});
 else{
  const owned=[];let processors,hostNs;
  before(async()=>{
   assert.equal(process.platform,'linux','NOT_RUN_LINUX: this proof requires actual pinned Linux tools');assert.equal(process.getuid(),0,'Isolated namespace containment requires root');
   assert.ok(process.env.PHASE30_PROCESSOR_DIR);processors=fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR);hostNs=fs.readlinkSync('/proc/self/ns/pid');
   const policy=require(path.join(compiled,'video-processing','native-identity.js')),time=require(path.join(compiled,'video-processing','native-time.js'));
   const glibc=process.report.getReport().header.glibcVersionRuntime;policy.assertMinimalNativeHost(process.platform,process.arch,glibc);time.assertNativeTimeHost(process.platform,process.arch,glibc);time.verifyNativeTimeFiles(processors);
   policy.assertMinimalNativeManifest(JSON.parse(fs.readFileSync(path.join(processors,'manifest.json'),'utf8')),process.platform,process.arch);await require(path.join(compiled,'video-processing','native-distribution.js')).verifyMinimalNativeDistribution(processors);
  });
  for(const mode of modes)test('actual pinned native /proc FD compatibility: '+mode,()=>{
   const root=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-native-fd-compat-'));fs.chmodSync(root,0o700);const record={root,clean:false};owned.push(record);
   const result=spawnSync('unshare',['--pid','--fork','--mount-proc','--kill-child=SIGKILL','--',process.execPath,__filename,'--namespace-init',root,hostNs,processors,mode,hash(fs.readFileSync(__filename))],{env:environment,shell:false,encoding:'utf8',timeout:12000,maxBuffer:32768,killSignal:'SIGKILL'});
   assert.equal(result.error,undefined);assert.equal(result.signal,null);assert.equal(result.status,0,result.stdout+' '+result.stderr);assert.equal(result.stderr,'');assert.equal(result.stdout.trim().split('\n').length,1);const value=JSON.parse(result.stdout);assert.equal(value.scope,'FD_COMPATIBILITY_ONLY');
   if(mode.endsWith('pipeline')){assert.deepEqual(value.stages,['SOURCE_PROBE','SOURCE_DECODE','NORMALIZE','OUTPUT_PROBE','OUTPUT_DECODE','THUMBNAIL','THUMBNAIL_DECODE']);assert.equal(value.measuredCommands,7);assert.ok(value.durationSeconds>0&&value.durationSeconds<=15);assert.equal(value.faststart,true);assert.equal(value.pathSubstitutionRejected,true);assert.equal(value.independentOffsets,true);assert.ok(value.maximumIndividualNativePeak>0);assert.equal(value.audioSamples,mode==='audio-pipeline'?25:0);}else{assert.equal(value.rejected,true);assert.equal(value.positiveMetric,true);assert.equal(value.measuredCommands,1);}
   record.clean=true;console.log('FD_COMPATIBILITY_OBSERVATION='+JSON.stringify(value));
  });
  after(()=>{for(const record of owned){if(!record.clean)continue;assert.equal(fs.realpathSync(record.root),record.root);assert.equal(path.dirname(record.root),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(record.root).startsWith('phase30-native-fd-compat-'));fs.rmSync(record.root,{recursive:true});}});
 }
}
