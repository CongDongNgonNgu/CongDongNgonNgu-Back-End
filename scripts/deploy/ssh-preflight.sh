#!/usr/bin/env bash
set -euo pipefail
umask 077
mode=${1:-read-only}
if (( $# > 1 )) || [[ "$mode" != read-only && "$mode" != bounded-resource-namespace ]]; then
  printf 'PREFLIGHT_MODE_INVALID\n' >&2; exit 2
fi
if [[ "$mode" == bounded-resource-namespace ]]; then
  if [[ ! "${GITHUB_RUN_ID:-}" =~ ^[1-9][0-9]{0,17}$ || ! "${GITHUB_RUN_ATTEMPT:-}" =~ ^[1-9][0-9]{0,17}$ ]]; then
    printf 'PREFLIGHT_RUN_ID_INVALID\n' >&2; exit 2
  fi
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
