#!/usr/bin/env bash
set -euo pipefail
umask 077
mode=${1:-read-only}
if (( $# > 1 )) || [[ "$mode" != read-only-isolation-permission && "$mode" != read-only && "$mode" != bounded-resource-namespace && "$mode" != bounded-original-video ]]; then
  printf 'PREFLIGHT_MODE_INVALID\n' >&2; exit 2
fi
if [[ "$mode" != read-only ]]; then
  if [[ ! "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]{0,17}$ || ! "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]{0,17}$ ]]; then
    printf 'PREFLIGHT_RUN_ID_INVALID\n' >&2; exit 2
  fi
fi
if [[ "$mode" == bounded-original-video ]]; then
  [[ "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch && "${PREFLIGHT_DEV_SHA:-}" =~ ^[a-f0-9]{40}$ && "${PREFLIGHT_CI_RUN_ID:-}" =~ ^[1-9][0-9]{0,17}$ ]] || { printf 'PREFLIGHT_VIDEO_SOURCE_INVALID\n' >&2; exit 2; }
  [[ "${PREFLIGHT_BUNDLE_TAR_SHA256:-}" =~ ^[a-f0-9]{64}$ && "${PREFLIGHT_FIXTURE_MANIFEST_SHA256:-}" =~ ^[a-f0-9]{64}$ && "${PREFLIGHT_BUNDLE_TAR:-}" == /* && -f "$PREFLIGHT_BUNDLE_TAR" && ! -L "$PREFLIGHT_BUNDLE_TAR" ]] || { printf 'PREFLIGHT_BUNDLE_INVALID\n' >&2; exit 2; }
  [[ "$(stat -c %s "$PREFLIGHT_BUNDLE_TAR")" -le 201326592 && "$(sha256sum "$PREFLIGHT_BUNDLE_TAR" | cut -d' ' -f1)" == "$PREFLIGHT_BUNDLE_TAR_SHA256" ]] || { printf 'PREFLIGHT_BUNDLE_INVALID\n' >&2; exit 2; }
fi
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
# BEGIN READONLY ISOLATION PERMISSION
if [[ "$mode" == read-only-isolation-permission ]]; then
  # Listing permission never starts a root service or changes host configuration.
  timeout --signal=TERM --kill-after=2s 20s ssh -i "$scratch/key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o "UserKnownHostsFile=$scratch/known_hosts" "$CDNN_SSH_USER@$CDNN_SSH_HOST" 'node' <<'ISOLATION_PERMISSION_REMOTE'
const {execFileSync}=require('node:child_process');
let status='UNAVAILABLE';
try {
  execFileSync('/usr/bin/sudo',['-n','-l','--','/usr/bin/systemd-run',
    '--unit=cdnn-phase30-test-permission','--collect','--wait','--pipe','--quiet',
    '--property=DynamicUser=yes','--property=ProtectSystem=strict','--property=ProtectHome=yes',
    '--property=PrivateTmp=yes','--property=NoNewPrivileges=yes','--property=CPUQuota=100%',
    '--property=MemoryMax=512M','--property=MemorySwapMax=0','--property=TasksMax=64',
    '--property=RuntimeMaxSec=600s','/usr/bin/true'],
    {env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},timeout:5000,killSignal:'SIGKILL',maxBuffer:4096,stdio:['ignore','ignore','ignore']});
  status='ALLOWED_CANDIDATE_ONLY';
} catch(error) { if(error?.status===1)status='DENIED_OR_REQUIRES_INTERACTION'; }
console.log(JSON.stringify({readonlyIsolatedTestPermission:{status,executedPrivilegedCommand:false,createdUnit:false,changedConfiguration:false,applicationCredentialValuesRead:false,scope:'PERMISSION_LIST_ONLY_NOT_CONTAINMENT_OR_RUNTIME_PROOF'}}));
ISOLATION_PERMISSION_REMOTE
  exit 0
fi
# END READONLY ISOLATION PERMISSION
if [[ "$mode" == read-only ]]; then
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
// BEGIN READONLY PROJECT TEST STATE
// A running user manager during SSH does not prove survival after logout.
const lingerValue=command('loginctl',['show-user',String(uid),'--property=Linger','--value']);
const linger=lingerValue==='yes'?'ENABLED':lingerValue==='no'?'DISABLED':'UNKNOWN';
const websiteRoute=optional(()=>{
 const file='/etc/nginx/sites-available/cdnn';
 if(fs.realpathSync('/etc/nginx/sites-enabled/cdnn')!==file)return 'UNKNOWN';
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);
  if(!s.isFile()||s.uid!==0||s.nlink!==1||(s.mode&0o022)!==0||s.size<1||s.size>65536)return 'UNKNOWN';
  const buffer=Buffer.alloc(65537),length=fs.readSync(fd,buffer,0,buffer.length,0);
  if(length!==s.size)return 'UNKNOWN';
  const text=buffer.subarray(0,length).toString('utf8');
  const names=[...text.matchAll(/^\s*server_name\s+([^;]+);/gm)].flatMap(m=>m[1].trim().split(/\s+/));
  if(!names.length||names.some(n=>!['congdongngonngu.vn','www.congdongngonngu.vn','api.congdongngonngu.vn'].includes(n)))return 'UNKNOWN';
  const begin='# BEGIN CDNN_PHASE30_TEST_ROUTE',end='# END CDNN_PHASE30_TEST_ROUTE';
  if(!text.includes(begin)&&!text.includes(end))return 'NO_OWNED_MARKER';
  if(text.split(begin).length!==2||text.split(end).length!==2||text.indexOf(end)<text.indexOf(begin))return 'UNKNOWN';
  const marked=text.split(begin)[1].split(end)[0];
  return marked.includes('location ^~ /api/v1/ {')&&marked.includes('proxy_pass http://127.0.0.1:4321;')?'MARKED_LOOPBACK_4321_CANDIDATE':'UNKNOWN';
 }finally{fs.closeSync(fd);}
});
console.log(JSON.stringify({readonlyProjectTestState:{uid,linger,websiteRoute:websiteRoute??'UNKNOWN',port4321Available:listen?!listen.includes(4321):null,scope:'CONFIGURATION_OBSERVATION_NOT_RUNTIME_OR_BROWSER_ACCEPTANCE',productionMutation:false,serviceLifecycleAction:false,applicationCredentialValuesRead:false}}));
// END READONLY PROJECT TEST STATE
// BEGIN READONLY DOCKER FEASIBILITY
// Never touch the socket unless the already-running system service is active.
const dockerEnvironment={PATH:'/usr/bin:/bin',HOME:'/nonexistent/phase30-readonly-home',DOCKER_CONFIG:'/nonexistent/phase30-readonly-docker'};
const dockerRead=(file,args)=>execFileSync(file,args,{encoding:'utf8',timeout:5000,killSignal:'SIGKILL',maxBuffer:16384,env:dockerEnvironment,stdio:['ignore','pipe','pipe']});
let dockerFacts={status:'NOT_ASSESSED'};
let dockerActive=false;
try{const active=dockerRead('/usr/bin/systemctl',['is-active','docker.service']);dockerActive=active==='active\n'||active==='active';}catch{}
let dockerConfigAbsent=false;
if(dockerActive){try{fs.lstatSync('/nonexistent/phase30-readonly-docker');}catch(error){dockerConfigAbsent=error?.code==='ENOENT';}}
if(dockerActive&&dockerConfigAbsent){
 try{
  const format='{"ServerVersion":{{json .ServerVersion}},"CgroupVersion":{{json .CgroupVersion}},"CgroupDriver":{{json .CgroupDriver}},"Driver":{{json .Driver}},"SecurityOptions":{{json .SecurityOptions}}}';
  const raw=dockerRead('/usr/bin/docker',['--host','unix:///var/run/docker.sock','--config','/nonexistent/phase30-readonly-docker','info','--format',format]);
  if(typeof raw!=='string'||Buffer.byteLength(raw)>16384)throw Error('UNSUPPORTED');
  const value=JSON.parse(raw),keys=['ServerVersion','CgroupVersion','CgroupDriver','Driver','SecurityOptions'];
  if(!value||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k))||typeof value.ServerVersion!=='string'||!/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[a-z0-9.-]{1,24})?$/.test(value.ServerVersion)||!['1','2'].includes(value.CgroupVersion)||!['systemd','cgroupfs'].includes(value.CgroupDriver)||!['overlay2','overlayfs','fuse-overlayfs','btrfs','zfs','vfs','devicemapper','aufs'].includes(value.Driver)||!Array.isArray(value.SecurityOptions)||value.SecurityOptions.length>16)throw Error('UNSUPPORTED');
  const security={seccomp:false,apparmor:false,selinux:false,rootless:false,cgroupns:false,noNewPrivileges:false};
  for(const option of value.SecurityOptions){
   if(typeof option!=='string'||option.length>128)throw Error('UNSUPPORTED');
   const match=/^name=(seccomp|apparmor|selinux|rootless|cgroupns|no-new-privileges)(?:,profile=(?:builtin|unconfined))?$/.exec(option);
   if(!match)throw Error('UNSUPPORTED');
   // Unconfined seccomp is not an enabled filter.
   security[match[1]==='no-new-privileges'?'noNewPrivileges':match[1]]=!(match[1]==='seccomp'&&option.endsWith(',profile=unconfined'));
  }
  dockerFacts={status:'ASSESSED',serverVersion:value.ServerVersion,cgroupVersion:value.CgroupVersion,cgroupDriver:value.CgroupDriver,storageDriver:value.Driver,security};
 }catch(error){
  const code=error?.code,stderr=typeof error?.stderr==='string'?error.stderr:Buffer.isBuffer(error?.stderr)?error.stderr.toString('utf8'):'';
  dockerFacts={status:code==='ETIMEDOUT'?'TIMEOUT':code==='EACCES'||code==='EPERM'||stderr.length<=16384&&/permission denied/i.test(stderr)?'PERMISSION':'UNSUPPORTED'};
 }
}
console.log(JSON.stringify({readonlyDockerFeasibility:{...dockerFacts,scope:'READONLY_DAEMON_FACTS_NOT_ISOLATION_OR_ACTIVATION_APPROVAL',productionMutation:false,applicationCredentialValuesRead:false,providersContacted:false}}));
// END READONLY DOCKER FEASIBILITY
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
exit 0
fi

if [[ "$mode" == bounded-original-video ]]; then
  # Control program is from the main checkout. The software bytes came only from
  # the workflow's exact successful current-dev SHA; no arbitrary source input.
  remote=$(
    cat <<'VIDEO_REMOTE_HEAD'
set -Eeuo pipefail
umask 077
[[ $# == 4 && "$1" =~ ^[1-9][0-9]{0,17}$ && "$2" =~ ^[1-9][0-9]{0,17}$ && "$3" =~ ^[a-f0-9]{64}$ && "$4" =~ ^[a-f0-9]{64}$ ]]
[[ "$(id -un)" == cdnn-deploy ]]
uid=$(id -u); [[ "$uid" =~ ^[1-9][0-9]*$ ]]
export XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus"
unit="cdnn-phase30-video-$1-$2.service"
expected="/user.slice/user-$uid.slice/user@$uid.service/app.slice/$unit"
cgroup="/sys/fs/cgroup$expected"
marker="phase30-original-video:$1:$2"
root= owned=0
safe_root(){ [[ "$root" =~ ^/tmp/phase30-whole-video-unit-[0-9]+-[0-9]+\.[[:alnum:]]{6}$ && -d "$root" && ! -L "$root" && "$(readlink -f "$root")" == "$root" && "$(stat -c %u "$root")" == "$uid" ]]; }
cleanup(){
  result=$?; trap - EXIT HUP INT TERM
  query_status=0
  identity=$(timeout --kill-after=1s 4s systemctl --user show "$unit" --property=LoadState,Description,Transient,ControlGroup 2>/dev/null) || query_status=$?
  load=unknown; while IFS='=' read -r key value; do [[ "$key" != LoadState ]] || load=$value; done <<< "$identity"
  if [[ "$query_status" != 0 && !( "$query_status" == 4 && "$load" == not-found ) ]]; then printf 'VIDEO_CLEANUP=FAILED; reason=unit-query\n' >&2; exit 1; fi
  if [[ "$load" != not-found ]]; then
    [[ "$owned" == 1 ]] || { printf 'VIDEO_CLEANUP=FAILED; reason=foreign-unit\n' >&2; exit 1; }
    for required in "Description=$marker" 'Transient=yes' "ControlGroup=$expected"; do grep -Fxq "$required" <<< "$identity" || { printf 'VIDEO_CLEANUP=FAILED; reason=unit-identity\n' >&2; exit 1; }; done
    timeout --kill-after=1s 4s systemctl --user kill --kill-whom=all --signal=SIGKILL "$unit" >/dev/null 2>&1 || true
    timeout --kill-after=1s 4s systemctl --user stop "$unit" >/dev/null 2>&1 || true
  fi
  query_status=0
  load=$(timeout --kill-after=1s 4s systemctl --user show "$unit" --property=LoadState --value 2>/dev/null) || query_status=$?
  [[ ( "$query_status" == 0 || "$query_status" == 4 ) && "$load" == not-found ]] || { printf 'VIDEO_CLEANUP=FAILED; reason=unit-not-collected\n' >&2; exit 1; }
  if [[ -d "$cgroup" ]] && { [[ ! -r "$cgroup/cgroup.events" || ! -r "$cgroup/cgroup.procs" ]] || [[ -n "$(cat "$cgroup/cgroup.procs")" ]] || ! grep -qx 'populated 0' "$cgroup/cgroup.events"; }; then printf 'VIDEO_CLEANUP=FAILED; reason=cgroup-not-empty\n' >&2; exit 1; fi
  if [[ -n "$root" ]]; then safe_root || { printf 'VIDEO_CLEANUP=FAILED; reason=stage-identity\n' >&2; exit 1; }; rm -rf -- "$root"; [[ ! -e "$root" ]] || exit 1; fi
  printf 'VIDEO_CLEANUP=PASS; residualProcesses=0; ownedStageRemoved=true\n'
  exit "$result"
}
query_status=0
load=$(timeout --kill-after=1s 4s systemctl --user show "$unit" --property=LoadState --value 2>/dev/null) || query_status=$?
[[ ( "$query_status" == 0 || "$query_status" == 4 ) && "$load" == not-found && ! -e "$cgroup" ]] || { printf 'VIDEO_UNIT_COLLISION_OR_UNKNOWN\n' >&2; exit 1; }
trap cleanup EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
root=$(mktemp -d "/tmp/phase30-whole-video-unit-$1-$2.XXXXXX"); safe_root
head -c 201326593 > "$root/bundle.tgz"
[[ "$(stat -c %s "$root/bundle.tgz")" -le 201326592 && "$(sha256sum "$root/bundle.tgz" | cut -d' ' -f1)" == "$3" ]]
read -r -d '' probe <<'UNIT_VIDEO' || true
set -Eeuo pipefail
stage=unit-membership; trap 'printf "VIDEO_STAGE_FAIL=%s\n" "$stage" >&2' ERR
unit=$1; expected=$2; root=$3; fixture=$4; archive=$5
[[ "$(cat /proc/self/cgroup)" == "0::$expected" ]]
cgroup="/sys/fs/cgroup$expected"
stage=applied-resource-controls
read -r quota period < "$cgroup/cpu.max"
[[ "$quota" =~ ^[1-9][0-9]*$ && "$period" =~ ^[1-9][0-9]*$ && "$quota" == "$period" ]]
[[ "$(cat "$cgroup/memory.max")" == 536870912 && "$(cat "$cgroup/memory.swap.max")" == 0 && "$(cat "$cgroup/pids.max")" == 64 ]]
grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
properties=$(timeout --kill-after=1s 2s systemctl --user show "$unit" --property=RuntimeMaxUSec,TimeoutStopUSec,SendSIGKILL,KillMode,NoNewPrivileges,Transient,ControlGroup)
for required in 'RuntimeMaxUSec=1min' 'TimeoutStopUSec=1s' 'SendSIGKILL=yes' 'KillMode=control-group' 'NoNewPrivileges=yes' 'Transient=yes' "ControlGroup=$expected"; do grep -Fxq "$required" <<< "$properties"; done
stage=bundle-inventory
python3 - extract "$root/bundle.tgz" "$root" "$archive" <<'BUNDLE_VALIDATOR'
VIDEO_REMOTE_HEAD
    cat "$(dirname "${BASH_SOURCE[0]}")/offline-video-bundle.py"
    cat <<'VIDEO_REMOTE_TAIL'
BUNDLE_VALIDATOR
[[ "$(sha256sum "$root/fixture.json" | cut -d' ' -f1)" == "$fixture" ]]
stage=original-video
code=0
"$root/runtime/node" "$root/harness.cjs" --unit-boundary-init "$root" "$unit" "$fixture" | head -c 65537 > "$root/result.jsonl" || code=$?
if [[ "$(stat -c %s "$root/result.jsonl")" -le 65536 ]]; then cat "$root/result.jsonl"; else printf 'VIDEO_RESULT_OVERSIZED\n' >&2; exit 1; fi
[[ "$code" == 0 ]]
"$root/runtime/node" - "$root/result.jsonl" "$fixture" "$root/unit-boundary.cjs" <<'VIDEO_RESULT'
const fs=require('node:fs'),a=require('node:assert/strict');
const lines=fs.readFileSync(process.argv[2],'utf8').trim().split('\n');a.equal(lines.length,1);const r=JSON.parse(lines[0]);
a.equal(r.kind,'PHASE30_ORIGINAL_BOUNDARY_RESULT');a.equal(r.mode,'whole-boundary');a.equal(r.ok,true);a.equal(r.closed,true);a.equal(r.originalJobClosed,true);a.equal(r.fixtureManifestSha256,process.argv[3]);a.equal(r.resourceAcceptance,'PENDING');
require(process.argv[4]).assertPositiveBoundary(r);
a.equal(r.boundaryFacts.scope,'OFFLINE_ORIGINAL_PROCESSOR_ONLY_NOT_HTTP_SQL_PROVIDER_OR_DEPLOYED_ACCEPTANCE');
VIDEO_RESULT
peak=UNKNOWN; cpu=UNKNOWN
if [[ -r "$cgroup/memory.peak" ]]; then read -r value < "$cgroup/memory.peak"; [[ ! "$value" =~ ^[0-9]{1,20}$ ]] || peak=$value; fi
if [[ -r "$cgroup/cpu.stat" ]]; then value=$(head -c 4096 "$cgroup/cpu.stat" | awk '$1=="usage_usec" && $2~/^[0-9]+$/ {print $2}'); [[ ! "$value" =~ ^[0-9]{1,20}$ ]] || cpu=$value; fi
printf 'OFFLINE_UNIT_RESOURCE_OBSERVATION memoryPeakBytes=%s cpuUsageUsec=%s scope=WHOLE_UNIT_NOT_API_OR_FFMPEG_EXCLUSIVE\n' "$peak" "$cpu"
printf 'OFFLINE_VIDEO_UNIT=PASS; deployedAcceptance=NOT_PROVEN\n'
UNIT_VIDEO
owned=1
timeout --kill-after=2s 66s systemd-run --user --wait --pipe --collect --quiet --unit="$unit" --slice=app.slice --description="$marker" \
  --property=CPUQuota=100% --property=MemoryMax=512M --property=MemorySwapMax=0 --property=TasksMax=64 \
  --property=RuntimeMaxSec=60s --property=TimeoutStopSec=1s --property=SendSIGKILL=yes --property=KillMode=control-group --property=NoNewPrivileges=yes \
  /usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  /bin/bash --noprofile --norc -ceu "$probe" bash "$unit" "$expected" "$root" "$4" "$3"
VIDEO_REMOTE_TAIL
  )
  remote_quoted=${remote//\'/\'\"\'\"\'}
  printf -v command "/usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C /bin/bash --noprofile --norc -ceu '%s' bash '%s' '%s' '%s' '%s'" "$remote_quoted" "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT" "$PREFLIGHT_BUNDLE_TAR_SHA256" "$PREFLIGHT_FIXTURE_MANIFEST_SHA256"
  printf 'OFFLINE_VIDEO_SOURCE=%s; successfulDevPushCI=%s\n' "$PREFLIGHT_DEV_SHA" "$PREFLIGHT_CI_RUN_ID"
  timeout --signal=TERM --kill-after=5s 180s ssh -i "$scratch/key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o "UserKnownHostsFile=$scratch/known_hosts" "$CDNN_SSH_USER@$CDNN_SSH_HOST" "$command" < "$PREFLIGHT_BUNDLE_TAR"
  exit 0
fi

# This opt-in mode creates one bounded transient user unit. It is not read-only.
timeout --signal=TERM --kill-after=5s 45s ssh -i "$scratch/key" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o "UserKnownHostsFile=$scratch/known_hosts" "$CDNN_SSH_USER@$CDNN_SSH_HOST" "/usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C /bin/bash --noprofile --norc -seu -s -- $GITHUB_RUN_ID $GITHUB_RUN_ATTEMPT" <<'RESOURCE_REMOTE'
[[ $# == 2 && "$1" =~ ^[1-9][0-9]{0,17}$ && "$2" =~ ^[1-9][0-9]{0,17}$ ]]
[[ "$(id -un)" == cdnn-deploy ]]
uid=$(id -u)
[[ "$uid" =~ ^[1-9][0-9]*$ ]]
export PATH=/usr/bin:/bin LANG=C LC_ALL=C
export XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus"
unit="cdnn-phase30-feasibility-$1-$2.service"
expected="/user.slice/user-$uid.slice/user@$uid.service/app.slice/$unit"
cgroup="/sys/fs/cgroup$expected"
marker="phase30-resource-prerequisite:$1:$2"
owned=0
cleanup() {
  result=$?
  trap - EXIT HUP INT TERM
  if [[ "$owned" == 1 ]]; then
    # Match this run's marker and cgroup before stopping anything after creation.
    query_status=0
    identity=$(timeout --kill-after=1s 4s systemctl --user show "$unit" --property=LoadState,Description,Transient,ControlGroup 2>/dev/null) || query_status=$?
    load=unknown
    while IFS='=' read -r key value; do
      if [[ "$key" == LoadState ]]; then load=$value; fi
    done <<< "$identity"
    if [[ "$query_status" != 0 && !( "$query_status" == 4 && "$load" == not-found ) ]]; then
      printf 'RESOURCE_CLEANUP=FAILED; reason=unit-query-failed\n' >&2; exit 1
    fi
    if [[ "$load" != not-found ]]; then
      for required in "Description=$marker" 'Transient=yes' "ControlGroup=$expected"; do
        if ! grep -Fxq "$required" <<< "$identity"; then
          printf 'RESOURCE_CLEANUP=FAILED; reason=unit-identity-mismatch\n' >&2; exit 1
        fi
      done
      timeout --kill-after=1s 4s systemctl --user stop "$unit" >/dev/null 2>&1 || true
    fi
    query_status=0
    load=$(timeout --kill-after=1s 4s systemctl --user show "$unit" --property=LoadState --value 2>/dev/null) || query_status=$?
    if [[ "$query_status" != 0 && !( "$query_status" == 4 && "$load" == not-found ) ]]; then load=unknown; fi
    if [[ "$load" != not-found ]]; then
      printf 'RESOURCE_CLEANUP=FAILED; reason=unit-not-collected\n' >&2; exit 1
    fi
    if [[ -d "$cgroup" ]] && { [[ ! -r "$cgroup/cgroup.events" || ! -r "$cgroup/cgroup.procs" ]] || [[ -n "$(cat "$cgroup/cgroup.procs")" ]] || ! grep -qx 'populated 0' "$cgroup/cgroup.events"; }; then
      printf 'RESOURCE_CLEANUP=FAILED; reason=cgroup-not-empty\n' >&2; exit 1
    fi
    printf 'RESOURCE_CLEANUP=PASS; unit=%s; residualProcesses=0\n' "$unit"
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
query_status=0
load=$(timeout --kill-after=1s 4s systemctl --user show "$unit" --property=LoadState --value 2>/dev/null) || query_status=$?
if [[ "$query_status" != 0 && !( "$query_status" == 4 && "$load" == not-found ) ]]; then printf 'RESOURCE_PROOF=FAIL; reason=user-manager-unavailable\n' >&2; exit 1; fi
[[ "$load" == not-found && ! -e "$cgroup" ]] || { printf 'RESOURCE_PROOF=FAIL; reason=unit-collision\n' >&2; exit 1; }
read -r -d '' probe <<'UNIT_PROBE' || true
set -Eeuo pipefail
stage=cgroup-membership
trap 'printf "RESOURCE_STAGE_FAIL=%s\\n" "$stage" >&2' ERR
unit=$1
expected=$2
host_pid_ns=$3
host_user_ns=$4
[[ "$(cat /proc/self/cgroup)" == "0::$expected" ]]
cgroup="/sys/fs/cgroup$expected"
stage=applied-cgroup-limits
read -r quota period < "$cgroup/cpu.max"
[[ "$quota" =~ ^[1-9][0-9]*$ && "$period" =~ ^[1-9][0-9]*$ && "$quota" == "$period" ]]
[[ "$(cat "$cgroup/memory.max")" == 536870912 && "$(cat "$cgroup/memory.swap.max")" == 0 && "$(cat "$cgroup/pids.max")" == 64 ]]
stage=no-new-privileges
grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status
stage=applied-unit-properties
properties=$(timeout --kill-after=1s 2s systemctl --user show "$unit" --property=RuntimeMaxUSec,TimeoutStopUSec,SendSIGKILL,KillMode,NoNewPrivileges,Transient,ControlGroup)
for required in 'RuntimeMaxUSec=10s' 'TimeoutStopUSec=1s' 'SendSIGKILL=yes' 'KillMode=control-group' 'NoNewPrivileges=yes' 'Transient=yes' "ControlGroup=$expected"; do
  grep -Fxq "$required" <<< "$properties"
done
# Same rootless mapped-root + PID1 + mounted /proc prerequisites as the harness;
# the nested PID namespace proves the harness's own unshare remains available.
stage=rootless-nested-pid-namespace
unshare --user --map-root-user --pid --fork --mount-proc --kill-child=SIGKILL -- /bin/bash --noprofile --norc -ceu '
  [[ "$(id -u)" == 0 && "$(id -g)" == 0 && "$$" == 1 && "$(readlink /proc/1/ns/pid)" == "$(readlink /proc/self/ns/pid)" ]]
  [[ "$(readlink /proc/self/ns/user)" != "$1" && "$(readlink /proc/self/ns/pid)" != "$2" ]]
  [[ "$(cat /proc/self/cgroup)" == "0::$3" ]]
  grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/self/status
  unshare --pid --fork --mount-proc --kill-child=SIGKILL -- /bin/bash --noprofile --norc -ceu '\''
    [[ "$(id -u)" == 0 && "$$" == 1 && "$(readlink /proc/1/ns/pid)" == "$(readlink /proc/self/ns/pid)" ]]
    [[ "$(readlink /proc/self/ns/pid)" != "$1" && "$(readlink /proc/self/ns/user)" == "$2" ]]
    [[ "$(cat /proc/self/cgroup)" == "0::$3" ]]
  '\'' bash "$(readlink /proc/self/ns/pid)" "$(readlink /proc/self/ns/user)" "$3"
' bash "$host_user_ns" "$host_pid_ns" "$expected"
printf 'RESOURCE_PROOF=PASS; limits=100pctCPU/512MiB/zeroSwap/64Tasks/10s+1sStop; rootlessNestedPID=PASS; nativePipeline=NOT_RUN\n'
UNIT_PROBE
owned=1
if ! timeout --kill-after=1s 16s systemd-run --user --wait --pipe --collect --quiet --unit="$unit" --slice=app.slice --description="$marker" \
  --property=CPUQuota=100% --property=MemoryMax=512M --property=MemorySwapMax=0 \
  --property=TimeoutStopSec=1s --property=SendSIGKILL=yes \
  --property=TasksMax=64 --property=RuntimeMaxSec=10s --property=KillMode=control-group --property=NoNewPrivileges=yes \
  /usr/bin/env -i PATH=/usr/bin:/bin LANG=C LC_ALL=C XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" \
  /bin/bash --noprofile --norc -ceu "$probe" bash "$unit" "$expected" "$(readlink /proc/self/ns/pid)" "$(readlink /proc/self/ns/user)"; then
  printf 'RESOURCE_PROOF=FAIL; reason=unsupported-limit-or-namespace-or-unit\n' >&2
  exit 1
fi
RESOURCE_REMOTE
