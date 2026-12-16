'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const script=path.join(__dirname,'ssh-preflight.sh'),source=()=>fs.readFileSync(script,'utf8').replace(/\r\n/g,'\n');
const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'bash';
function denied(args,extra={}){return spawnSync(bash,['--noprofile','--norc',script,...args],{env:{PATH:process.env.PATH,...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),...extra},encoding:'utf8',timeout:3000,windowsHide:true});}
test('dispatch defaults to unchanged read-only and exposes only the two explicit bounded modes',()=>{const workflow=fs.readFileSync(path.join(__dirname,'../../.github/workflows/vps-readonly-preflight.yml'),'utf8');assert.match(workflow,/default: read-only/);assert.match(workflow,/type: choice/);assert.match(workflow,/bounded-resource-namespace/);assert.match(workflow,/bounded-original-video/);});
test('unknown modes and extra arguments reject before credentials or SSH',()=>{for(const args of [['unknown'],['read-only','extra'],['bounded-resource-namespace; id'],['--command=id']]){const r=denied(args);assert.equal(r.status,2,r.stderr);assert.match(r.stderr,/PREFLIGHT_MODE_INVALID/);assert.equal(r.stdout,'');}});
test('transient mode accepts only bounded positive decimal GitHub run identity before credentials',()=>{for(const value of ['', '0','01','-1','../1','1;id','1\n2','1'.repeat(20)]){const r=denied(['bounded-resource-namespace'],{GITHUB_RUN_ID:value,GITHUB_RUN_ATTEMPT:'1'});assert.equal(r.status,2,r.stderr);assert.match(r.stderr,/PREFLIGHT_RUN_ID_INVALID/);}});
test('fixed transient execution retains all requested limits and no privileged fallback',()=>{const t=source();for(const property of ['CPUQuota=100%','MemoryMax=512M','MemorySwapMax=0','TasksMax=64','RuntimeMaxSec=10s','TimeoutStopSec=1s','SendSIGKILL=yes','KillMode=control-group','NoNewPrivileges=yes'])assert.ok(t.includes(property),property);assert.match(t,/--user/);assert.match(t,/--collect/);assert.doesNotMatch(t,/\bsudo\b|--privileged|unshare[^\n]*\|\| true/);});

test('the original read-only remote payload remains byte-equivalent',()=>{
  const body=source().split("<<'REMOTE'\n")[1].split('\nREMOTE')[0];
  assert.equal(crypto.createHash('sha256').update(body).digest('hex'),'093755bff5102df8054e446a379206805d93b79debb2d35a61e8f3f7824e3370');
});
const os=require('node:os');
function simulatedRemote(scenario){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'preflight-test-')),posix=dir.replaceAll('\\','/');
  const body=source().split("<<'RESOURCE_REMOTE'\n")[1].split('\nRESOURCE_REMOTE')[0].replaceAll('/sys/fs/cgroup$expected',posix+'/cgroup');
  const setup=String.raw`
set -euo pipefail
scenario=$1
set -- 123 1
calls='`+posix+String.raw`/calls'
state=initial
id(){ case "$1" in -un) echo cdnn-deploy;; -u) echo 1000;; *) return 1;; esac; }
timeout(){ shift; shift; "$@"; }
readlink(){ echo 'pid:[123]'; }
systemctl(){
  if [[ "$2" == stop ]]; then echo stop >> "$calls"; state=collected; return 0; fi
  if [[ "$scenario" == collision ]]; then echo loaded; return 0; fi
  if [[ "$scenario" == unknown && "$state" == attempted ]]; then return 1; fi
  if [[ "$state" == attempted ]]; then
    if [[ "$scenario" == impostor ]]; then echo 'Description=other'; return 0; fi
    printf '%s\n' 'LoadState=loaded' "Description=$marker" 'Transient=yes' "ControlGroup=$expected"; return 0
  fi
  if [[ "$*" == *'--property=LoadState --value'* ]]; then echo not-found; else printf '%s\n' 'LoadState=not-found' 'Description=fixture' 'Transient=no' 'ControlGroup='; fi
  if [[ "$scenario" == collected-zero ]]; then return 0; fi
  return 4
}
systemd-run(){
  state=attempted
  echo start >> "$calls"
  for required in --property=CPUQuota=100% --property=MemoryMax=512M --property=MemorySwapMax=0 --property=TasksMax=64 --property=RuntimeMaxSec=10s --property=KillMode=control-group --property=NoNewPrivileges=yes; do
    found=0; for arg in "$@"; do [[ "$arg" != "$required" ]] || found=1; done
    [[ "$found" == 1 ]] || return 99
  done
  if [[ "$scenario" == residual ]]; then
    mkdir -p '`+posix+String.raw`/cgroup'
    printf '42\n' > '`+posix+String.raw`/cgroup/cgroup.procs'
    printf 'populated 1\n' > '`+posix+String.raw`/cgroup/cgroup.events'
  fi
  if [[ "$scenario" == collected || "$scenario" == collected-zero ]]; then state=collected; fi
  [[ "$scenario" != failed ]]
}
`;
  const file=path.join(dir,'remote.sh');fs.writeFileSync(file,setup+body);
  try{const result=spawnSync(bash,['--noprofile','--norc',file,scenario],{encoding:'utf8',timeout:3000,windowsHide:true});return {...result,calls:fs.existsSync(path.join(dir,'calls'))?fs.readFileSync(path.join(dir,'calls'),'utf8'):''};}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
}
test('bounded unit completion and failure both verify cleanup',()=>{
  const good=simulatedRemote('success');assert.equal(good.status,0,good.stderr);assert.match(good.stdout,/RESOURCE_CLEANUP=PASS/);assert.equal(good.calls,'start\nstop\n');
  const failed=simulatedRemote('failed');assert.equal(failed.status,1,failed.stderr);assert.match(failed.stderr,/unsupported-limit-or-namespace-or-unit/);assert.match(failed.stdout,/RESOURCE_CLEANUP=PASS/);assert.equal(failed.calls,'start\nstop\n');
});
test('collected units accept realistic multi-field absence with status 4 or 0 without stopping',()=>{
  for(const scenario of ['collected','collected-zero']){const result=simulatedRemote(scenario);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/RESOURCE_CLEANUP=PASS/);assert.equal(result.calls,'start\n');}
});
test('preexisting units are never started or stopped; uncertain teardown fails closed',()=>{
  const collision=simulatedRemote('collision');assert.equal(collision.status,1);assert.equal(collision.calls,'');assert.match(collision.stderr,/unit-collision/);
  for(const scenario of ['unknown','residual','impostor']){const result=simulatedRemote(scenario);assert.equal(result.status,1,result.stderr);assert.match(result.stderr,/RESOURCE_CLEANUP=FAILED/);assert.doesNotMatch(result.stdout,/RESOURCE_CLEANUP=PASS/);if(scenario==='impostor')assert.equal(result.calls,'start\n');}
});
function simulatedUnit(scenario){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'preflight-unit-')),posix=dir.replaceAll('\\','/');
  fs.writeFileSync(path.join(dir,'cpu.max'),scenario==='cpu'?'50000 100000\n':'100000 100000\n');
  fs.writeFileSync(path.join(dir,'memory.max'),scenario==='memory'?'max\n':'536870912\n');
  fs.writeFileSync(path.join(dir,'memory.swap.max'),scenario==='swap'?'max\n':'0\n');
  fs.writeFileSync(path.join(dir,'pids.max'),scenario==='tasks'?'max\n':'64\n');
  const body=source().split("<<'UNIT_PROBE' || true\n")[1].split('\nUNIT_PROBE')[0].replace('/sys/fs/cgroup$expected',posix);
  const setup=String.raw`
scenario=$1
set -- fixture.service /fixture 'pid:[1]' 'user:[1]'
cat(){ if [[ "$1" == /proc/self/cgroup ]]; then echo 0::/fixture; else command cat "$@"; fi; }
grep(){ if [[ "$*" == *'/proc/self/status'* ]]; then [[ "$scenario" != nnp ]]; else command grep "$@"; fi; }
timeout(){ shift; shift; "$@"; }
systemctl(){ printf '%s\n' 'RuntimeMaxUSec=10s' 'TimeoutStopUSec=1s' 'SendSIGKILL=yes' 'KillMode=control-group' 'NoNewPrivileges=yes' 'Transient=yes' 'ControlGroup=/fixture'; }
unshare(){ echo NAMESPACE_ATTEMPT; [[ "$scenario" != namespace ]]; }
`;
  const file=path.join(dir,'unit.sh');fs.writeFileSync(file,setup+body);
  try{return spawnSync(bash,['--noprofile','--norc',file,scenario],{encoding:'utf8',timeout:3000,windowsHide:true});}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
}
test('actual cgroup and NoNewPrivileges mismatches reject before attempting namespaces',()=>{
  for(const scenario of ['cpu','memory','swap','tasks','nnp']){const result=simulatedUnit(scenario);assert.notEqual(result.status,0,scenario);assert.doesNotMatch(result.stdout,/NAMESPACE_ATTEMPT|RESOURCE_PROOF=PASS/);}
  const failed=simulatedUnit('namespace');assert.notEqual(failed.status,0);assert.match(failed.stdout,/NAMESPACE_ATTEMPT/);assert.doesNotMatch(failed.stdout,/RESOURCE_PROOF=PASS/);
  const good=simulatedUnit('success');assert.equal(good.status,0,good.stderr);assert.match(good.stdout,/RESOURCE_PROOF=PASS/);
});
test('both fixed remote programs parse with Bash without execution',()=>{
  for(const marker of ['RESOURCE_REMOTE','UNIT_PROBE']){
    const body=source().split("<<'"+marker+"'"+(marker==='UNIT_PROBE'?' || true':'')+'\n')[1].split('\n'+marker)[0];
    const result=spawnSync(bash,['--noprofile','--norc','-n'],{input:body,encoding:'utf8',timeout:3000,windowsHide:true});
    assert.equal(result.status,0,result.stderr);
  }
});
