'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const script=path.join(__dirname,'ssh-preflight.sh'),source=()=>fs.readFileSync(script,'utf8').replace(/\r\n/g,'\n');
const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'bash';
function denied(args,extra={}){return spawnSync(bash,['--noprofile','--norc',script,...args],{env:{PATH:process.env.PATH,...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),...extra},encoding:'utf8',timeout:3000,windowsHide:true});}
test('dispatch defaults to unchanged read-only and exposes only the two explicit bounded modes',()=>{const workflow=fs.readFileSync(path.join(__dirname,'../../.github/workflows/vps-readonly-preflight.yml'),'utf8');assert.match(workflow,/default: read-only/);assert.match(workflow,/type: choice/);assert.match(workflow,/bounded-resource-namespace/);assert.match(workflow,/bounded-original-video/);});
test('unknown modes and extra arguments reject before credentials or SSH',()=>{for(const args of [['unknown'],['read-only','extra'],['bounded-resource-namespace; id'],['--command=id']]){const r=denied(args);assert.equal(r.status,2,r.stderr);assert.match(r.stderr,/PREFLIGHT_MODE_INVALID/);assert.equal(r.stdout,'');}});
test('transient mode accepts only bounded positive decimal GitHub run identity before credentials',()=>{for(const value of ['', '0','01','-1','../1','1;id','1\n2','1'.repeat(20)]){const r=denied(['bounded-resource-namespace'],{GITHUB_RUN_ID:value,GITHUB_RUN_ATTEMPT:'1'});assert.equal(r.status,2,r.stderr);assert.match(r.stderr,/PREFLIGHT_RUN_ID_INVALID/);}});
test('fixed transient execution retains all requested limits and no privileged fallback',()=>{const t=source();for(const property of ['CPUQuota=100%','MemoryMax=512M','MemorySwapMax=0','TasksMax=64','RuntimeMaxSec=10s','TimeoutStopSec=1s','SendSIGKILL=yes','KillMode=control-group','NoNewPrivileges=yes'])assert.ok(t.includes(property),property);assert.match(t,/--user/);assert.match(t,/--collect/);assert.doesNotMatch(t.replace(/# BEGIN READONLY ISOLATION PERMISSION[\s\S]*?# END READONLY ISOLATION PERMISSION/g,''),/\bsudo\b|--privileged|unshare[^\n]*\|\| true/);});

test('the original read-only payload remains byte-equivalent outside the added observation blocks',()=>{
  const raw=source().split("<<'REMOTE'\n")[1].split('\nREMOTE')[0],start=raw.indexOf('// BEGIN READONLY DOCKER FEASIBILITY\n'),end=raw.indexOf('// END READONLY DOCKER FEASIBILITY\n');
  const withoutDocker=start<0?raw:raw.slice(0,start)+raw.slice(end+'// END READONLY DOCKER FEASIBILITY\n'.length);
  const body=withoutDocker.replace(/\/\/ BEGIN READONLY PROJECT TEST STATE\n[\s\S]*?\/\/ END READONLY PROJECT TEST STATE\n/,'');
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
const vm=require('node:vm');
function dockerFacts(scenario={}){
 const block=source().split('// BEGIN READONLY DOCKER FEASIBILITY\n')[1]?.split('// END READONLY DOCKER FEASIBILITY')[0];assert.ok(block,'bounded Docker block exists');
 const calls=[],logs=[];const value={ServerVersion:'27.5.1',CgroupVersion:'2',CgroupDriver:'systemd',Driver:'overlay2',SecurityOptions:['name=seccomp,profile=builtin','name=apparmor','name=cgroupns']};
 vm.runInNewContext(block,{Buffer,fs:{lstatSync:file=>{assert.equal(file,'/nonexistent/phase30-readonly-docker');if(scenario.configExists)return {};throw scenario.configError??{code:'ENOENT'};}},console:{log:x=>logs.push(JSON.parse(x))},execFileSync:(file,args,options)=>{calls.push({file,args:[...args],options});if(file==='/usr/bin/systemctl'){if(scenario.serviceError)throw scenario.serviceError;return scenario.active??'active\n';}if(scenario.error)throw scenario.error;return scenario.output??JSON.stringify(value);}});
 return {calls,result:logs[0]?.readonlyDockerFeasibility,logs};
}
test('Docker feasibility requires exactly active service before contacting fixed local daemon',()=>{
 for(const active of ['inactive\n','activating\n','active\nextra','active']){const f=dockerFacts({active});assert.equal(f.calls.length,active==='active'?2:1);if(active!=='active')assert.equal(f.result.status,'NOT_ASSESSED');}
 const absent=dockerFacts({serviceError:{code:'ENOENT',stderr:'PRIVATE'}});assert.equal(absent.calls.length,1);assert.equal(absent.result.status,'NOT_ASSESSED');
});
test('Docker read-only info has fixed endpoint, no inherited context/auth and bounded output whitelist',()=>{
 const f=dockerFacts();assert.equal(f.calls.length,2);assert.equal(f.calls[0].file,'/usr/bin/systemctl');assert.deepEqual(f.calls[0].args,['is-active','docker.service']);
 const c=f.calls[1];assert.equal(c.file,'/usr/bin/docker');assert.deepEqual(c.args.slice(0,6),['--host','unix:///var/run/docker.sock','--config','/nonexistent/phase30-readonly-docker','info','--format']);
 assert.equal(c.args.length,7);assert.ok(c.args[6].includes('.ServerVersion'));for(const x of f.calls){assert.equal(x.options.timeout,5000);assert.equal(x.options.killSignal,'SIGKILL');assert.equal(x.options.maxBuffer,16384);assert.equal(x.options.stdio[0],'ignore');assert.deepEqual({...x.options.env},{PATH:'/usr/bin:/bin',HOME:'/nonexistent/phase30-readonly-home',DOCKER_CONFIG:'/nonexistent/phase30-readonly-docker'});}
 assert.equal(f.result.status,'ASSESSED');assert.deepEqual(f.result.security,{seccomp:true,apparmor:true,selinux:false,rootless:false,cgroupns:true,noNewPrivileges:false});assert.equal(f.result.serverVersion,'27.5.1');assert.doesNotMatch(JSON.stringify(f.logs),/SecurityOptions|profile=builtin/);
});
test('Docker errors and invalid responses expose only fixed sanitized classifications',()=>{
 for(const [error,status]of [[{code:'ETIMEDOUT',stderr:'PRIVATE'},'TIMEOUT'],[{code:'EACCES',stderr:'PRIVATE'},'PERMISSION'],[{status:1,stderr:'permission denied PRIVATE'},'PERMISSION'],[{code:'ENOENT',stderr:'PRIVATE'},'UNSUPPORTED']]){const f=dockerFacts({error});assert.equal(f.result.status,status);assert.doesNotMatch(JSON.stringify(f.logs),/PRIVATE/);}
 for(const output of ['not json','x'.repeat(16385),JSON.stringify({ServerVersion:'PRIVATE',CgroupVersion:'2',CgroupDriver:'systemd',Driver:'overlay2',SecurityOptions:[]}),JSON.stringify({ServerVersion:'27.1.0',CgroupVersion:'2',CgroupDriver:'systemd',Driver:'overlay2',SecurityOptions:['PRIVATE']}),JSON.stringify({ServerVersion:'27.1.0',CgroupVersion:'2',CgroupDriver:'systemd',Driver:'overlay2',SecurityOptions:[],HttpProxy:'PRIVATE'})]){const f=dockerFacts({output});assert.equal(f.result.status,'UNSUPPORTED');assert.doesNotMatch(JSON.stringify(f.logs),/PRIVATE/);}
});

test('Docker unknown enums and oversized security lists remain unsupported; unconfined seccomp is false',()=>{
 const base={ServerVersion:'27.5.1',CgroupVersion:'2',CgroupDriver:'systemd',Driver:'overlay2',SecurityOptions:[]};
 for(const patch of [{CgroupVersion:'3'},{CgroupDriver:'PRIVATE'},{Driver:'PRIVATE'},{SecurityOptions:Array(17).fill('name=seccomp')},{SecurityOptions:[null]}]){const f=dockerFacts({output:JSON.stringify({...base,...patch})});assert.equal(f.result.status,'UNSUPPORTED');assert.doesNotMatch(JSON.stringify(f.logs),/PRIVATE/);}
 const f=dockerFacts({output:JSON.stringify({...base,SecurityOptions:['name=seccomp,profile=unconfined','name=rootless','name=no-new-privileges']})});assert.equal(f.result.security.seccomp,false);assert.equal(f.result.security.rootless,true);assert.equal(f.result.security.noNewPrivileges,true);
});
test('complete preflight shell parses without executing any remote program',()=>{const r=spawnSync(bash,['--noprofile','--norc','-n',script],{encoding:'utf8',timeout:3000,windowsHide:true});assert.equal(r.status,0,r.stderr);});

test('Docker never loads an existing or metadata-inaccessible configuration path',()=>{
 for(const scenario of [{configExists:true},{configError:{code:'EACCES'}},{configError:{code:'ELOOP'}}]){const f=dockerFacts(scenario);assert.equal(f.calls.length,1);assert.equal(f.result.status,'NOT_ASSESSED');}
 const absent=dockerFacts({configError:{code:'ENOENT'}});assert.equal(absent.calls.length,2);assert.equal(absent.result.status,'ASSESSED');
});

function isolationPermission(error){
 const block=source().split("<<'ISOLATION_PERMISSION_REMOTE'\n")[1]?.split('\nISOLATION_PERMISSION_REMOTE')[0];
 assert.ok(block);const calls=[],logs=[];
 vm.runInNewContext(block,{require:name=>{assert.equal(name,'node:child_process');return {execFileSync:(file,args,options)=>{calls.push({file,args:[...args],options});if(error)throw error;return undefined;}};},console:{log:x=>logs.push(JSON.parse(x))}});
 return {calls,result:logs[0].readonlyIsolatedTestPermission};
}
test('isolation permission lookup lists one fixed candidate without starting privileged software or leaking output',()=>{
 const {calls,result}=isolationPermission();assert.equal(calls.length,1);
 assert.equal(calls[0].file,'/usr/bin/sudo');assert.deepEqual(calls[0].args.slice(0,4),['-n','-l','--','/usr/bin/systemd-run']);
 assert.equal(calls[0].args.at(-1),'/usr/bin/true');
 assert.deepEqual(JSON.parse(JSON.stringify(calls[0].options.stdio)),['ignore','ignore','ignore']);
 assert.deepEqual(JSON.parse(JSON.stringify(calls[0].options.env)),{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'});
 assert.equal(calls[0].options.timeout,5000);assert.equal(calls[0].options.killSignal,'SIGKILL');
 assert.equal(result.status,'ALLOWED_CANDIDATE_ONLY');assert.equal(result.createdUnit,false);assert.equal(result.executedPrivilegedCommand,false);
});
test('denied, interactive and unknown permission lookups never become isolation proof or disclose command output',()=>{
 for(const error of [{status:1,stderr:'PRIVATE'},{status:2,stdout:'PRIVATE'},{code:'ETIMEDOUT'},{code:'ENOENT'}]){
  const f=isolationPermission(error);assert.equal(f.result.status,error.status===1?'DENIED_OR_REQUIRES_INTERACTION':'UNAVAILABLE');
  assert.equal(f.result.changedConfiguration,false);assert.doesNotMatch(JSON.stringify(f.result),/PRIVATE/);
 }
});

const markedProjectRoute='server {\n server_name congdongngonngu.vn;\n # BEGIN CDNN_PHASE30_TEST_ROUTE\n location ^~ /api/v1/ {\n proxy_pass http://127.0.0.1:4321;\n }\n # END CDNN_PHASE30_TEST_ROUTE\n}\n';
function projectTestState(scenario={}){
 const block=source().split('// BEGIN READONLY PROJECT TEST STATE\n')[1]?.split('// END READONLY PROJECT TEST STATE')[0];assert.ok(block);
 const calls=[],logs=[],text=scenario.text??markedProjectRoute;
 const file='/etc/nginx/sites-available/cdnn';let closed=false,read=false;
 const filesystem={constants:{O_RDONLY:0,O_NOFOLLOW:131072},
  realpathSync:p=>{assert.equal(p,'/etc/nginx/sites-enabled/cdnn');calls.push('realpath');return scenario.foreign?'/etc/nginx/sites-available/unrelated':file;},
  openSync:(p,flags)=>{assert.equal(p,file);assert.equal(flags,131072);calls.push('open');if(scenario.openError)throw Object.assign(Error('PRIVATE_ERROR'),{code:'ELOOP'});return 7;},
  fstatSync:fd=>{assert.equal(fd,7);return {isFile:()=>true,uid:0,nlink:1,mode:0o100644,size:Buffer.byteLength(text),...scenario.stat};},
  readSync:(fd,buffer,offset,length,position)=>{assert.equal(fd,7);assert.equal(length,65537);assert.equal(offset,0);assert.equal(position,0);read=true;if(scenario.readError)throw Error('PRIVATE_ERROR');return Buffer.from(text).copy(buffer);},
  closeSync:fd=>{assert.equal(fd,7);closed=true;},
 };
 vm.runInNewContext(block,{fs:filesystem,Buffer,uid:1001,listen:scenario.listen===undefined?[]:scenario.listen,
  command:(name,args)=>{assert.equal(name,'loginctl');assert.deepEqual([...args],['show-user','1001','--property=Linger','--value']);calls.push('loginctl-read');return 'linger' in scenario?scenario.linger:'yes';},
  optional:fn=>{try{return fn();}catch{return null;}},console:{log:value=>logs.push(JSON.parse(value))},
 });
 return {result:logs[0].readonlyProjectTestState,calls,closed,read};
}

test('project prerequisite inspection distinguishes persistent linger from a live SSH manager',()=>{
 for(const [value,expected]of [['yes','ENABLED'],['no','DISABLED'],[null,'UNKNOWN'],['PRIVATE_UNEXPECTED','UNKNOWN']]){
  const {result,calls}=projectTestState({linger:value});assert.equal(result.linger,expected);
  assert.equal(result.uid,1001);assert.equal(result.productionMutation,false);assert.equal(result.serviceLifecycleAction,false);
  assert.equal(result.applicationCredentialValuesRead,false);assert.equal(calls.filter(x=>x==='loginctl-read').length,1);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|acceptance.*PASS/i);
 }
});

test('project route observation reports only scoped candidates, never configuration or secret values',()=>{
 const good=projectTestState({text:markedProjectRoute+'# PRIVATE_SENTINEL\n',listen:[4321]});
 assert.equal(good.result.websiteRoute,'MARKED_LOOPBACK_4321_CANDIDATE');assert.equal(good.result.port4321Available,false);
 assert.equal(good.closed,true);assert.doesNotMatch(JSON.stringify(good.result),/PRIVATE_SENTINEL/);
 const absent=projectTestState({text:'server {\n server_name congdongngonngu.vn;\n}\n'});
 assert.equal(absent.result.websiteRoute,'NO_OWNED_MARKER');assert.equal(absent.result.port4321Available,true);
 assert.equal(projectTestState({listen:null}).result.port4321Available,null);
});

test('unsafe, foreign, unreadable or oversized project vhosts stay unknown and descriptors close',()=>{
 const foreign=projectTestState({foreign:true});assert.equal(foreign.result.websiteRoute,'UNKNOWN');assert.equal(foreign.read,false);assert.equal(foreign.calls.includes('open'),false);
 for(const stat of [{uid:1001},{mode:0o100666},{nlink:2},{size:65537},{size:0},{isFile:()=>false}]){
  const observed=projectTestState({stat});assert.equal(observed.result.websiteRoute,'UNKNOWN');assert.equal(observed.read,false);assert.equal(observed.closed,true);
 }
 assert.equal(projectTestState({openError:true}).result.websiteRoute,'UNKNOWN');
 const failed=projectTestState({readError:true});assert.equal(failed.result.websiteRoute,'UNKNOWN');assert.equal(failed.closed,true);
});

test('ambiguous markers, foreign server names and changed upstreams never become a route candidate',()=>{
 for(const text of [markedProjectRoute.replace('congdongngonngu.vn','unrelated.example'),markedProjectRoute.replace(':4321;',':3201;'),markedProjectRoute+'# END CDNN_PHASE30_TEST_ROUTE\n']){
  assert.equal(projectTestState({text}).result.websiteRoute,'UNKNOWN');
 }
 const reversed='# END CDNN_PHASE30_TEST_ROUTE\n'+markedProjectRoute.replace(' # END CDNN_PHASE30_TEST_ROUTE\n','');
 assert.equal(projectTestState({text:reversed}).result.websiteRoute,'UNKNOWN');
});
