'use strict';
// Fixed positive-only offline harness support; never a production execution port.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const fail=()=>{throw Error('UNIT_BOUNDARY');};
function assertUnitBoundary(unit,f){
  if(typeof unit!=='string'||!/^cdnn-phase30-video-[1-9][0-9]{0,17}-[1-9][0-9]{0,17}\.service$/.test(unit)||f.platform!=='linux'||!Number.isSafeInteger(f.uid)||f.uid<1||!Number.isSafeInteger(f.gid)||f.gid<1||f.uid!==f.euid||f.gid!==f.egid)fail();
  const expected=`/user.slice/user-${f.uid}.slice/user@${f.uid}.service/app.slice/${unit}`;
  if(f.cgroup!==`0::${expected}\n`||!/^NoNewPrivs:\s+1$/m.test(f.status)||!/^([1-9][0-9]*) \1\n$/.test(f.cpu)||f.memory!=='536870912\n'||f.swap!=='0\n'||f.tasks!=='64\n')fail();
}
function verifyUnit(unit){
  if(typeof unit!=='string'||!/^cdnn-phase30-video-[1-9][0-9]{0,17}-[1-9][0-9]{0,17}\.service$/.test(unit)||process.platform!=='linux')fail();
  const uid=process.getuid?.(),base=`/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/app.slice/${unit}`;
  assertUnitBoundary(unit,{platform:process.platform,uid,euid:process.geteuid?.(),gid:process.getgid?.(),egid:process.getegid?.(),cgroup:fs.readFileSync('/proc/self/cgroup','utf8'),status:fs.readFileSync('/proc/self/status','utf8'),cpu:fs.readFileSync(base+'/cpu.max','utf8'),memory:fs.readFileSync(base+'/memory.max','utf8'),swap:fs.readFileSync(base+'/memory.swap.max','utf8'),tasks:fs.readFileSync(base+'/pids.max','utf8')});
}
function hashFile(file){
  const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(65536),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{let count,total=0;while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0){if((total+=count)>268435456)throw Error('BUNDLE_MEMBER');hash.update(buffer.subarray(0,count));}return hash.digest('hex');}finally{fs.closeSync(fd);}
}
function copyTree(source,target,relative,members,state={bytes:0,files:0}){
  const info=fs.lstatSync(source);
  if(info.isSymbolicLink())throw Error('BUNDLE_MEMBER');
  if(info.isDirectory()){
    fs.mkdirSync(target,{mode:0o700});
    for(const name of fs.readdirSync(source).sort())copyTree(path.join(source,name),path.join(target,name),relative+'/'+name,members,state);
  }else{
    if(!info.isFile()||info.size>268435456||(state.bytes+=info.size)>536870912||++state.files>1024)throw Error('BUNDLE_MEMBER');
    fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);fs.chmodSync(target,info.mode&0o111?0o555:0o444);members[relative]=hashFile(target);
  }
}
function verifyMembers(root,members){
  if(!members||Object.getPrototypeOf(members)!==Object.prototype||Object.keys(members).length>1024)throw Error('COMPILED_PIN');
  for(const [file,hash]of Object.entries(members)){
    if(!/^(?:[A-Za-z0-9_.+-]+\/)*[A-Za-z0-9_.+-]+$/.test(file)||file.split('/').some(x=>x==='.'||x==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('COMPILED_PIN');
    const p=path.join(root,file),info=fs.lstatSync(p);
    if(fs.realpathSync(p)!==p||!info.isFile()||info.mode&0o222||hashFile(p)!==hash)throw Error('COMPILED_PIN');
  }
}
function assertPositiveBoundary(result){
  const f=result.boundaryFacts,expected=['WORKER_BROKER','WORKER',...Array.from({length:10},(_,i)=>['BROKER_'+i,'COMMAND_'+i]).flat()];
  if(result.ok!==true||result.closed!==true||result.resourceAcceptance!=='PENDING'||!f||JSON.stringify(result.calls)!==JSON.stringify(expected)||f.fixtureBytes!==2918996||f.sourceSha256!=='598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98'||f.nativeCommandCount!==10)throw Error('BOUNDARY_POSITIVE_REQUIRED');
  for(const [field,max]of [['elapsedMs',15000],['observedPeakRssBytes',201326592],['scratchReservationBytes',67108864],['normalizedBytes',3145728],['thumbnailBytes',262144]])if(!Number.isFinite(f[field])||f[field]<=0||f[field]>max)throw Error('BOUNDARY_POSITIVE_REQUIRED');
  for(const field of ['normalizedSha256','thumbnailSha256'])if(!/^[a-f0-9]{64}$/.test(f[field]))throw Error('BOUNDARY_POSITIVE_REQUIRED');
}
function assertPrivateRoot(info,uid){
  if(!info.isDirectory()||info.uid!==uid||(info.mode&0o077)!==0)throw Error('OWN_ROOT');
}
function errorCode(error){return typeof error?.message==='string'&&/^[A-Z_]{1,80}$/.test(error.message)?error.message:'WHOLE_VIDEO_HARNESS';}
function unitFailure(error,evidence,manifestPin,now=performance.now()){
  const row={kind:'PHASE30_ORIGINAL_BOUNDARY_RESULT',ok:false,error:errorCode(evidence.firstError===undefined?error:{message:evidence.firstError}),calls:evidence.calls.slice(0,22).filter(call=>typeof call==='string'&&/^(?:WORKER_BROKER|WORKER|BROKER_[0-9]|COMMAND_[0-9])$/.test(call)),originalJobClosed:evidence.originalClosed===true,closed:evidence.originalClosed===true,resourceAcceptance:'PENDING'};
  if(/^[a-f0-9]{64}$/.test(manifestPin))row.fixtureManifestSha256=manifestPin;
  if(Number.isFinite(evidence.startedAt)&&Number.isFinite(now)&&now>=evidence.startedAt)row.elapsedMs=Math.floor(now-evidence.startedAt);
  return row;
}
module.exports={assertPrivateRoot,errorCode,unitFailure,assertPositiveBoundary,assertUnitBoundary,verifyUnit,hashFile,copyTree,verifyMembers};
