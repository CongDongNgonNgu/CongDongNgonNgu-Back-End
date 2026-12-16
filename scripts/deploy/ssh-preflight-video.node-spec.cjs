'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'bash';
const source=fs.readFileSync(path.join(__dirname,'ssh-preflight.sh'),'utf8').replace(/\r\n/g,'\n'),workflow=fs.readFileSync(path.join(__dirname,'../../.github/workflows/vps-readonly-preflight.yml'),'utf8').replace(/\r\n/g,'\n');
const helper=fs.readFileSync(path.join(__dirname,'offline-video-bundle.py'),'utf8').replace(/\r\n/g,'\n');
const remote=source.split("<<'VIDEO_REMOTE_HEAD'\n")[1].split('\nVIDEO_REMOTE_HEAD')[0]+'\n'+helper+'\n'+source.split("<<'VIDEO_REMOTE_TAIL'\n")[1].split('\nVIDEO_REMOTE_TAIL')[0];
const probe=remote.split("<<'UNIT_VIDEO' || true\n")[1].split('\nUNIT_VIDEO')[0];
test('actual SSH command survives POSIX login-shell tokenization without executing its body',()=>{
 const builder=source.split('\n').filter(line=>line.startsWith('  remote_quoted=')||line.startsWith('  printf -v command ')).join('\n');
 const pins=['123','2','a'.repeat(64),'b'.repeat(64)];
 const built=spawnSync(bash,['--noprofile','--norc','-c',builder+'\nprintf %s "$command"'],{env:{...process.env,remote,GITHUB_RUN_ID:pins[0],GITHUB_RUN_ATTEMPT:pins[1],PREFLIGHT_BUNDLE_TAR_SHA256:pins[2],PREFLIGHT_FIXTURE_MANIFEST_SHA256:pins[3]},encoding:'utf8',timeout:3000,windowsHide:true});
 assert.equal(built.status,0,built.stderr);assert.ok(built.stdout.length>remote.length);
 const sh=process.platform==='win32'?'C:/Program Files/Git/bin/sh.exe':'/bin/sh';
 const parsed=spawnSync(sh,['-s'],{input:'set -- '+built.stdout+'\nprintf "%s\\0" "$@"',encoding:'utf8',timeout:3000,windowsHide:true});
 assert.equal(parsed.status,0,parsed.stderr);assert.ok(parsed.stdout.includes('\0'),JSON.stringify({head:built.stdout.slice(0,240),tail:built.stdout.slice(-180),out:parsed.stdout.slice(0,200),err:parsed.stderr}));assert.deepEqual(parsed.stdout.split('\0').slice(0,-1),['/usr/bin/env','-i','PATH=/usr/bin:/bin','LANG=C','LC_ALL=C','/bin/bash','--noprofile','--norc','-ceu',remote,'bash',...pins]);
});

test('video mode cannot reach secrets/SSH without main dispatch, exact source/run and bounded artifact pins',()=>{
 const script=path.join(__dirname,'ssh-preflight.sh');
 for(const extra of [{},{GITHUB_REF:'refs/heads/dev',GITHUB_EVENT_NAME:'workflow_dispatch'},{GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'push'}]){
  const r=spawnSync(bash,['--noprofile','--norc',script,'bounded-original-video'],{env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'1',...extra},encoding:'utf8',timeout:3000,windowsHide:true});
  assert.equal(r.status,2,r.stderr);assert.match(r.stderr,/PREFLIGHT_VIDEO_SOURCE_INVALID/);assert.equal(r.stdout,'');
 }
});
const guard=workflow.split("<<'DEV_GUARD'\n")[1].split('\n          DEV_GUARD')[0].replace(/^          /gm,'');
async function runGuard({branch={},runs,mode='resolve',expected='a'.repeat(40)}={}){
 const writes=[],requests=[],logs=[],process={argv:['node','guard',mode],env:{GITHUB_REPOSITORY:'CongDongNgonNgu/CongDongNgonNgu-Back-End',EXPECTED_DEV_SHA:expected,GH_TOKEN:'private-test-token',GITHUB_OUTPUT:'inert'},exitCode:0};
 const good={id:12,head_sha:'a'.repeat(40),head_branch:'dev',event:'push',path:'.github/workflows/ci.yml',status:'completed',conclusion:'success'};
 await vm.runInNewContext(guard,{process,AbortSignal,console:{log:x=>logs.push(x),error:x=>logs.push(x)},require:()=>({appendFileSync:(_p,v)=>writes.push(v)}),fetch:async(url,options)=>{requests.push({url,options});return{ok:true,json:async()=>url.endsWith('/branches/dev')?{name:'dev',protected:true,commit:{sha:'a'.repeat(40)},...branch}:{workflow_runs:runs??[good]}};}});
 return{writes,requests,logs,process};
}
test('actual workflow resolver pins only protected dev and the latest exact successful push CI',async()=>{
 const good=await runGuard();assert.equal(good.process.exitCode,0);assert.match(good.writes[0],/^sha=a{40}\nci_run_id=12\n$/);assert.equal(good.requests.length,2);assert.ok(good.requests.every(x=>x.url.startsWith('https://api.github.com/repos/CongDongNgonNgu/CongDongNgonNgu-Back-End/')));assert.ok(!good.logs.join('').includes('private-test-token'));
 const ci={id:13,head_sha:'a'.repeat(40),head_branch:'dev',event:'push',path:'.github/workflows/ci.yml',status:'completed',conclusion:'failure'};
 for(const options of [{branch:{protected:false}},{branch:{name:'main'}},{branch:{commit:{sha:'not-sha'}}},{mode:'check',expected:'b'.repeat(40)},{runs:[]},{runs:[ci]},{runs:[{...ci,conclusion:'success',status:'in_progress'}]},{runs:[{...ci,conclusion:'success',head_sha:'b'.repeat(40)}]},{runs:[{...ci,conclusion:'success',event:'pull_request'}]},{runs:[{...ci,conclusion:'success',path:'.github/workflows/other.yml'}]},{runs:[{...ci,id:12,conclusion:'success'},ci]}]){const r=await runGuard(options);assert.equal(r.process.exitCode,1,JSON.stringify(options));assert.deepEqual(r.writes,[]);}
});
test('workflow keeps main-only dispatch, pinned runtime/checkouts and checks CI again before SSH',()=>{
 assert.match(workflow,/github\.ref == 'refs\/heads\/main'/);assert.match(workflow,/node-version: '24\.18\.1'/);assert.match(workflow,/ref: \$\{\{ steps\.source\.outputs\.sha \}\}/);assert.match(workflow,/persist-credentials: false/);assert.ok(workflow.indexOf('Reject moved dev or changed CI before SSH')<workflow.indexOf('CDNN_SSH_PRIVATE_KEY:'));
 assert.match(workflow,/--prepare-unit-boundary/);assert.match(workflow,/npm run build:attachments -- --download/);assert.doesNotMatch(workflow,/source_sha:\s|source-ref:\s/);
});
test('the complete streamed remote program and unit parse, with all controls preceding inventory/core',()=>{
 for(const body of [remote,probe]){const r=spawnSync(bash,['--noprofile','--norc','-n'],{input:body,encoding:'utf8',timeout:3000,windowsHide:true});assert.equal(r.status,0,r.stderr);}
 for(const property of ['CPUQuota=100%','MemoryMax=512M','MemorySwapMax=0','TasksMax=64','RuntimeMaxSec=60s','TimeoutStopSec=1s','SendSIGKILL=yes','KillMode=control-group','NoNewPrivileges=yes'])assert.ok(remote.includes(property),property);
 assert.ok(remote.indexOf('sha256sum "$root/bundle.tgz"')<remote.indexOf('systemd-run'));
 assert.ok(probe.indexOf('stage=applied-resource-controls')<probe.indexOf('stage=bundle-inventory'));assert.ok(probe.indexOf('stage=bundle-inventory')<probe.indexOf('stage=original-video'));
 assert.match(remote,/runtime\/node/);assert.doesNotMatch(probe,/(?:^|\n)\s*(?:sudo|unshare|pm2|curl)\b|\/var\/www\//);assert.match(remote,/--kill-whom=all --signal=SIGKILL/);
 assert.ok(remote.indexOf('reason=cgroup-not-empty')<remote.indexOf('rm -rf -- "$root"'));
});
test('actual result guard requires one original CLOSED positive and all ten exact command pairs',()=>{
 const code=probe.split("<<'VIDEO_RESULT'\n")[1].split('\nVIDEO_RESULT')[0],pin='c'.repeat(64);
 const result={kind:'PHASE30_ORIGINAL_BOUNDARY_RESULT',mode:'whole-boundary',ok:true,closed:true,originalJobClosed:true,fixtureManifestSha256:pin,resourceAcceptance:'PENDING',calls:['WORKER_BROKER','WORKER',...Array.from({length:10},(_,i)=>['BROKER_'+i,'COMMAND_'+i]).flat()],boundaryFacts:{fixtureBytes:2918996,sourceSha256:'598f6d9aa585d9e2922bc28ef919960f6bd57ad14244051ba132e6ff97acfd98',nativeCommandCount:10,scope:'OFFLINE_ORIGINAL_PROCESSOR_ONLY_NOT_HTTP_SQL_PROVIDER_OR_DEPLOYED_ACCEPTANCE'}};
 Object.assign(result.boundaryFacts,{elapsedMs:1200,observedPeakRssBytes:100000000,scratchReservationBytes:60000000,normalizedBytes:2000000,thumbnailBytes:20000,normalizedSha256:'a'.repeat(64),thumbnailSha256:'b'.repeat(64)});
 const positive=require('../phase30-native-broker/unit-boundary.cjs');
 const run=wire=>vm.runInNewContext(code,{process:{argv:['node','-', 'result',pin,'positive']},require:name=>name==='node:fs'?{readFileSync:()=>wire}:name==='positive'?positive:assert});
 run(JSON.stringify(result)+'\n');
 for(const mutate of [r=>r.closed=false,r=>r.originalJobClosed=false,r=>r.fixtureManifestSha256='d'.repeat(64),r=>r.calls.pop(),r=>r.boundaryFacts.nativeCommandCount=9,r=>r.boundaryFacts.sourceSha256='d'.repeat(64),r=>r.boundaryFacts.fixtureBytes++,r=>r.kind='OTHER',r=>r.ok=false,r=>r.resourceAcceptance='ACCEPTED']){const copy=structuredClone(result);mutate(copy);assert.throws(()=>run(JSON.stringify(copy)));}
 assert.throws(()=>run(JSON.stringify(result)+'\n'+JSON.stringify(result)));
 for(const [field,max]of [['elapsedMs',15000],['observedPeakRssBytes',201326592],['scratchReservationBytes',67108864],['normalizedBytes',3145728],['thumbnailBytes',262144]])for(const value of [undefined,0,max+1]){const copy=structuredClone(result);copy.boundaryFacts[field]=value;assert.throws(()=>run(JSON.stringify(copy)),field);}
 for(const field of ['normalizedSha256','thumbnailSha256']){const copy=structuredClone(result);delete copy.boundaryFacts[field];assert.throws(()=>run(JSON.stringify(copy)),field);}
});
test('actual native failure row is retained before rejecting exit status, without a positive claim',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'offline-native-failure-'));
 try{
  const code=probe.slice(probe.indexOf('code=0\n'),probe.indexOf('\npeak=UNKNOWN')).replace('"$root/runtime/node" "$root/harness.cjs" --unit-boundary-init "$root" "$unit" "$fixture"','native');
  const row=JSON.stringify({kind:'PHASE30_ORIGINAL_BOUNDARY_FAILED',error:'FIXED_FAILURE',callbackCount:6});
  const setup=`set -euo pipefail\nroot='${tmp.replaceAll('\\','/')}'\nnative(){ printf '%s\\n' '${row}'; return 7; }\n`;
  const r=spawnSync(bash,['--noprofile','--norc','-c',setup+code],{encoding:'utf8',timeout:3000,windowsHide:true});
  assert.notEqual(r.status,0);assert.equal(r.stdout,row+'\n');assert.doesNotMatch(r.stdout,/OFFLINE_VIDEO_UNIT=PASS/);
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
function simulatedCleanup(scenario){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'offline-video-delivery-')),posix=tmp.replaceAll('\\','/'),input='bounded fake archive',checksum=crypto.createHash('sha256').update(input).digest('hex');
 const body=remote.replaceAll('/sys/fs/cgroup$expected',posix+'/cgroup').replace(/^safe_root\(\)\{.*$/m,`safe_root(){ [[ "$root" == '${posix}/stage' && -d "$root" && ! -L "$root" ]]; }`);
 const setup=`set -Eeuo pipefail\nscenario=$1; set -- 123 1 ${scenario==='hash'?'f'.repeat(64):checksum} ${'c'.repeat(64)}\nstate=initial\ncalls='${posix}/calls'\nid(){ case "$1" in -un) echo cdnn-deploy;; -u) echo 1000;; *) return 1;; esac; }\ntimeout(){ shift; shift; "$@"; }\nmktemp(){ mkdir '${posix}/stage'; printf '%s' '${posix}/stage'; }\n`+String.raw`
systemctl(){
 if [[ "$2" == kill ]]; then echo kill >> "$calls"; return 0; fi
 if [[ "$2" == stop ]]; then echo stop >> "$calls"; state=collected; return 0; fi
 if [[ "$scenario" == collision ]]; then echo loaded; return 0; fi
 if [[ "$scenario" == unknown && "$state" == attempted ]]; then return 1; fi
 if [[ "$state" == attempted ]]; then
  if [[ "$scenario" == impostor ]]; then echo 'Description=foreign'; return 0; fi
  printf '%s\n' 'LoadState=loaded' "Description=$marker" 'Transient=yes' "ControlGroup=$expected"; return 0
 fi
 if [[ "$*" == *'--property=LoadState --value'* ]]; then echo not-found; else printf '%s\n' 'LoadState=not-found' 'Description=none' 'Transient=no' 'ControlGroup='; fi
 return 4
}
systemd-run(){
 echo start >> "$calls";state=attempted
 [[ "$scenario" != collected ]] || state=collected
 if [[ "$scenario" == residual ]]; then mkdir -p '`+posix+String.raw`/cgroup';echo 42 > '`+posix+String.raw`/cgroup/cgroup.procs';echo 'populated 1' > '`+posix+String.raw`/cgroup/cgroup.events'; fi
 [[ "$scenario" != failed ]]
}
`;
 const file=path.join(tmp,'remote.sh');fs.writeFileSync(file,setup+body);
 try{const r=spawnSync(bash,['--noprofile','--norc',file,scenario],{input,encoding:'utf8',timeout:3000,windowsHide:true});return{...r,calls:fs.existsSync(path.join(tmp,'calls'))?fs.readFileSync(path.join(tmp,'calls'),'utf8'):'',retained:fs.existsSync(path.join(tmp,'stage'))};}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
test('owned success/failure units are stopped and collected before exact stage deletion',()=>{
 for(const scenario of ['success','failed','collected']){const r=simulatedCleanup(scenario);assert.equal(r.status,scenario==='failed'?1:0,r.stderr);assert.match(r.stdout,/VIDEO_CLEANUP=PASS/);assert.equal(r.retained,false);assert.match(r.calls,/start/);if(scenario!=='collected')assert.match(r.calls,/kill\nstop/);}
});
test('foreign/unknown/residual teardown cannot delete stage or impersonate pipeline success',()=>{
 for(const scenario of ['impostor','unknown','residual']){const r=simulatedCleanup(scenario);assert.notEqual(r.status,0);assert.equal(r.retained,true);assert.doesNotMatch(r.stdout,/VIDEO_CLEANUP=PASS|OFFLINE_VIDEO_UNIT=PASS/);}
 const collision=simulatedCleanup('collision');assert.notEqual(collision.status,0);assert.equal(collision.calls,'');assert.equal(collision.retained,false);
 const hash=simulatedCleanup('hash');assert.notEqual(hash.status,0);assert.equal(hash.calls,'');assert.equal(hash.retained,false);
});
test('Linux software tar roundtrip rejects escapes/links/inventory tampering and seals native member modes',{skip:process.platform!=='linux'},()=>{
 const code=String.raw`
import importlib.util, pathlib, tempfile, tarfile, io, os, stat, gzip
spec=importlib.util.spec_from_file_location('bundle',__import__('sys').argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='offline-bundle-test-') as temp:
 base=pathlib.Path(temp); root=base/'source';root.mkdir()
 for name in ['harness.cjs','unit-boundary.cjs','fixture.json','boundary.mp4','runtime/node','runtime/LICENSE','compiled/a.js']:
  p=root/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b'fixed fixture');p.chmod(0o555 if name=='runtime/node' else 0o444)
 archive=base/'bundle.tgz';m.pack(root,archive);out=base/'out';out.mkdir();(out/'bundle.tgz').write_bytes(archive.read_bytes());m.extract(out/'bundle.tgz',out,m.digest(archive))
 for p in out.rglob('*'):
  if p.is_file(): assert stat.S_IMODE(p.stat().st_mode)&0o6222==0
 assert stat.S_IMODE((out/'runtime/node').stat().st_mode)==0o555
 assert stat.S_IMODE((out/'compiled/a.js').stat().st_mode)==0o444
 assert stat.S_IMODE((out/'runtime').stat().st_mode)==0o700
 for index,(name,kind,size) in enumerate([('../escape',tarfile.REGTYPE,0),('/tmp/escape',tarfile.REGTYPE,0),('runtime/node',tarfile.SYMTYPE,0),('runtime/node',tarfile.LNKTYPE,0),('compiled/.env',tarfile.REGTYPE,0),('compiled/node_modules/a',tarfile.REGTYPE,0),('compiled/huge',tarfile.REGTYPE,m.MAX_FILE+1)]):
  target=base/('bad'+str(index));target.mkdir();bad=target/'bundle.tgz'
  info=tarfile.TarInfo(name);info.type=kind;info.size=size;info.linkname='/tmp/escape' if kind in [tarfile.SYMTYPE,tarfile.LNKTYPE] else ''
  if size > m.MAX_FILE:
   # An oversized header must reject before any payload read; do not allocate the declared body.
   with gzip.open(bad,'wb') as stream: stream.write(info.tobuf(format=tarfile.USTAR_FORMAT));stream.write(bytes(1024))
  else:
   with tarfile.open(bad,'w:gz') as t: t.addfile(info)
  try:m.extract(bad,target,m.digest(bad));raise AssertionError('accepted unsafe member')
  except ValueError:pass
 target=base/'wrong';target.mkdir();(target/'bundle.tgz').write_bytes(archive.read_bytes())
 try:m.extract(target/'bundle.tgz',target,'f'*64);raise AssertionError('accepted wrong full hash')
 except ValueError:pass
 print('SOFTWARE_BUNDLE_TESTS=PASS')
`;
 const r=spawnSync('python3',['-c',code,path.join(__dirname,'offline-video-bundle.py')],{encoding:'utf8',timeout:10000,maxBuffer:16384});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/SOFTWARE_BUNDLE_TESTS=PASS/);
});
