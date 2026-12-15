#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${CDNN_SSH_PRIVATE_KEY:?Existing production SSH key is missing}"
: "${CDNN_KNOWN_HOSTS:?Existing pinned host key is missing}"
[[ "$CDNN_SSH_USER" == cdnn-deploy && "$CDNN_SSH_HOST" == 103.173.226.189 ]]
scratch=$(mktemp -d)
trap 'rm -f -- "$scratch/key" "$scratch/known_hosts"; rmdir -- "$scratch"' EXIT
printf '%s\n' "$CDNN_SSH_PRIVATE_KEY" > "$scratch/key"
printf '%s\n' "$CDNN_KNOWN_HOSTS" > "$scratch/known_hosts"
unset CDNN_SSH_PRIVATE_KEY CDNN_KNOWN_HOSTS
ssh-keygen -y -P '' -f "$scratch/key" > /dev/null
ssh-keygen -F "$CDNN_SSH_HOST" -f "$scratch/known_hosts" > /dev/null
ssh -i "$scratch/key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o "UserKnownHostsFile=$scratch/known_hosts" "$CDNN_SSH_USER@$CDNN_SSH_HOST" 'bash -seu' <<'REMOTE'
test "$(id -un)" = cdnn-deploy
printf 'SSH_EXISTING_SECRETS=PASS\n'
command -v node
node --version
command -v npm
command -v pm2 || true
node <<'NODE'
const fs=require('node:fs'),os=require('node:os'),{execFileSync}=require('node:child_process');
// Read-only feasibility facts only: no environment contents, process arguments,
// database connections, provider calls, service changes or filesystem writes.
const optional=read=>{try{return read();}catch{return null;}};
const cpuLimit=optional(()=>fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim());
const memoryLimit=optional(()=>fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim());
const processes=optional(()=>execFileSync('ps',['-eo','comm=,rss='],{encoding:'utf8',timeout:5000,maxBuffer:131072}).trim().split('\n').map(line=>{const match=/^(.*?)\s+(\d+)$/.exec(line.trim());if(!match)throw Error('UNKNOWN_PS_ROW');return {name:match[1],rss:Number(match[2])*1024};}));
const listen=optional(()=>execFileSync('ss',['-ltnH'],{encoding:'utf8',timeout:5000,maxBuffer:65536}).trim().split('\n').map(line=>Number(line.trim().split(/\s+/)[3]?.split(':').pop())));
const disks=optional(()=>{const value=fs.statfsSync('/var/www/congdongngonngu');return {availableBytes:Number(value.bavail)*Number(value.bsize),totalBytes:Number(value.blocks)*Number(value.bsize)};});
console.log(JSON.stringify({readonlyTestFeasibility:{cpuThreads:os.availableParallelism(),loadAverage:os.loadavg(),memoryTotalBytes:os.totalmem(),memoryFreeBytes:os.freemem(),memoryAvailableBytes:optional(()=>Number(fs.readFileSync('/proc/meminfo','utf8').match(/^MemAvailable:\s+(\d+) kB$/m)?.[1])*1024),cpuLimit,memoryLimit,cgroupControllers:optional(()=>fs.readFileSync('/sys/fs/cgroup/cgroup.controllers','utf8').trim()),cgroupWritable:optional(()=>{fs.accessSync('/sys/fs/cgroup',fs.constants.W_OK);return true;})===true,processes:processes?{total:processes.length,node:processes.filter(p=>p.name==='node').length,postgres:processes.filter(p=>p.name==='postgres').length,nginx:processes.filter(p=>p.name==='nginx').length,totalRssBytes:processes.reduce((sum,p)=>sum+p.rss,0)}:null,portsObservedAvailable:listen?Object.fromEntries([3202,4321,4322].map(port=>[port,!listen.includes(port)])):null,disk:disks,testEnvironmentFiles:['/var/www/congdongngonngu/backend/.env.test','/var/www/congdongngonngu/test/backend/.env'].map(file=>({path:file,exists:fs.existsSync(file)})),productionMutation:false,applicationCredentialValuesRead:false,providersContacted:false}}));
// Fixed read-only follow-up: inherited cgroup limits and available isolation tools.
const command=(name,args=[])=>optional(()=>execFileSync(name,args,{encoding:'utf8',timeout:5000,maxBuffer:16384}).trim());
const uid=os.userInfo().uid;
const processGroup=optional(()=>fs.readFileSync('/proc/self/cgroup','utf8').split('\n').find(line=>line.startsWith('0::'))?.slice(3));
const cgroupAncestry=[];
if(processGroup&&processGroup.startsWith('/')&&!processGroup.split('/').includes('..')){
 let suffix=processGroup;
 for(let depth=0;depth<16;depth++){
  const base='/sys/fs/cgroup'+(suffix==='/'?'':suffix);
  cgroupAncestry.push({path:suffix,cpuMax:optional(()=>fs.readFileSync(base+'/cpu.max','utf8').trim()),memoryMax:optional(()=>fs.readFileSync(base+'/memory.max','utf8').trim()),writable:optional(()=>{fs.accessSync(base,fs.constants.W_OK);return true;})===true});
  if(suffix==='/')break;suffix=require('node:path').posix.dirname(suffix);
 }
}
const toolNames=['systemd-run','systemctl','prlimit','unshare','bwrap','timeout','taskset','docker','podman','cc','ffmpeg','ffprobe'];
const tools=Object.fromEntries(toolNames.map(name=>[name,command('/bin/sh',['-c','command -v '+name])]));
console.log(JSON.stringify({readonlyIsolationFacts:{glibc:command('getconf',['GNU_LIBC_VERSION']),tools,cgroupAncestry,userServiceActive:command('systemctl',['is-active','user@'+uid+'.service']),userServiceDelegate:command('systemctl',['show','user@'+uid+'.service','--property=Delegate','--value']),userManagerState:command('systemctl',['--user','is-system-running']),productionMutation:false,applicationCredentialValuesRead:false,providersContacted:false}}));
for(const app of ['backend','frontend']){
 const base='/var/www/congdongngonngu/'+app;
 const report={app};
 for(const name of ['','.releases','dist']){
  try{const s=fs.lstatSync(base+(name?'/'+name:''));report[name||'base']={type:s.isSymbolicLink()?'symlink':s.isDirectory()?'directory':'other',uid:s.uid,mode:(s.mode&511).toString(8),target:s.isSymbolicLink()?fs.realpathSync(base+'/'+name):undefined};}
  catch(e){report[name||'base']={error:e.code};}
 }
 try{report.sourceSha=fs.readFileSync(base+'/.source-sha','utf8').trim();}catch{}
 try{report.activeReleaseSha=fs.readFileSync(fs.realpathSync(base+'/dist')+'/../.source-sha','utf8').trim();}catch{}
 if(app==='backend'){
  try{const s=fs.lstatSync(base+'/.env');report.envMetadata={regular:s.isFile(),symlink:s.isSymbolicLink(),uid:s.uid,mode:(s.mode&511).toString(8)};}catch(e){report.envMetadata={error:e.code};}
 }
 console.log(JSON.stringify(report));
}
for(const name of ['pm2.pid','rpc.sock','dump.pm2','dump.pm2.bak']){
 try{const s=fs.lstatSync('/home/cdnn-deploy/.pm2/'+name);console.log(JSON.stringify({pm2File:name,exists:true,uid:s.uid,mode:(s.mode&511).toString(8)}));}catch(e){console.log(JSON.stringify({pm2File:name,error:e.code}));}
}
NODE
systemctl is-active pm2-cdnn-deploy || true
printf 'READONLY_PREFLIGHT=COMPLETE; NO_RESTART_OR_FILESYSTEM_MUTATION\n'
REMOTE
