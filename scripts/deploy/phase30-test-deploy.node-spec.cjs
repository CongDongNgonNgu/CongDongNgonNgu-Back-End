const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'bash';
for(const patch of [{TEST_ACTION:'unexpected'},{TEST_SOURCE_SHA:'../escape'},{TEST_RUN:'1;touch /tmp/no'},{CDNN_SSH_HOST:'foreign'}])test('transport rejects untrusted tuple before credentials '+JSON.stringify(patch),()=>{
 const env={PATH:process.env.PATH,SYSTEMROOT:process.env.SYSTEMROOT,GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'CongDongNgonNgu/CongDongNgonNgu-Back-End',TEST_ACTION:'stop',TEST_SOURCE_SHA:'a'.repeat(40),TEST_RUN:'1-1',CDNN_SSH_USER:'cdnn-deploy',CDNN_SSH_HOST:'103.173.226.189',...patch};
 const r=spawnSync(bash,['scripts/deploy/phase30-test-transport.sh'],{cwd:root,env,encoding:'utf8',timeout:5000});assert.equal(r.error,undefined);assert.notEqual(r.status,0);assert.doesNotMatch(r.stderr,/CDNN_SSH_PRIVATE_KEY|ssh-keygen|known_hosts/);
});
test('bundle validates inventory before extraction, rejects traversal, links, duplicates, env, checksum and size',{skip:process.platform!=='linux'},()=>{
 const code=String.raw`
import importlib.util,io,pathlib,tarfile,tempfile,hashlib
spec=importlib.util.spec_from_file_location('bundle','scripts/deploy/phase30-test-bundle.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
required={'dist/main.js':b'// fixture','package.json':b'{}','.source-sha':b'a'*40,'runtime/node':b'ELF fixture','runtime/LICENSE':b'fixture license','scripts/deploy/phase30-test-config.cjs':b'// fixture','scripts/deploy/phase30-test-unit.sh':b'# fixture','scripts/phase30-sql-target.cjs':b'// fixture'}
required.update({'scripts/deploy/check-migrations.cjs':b'// gate','scripts/deploy/release-checks.cjs':b'// checks','database/migrations/0042_phase30_message_attachment_fingerprints.sql':b'-- migration fixture'})
def run(extra=None,bad_digest=False,duplicate=False,success=False):
 with tempfile.TemporaryDirectory() as d:
  root=pathlib.Path(d);archive=root/'bundle.tgz'
  with tarfile.open(archive,'w:gz') as t:
   for name,data in required.items():
    entry=tarfile.TarInfo(name);entry.size=len(data);t.addfile(entry,io.BytesIO(data))
   if extra:t.addfile(extra,io.BytesIO(b'x') if extra.isfile() and extra.size==1 else None)
   if duplicate:
    entry=tarfile.TarInfo('dist/main.js');t.addfile(entry,io.BytesIO(b''))
  digest=hashlib.sha256(archive.read_bytes()).hexdigest()
  try:m.extract(str(archive),str(root),'0'*64 if bad_digest else digest)
  except Exception:
   assert not success
   assert sorted(x.name for x in root.iterdir())==['bundle.tgz']
  else:
   assert success
   assert (root/'dist/main.js').read_bytes()==required['dist/main.js']
   assert not archive.exists()
run(success=True);run(bad_digest=True);run(duplicate=True)
for name in ['../escape','/tmp/escape','dist/../../escape','dist/.env','node_modules/.npmrc','database/migrate.cjs','database/migrations/0042_test.down.sql']:
 entry=tarfile.TarInfo(name);entry.size=1;run(entry)
for kind in [tarfile.SYMTYPE,tarfile.LNKTYPE,tarfile.FIFOTYPE]:
 entry=tarfile.TarInfo('dist/link');entry.type=kind;entry.linkname='main.js';run(entry)
# Exercise real byte/member/aggregate/compressed limits using small bounded fixtures.
for setting,value in [('MAX_MEMBER_BYTES',4),('MAX_TOTAL_BYTES',10),('MAX_MEMBERS',2),('MAX_ARCHIVE_BYTES',1)]:
 old=getattr(m,setting);setattr(m,setting,value)
 try:run()
 finally:setattr(m,setting,old)
print('BUNDLE_POSITIVE_AND_NEGATIVES=PASS')
`;
 const r=spawnSync('python3',['-c',code],{cwd:root,encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/BUNDLE_POSITIVE_AND_NEGATIVES=PASS/);
});
test('workflow uses exact main and successful latest push CI before exposing existing transport secrets',()=>{
 const s=fs.readFileSync(path.join(root,'.github/workflows/phase30-vps-test-api.yml'),'utf8');assert.ok(s.indexOf('Guard exact current main')<s.indexOf('Build ordinary API'));assert.ok(s.indexOf('Recheck current main')<s.indexOf('secrets.CDNN_SSH_PRIVATE_KEY'));assert.match(s,/cancel-in-progress: false/);assert.match(s,/bash scripts\/deploy\/phase30-test-build.sh/);assert.doesNotMatch(s,/pull_request_target|npm (?:ci|install).*VPS|AUTH_PERSISTENCE=memory/);
});

test('shared backend env projects only allowed TEST settings without modifying its input',()=>{
 const {selectValues}=require('./phase30-test-config.cjs');
 const valid={DATABASE_URL:'postgresql://synthetic:synthetic@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'};
 const input={...valid,NODE_ENV:'production',PORT:'3201',PUBLIC_APP_URL:'https://api.congdongngonngu.vn',CORS_ALLOWED_ORIGINS:'https://other.invalid',PHASE30_TEST_SESSION_DEADLINE_MS:'9999999999999',PHASE30_TEST_RUNTIME:'vps',NODE_OPTIONS:'--require=evil',LD_PRELOAD:'/evil',AUTH_GOOGLE_CLIENT_SECRET:'unrelated',ATTACHMENTS_ENABLED:'true',ATTACHMENTS_TEXT_ENABLED:'true'};
 const before=JSON.stringify(input),out=selectValues(input);
 assert.equal(out.PORT,'4321');assert.equal(out.NODE_ENV,'test');assert.equal(out.PUBLIC_APP_URL,'https://congdongngonngu.vn');assert.equal(out.CORS_ALLOWED_ORIGINS,out.PUBLIC_APP_URL);assert.equal(out.ATTACHMENTS_TEXT_ENABLED,'true');
 for(const k of ['PHASE30_TEST_SESSION_DEADLINE_MS','PHASE30_TEST_RUNTIME','NODE_OPTIONS','LD_PRELOAD','AUTH_GOOGLE_CLIENT_SECRET'])assert.equal(Object.hasOwn(out,k),false);
 assert.equal(JSON.stringify(input),before);
 assert.throws(()=>selectValues({...input,DATABASE_URL:'postgresql://synthetic:synthetic@unapproved/neondb?sslmode=require'}));
 assert.throws(()=>selectValues({...input,JWT_ACCESS_SECRET:'bad\0value'}));
});

test('optimized Python cannot bypass archive validation',{skip:process.platform!=='linux'},()=>{
 const r=spawnSync('python3',['-I','-O','scripts/deploy/phase30-test-bundle.py','/nonexistent/bundle.tgz','/nonexistent','0'.repeat(64)],{cwd:root,encoding:'utf8',timeout:5000});
 assert.notEqual(r.status,0);assert.match(r.stderr,/TEST_SOFTWARE_EXTRACT=REJECTED/);
});

test('route metadata cannot read another virtual host or execute delegated commands',{skip:process.platform!=='linux'},()=>{
 const script=fs.readFileSync(path.join(root,'scripts/deploy/phase30-test-transport.sh'),'utf8');
 const source=script.match(/<<'ROUTE_METADATA'\n([\s\S]*?)\nROUTE_METADATA/)[1];
 const wrapper=String.raw`
import pathlib,subprocess,sys,unittest.mock as mock
def listing(args,**kwargs):
 assert args[:4]==['/usr/bin/sudo','-n','-l','--']
 assert args[4:] in [['/usr/sbin/nginx','-t'],['/usr/bin/systemctl','reload','nginx']]
 return subprocess.CompletedProcess(args,0)
with mock.patch.object(pathlib.Path,'exists',return_value=True), mock.patch.object(pathlib.Path,'resolve',return_value=pathlib.Path('/etc/nginx/sites-available/unrelated')), mock.patch.object(pathlib.Path,'open',side_effect=AssertionError('foreign read')), mock.patch.object(subprocess,'run',side_effect=listing):
 exec(compile(sys.argv[1],'<route-metadata>','exec'))
`;
 const r=spawnSync('python3',['-I','-c',wrapper,source],{cwd:root,encoding:'utf8',timeout:10000});assert.equal(r.status,0,r.stderr);
 const out=JSON.parse(r.stdout);assert.equal(out.configurationChanged,false);assert.equal(out.privilegedCommandExecuted,false);assert.ok(out.projectTestRouting.every(x=>x.readable===false&&x.writable===false));
});

test('actual launcher waits for the same-connection migration gate and never imports main after rejection',{skip:process.platform!=='linux'},async()=>{
 for(const rejection of [false,true]){
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-env-launch-')),stage=path.join(temp,'app'),file=path.join(temp,'shared.env');
  const write=(relative,source)=>{const dest=path.join(stage,relative);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,source,{mode:0o600});};
  write('.source-sha','a'.repeat(40));
  write('dist/config/env.validation.js',`exports.validateEnvironment=v=>({PUBLIC_APP_URL:v.PUBLIC_APP_URL,CORS_ALLOWED_ORIGINS:[v.CORS_ALLOWED_ORIGINS],STORAGE_PROVIDER:'r2',STORAGE_API_URL:'https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com',STORAGE_BUCKET:'congdongngonngu',ATTACHMENTS:{enabled:true,text:true},AUTH_PERSISTENCE:'postgres'});`);
  write('dist/attachments/storage/canonical-r2-target.js','exports.isCanonicalAttachmentR2Target=()=>true;');
  write('scripts/deploy/check-migrations.cjs',`
const fs=require('node:fs');
exports.checkMigrations=async()=>{
 const before=process.env.DATABASE_URL;process.send('GATE_ENTERED');
 await new Promise(resolve=>{process.once('message',()=>resolve());setImmediate(()=>process.send('GATE_PENDING'));});
 if(process.env.DATABASE_URL!==before)throw Error('CONNECTION_CHANGED');
 process.send(${JSON.stringify(rejection?'GATE_REJECTED':'GATE_RESOLVED')});
 ${rejection?"process.disconnect();throw Error('SYNTHETIC_GATE_REJECTION');":''}
};`);
  write('dist/main.js',`const assert=require('node:assert/strict');const deadline=Number(process.env.PHASE30_TEST_SESSION_DEADLINE_MS);assert.ok(deadline>Date.now()&&deadline<=Date.now()+600000);assert.equal(process.env.AUTH_ACCESS_TTL_SECONDS,'600');assert.equal(process.env.PHASE30_TEST_RUNTIME,'vps');process.send('MAIN_IMPORTED');process.disconnect();`);
  fs.writeFileSync(file,'DATABASE_URL=postgresql://synthetic:synthetic@ep-summer-bread-aoiy2u7t-pooler.c-2.ap-southeast-1.aws.neon.tech/neondb?sslmode=require\nNODE_ENV=production\nPORT=3201\n',{mode:0o600});
  const messages=[];let stderr='',child;
  try{
   const result=await new Promise((resolve,reject)=>{
    child=spawn(process.execPath,['scripts/deploy/phase30-test-config.cjs','run',file,stage,'a'.repeat(40)],{cwd:root,env:{PATH:process.env.PATH,INVOCATION_ID:'b'.repeat(32),PHASE30_TEST_SESSION_DEADLINE_MS:'9999999999999'},stdio:['ignore','pipe','pipe','ipc']});
    const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('LAUNCHER_TEST_TIMEOUT'));},10000);
    child.on('error',e=>{clearTimeout(timer);reject(e);});
    child.stderr.on('data',b=>{stderr+=b;});
    child.on('message',m=>{
     messages.push(m);
     if(m==='GATE_PENDING'){
      // Editing the source file while the gate is pending must not replace the
      // already validated in-memory application connection.
      fs.writeFileSync(file,'DATABASE_URL=postgresql://foreign/other\n',{mode:0o600});
      child.send('RELEASE_GATE');
     }
    });
    child.on('close',code=>{clearTimeout(timer);resolve(code);});
   });
   assert.deepEqual(messages,rejection?['GATE_ENTERED','GATE_PENDING','GATE_REJECTED']:['GATE_ENTERED','GATE_PENDING','GATE_RESOLVED','MAIN_IMPORTED']);
   assert.equal(result,rejection?1:0,stderr);
  }finally{if(child&&child.exitCode===null)child.kill('SIGKILL');fs.rmSync(temp,{recursive:true,force:true});}
 }
});


test('launcher derives its deadline only after validation and the migration gate, ignoring inherited values',async()=>{
 const vm=require('node:vm');
 for(const access of ['60','3600']){
  const stage='/synthetic/app',file='/synthetic/shared.env',sha='a'.repeat(40);
  const data=Buffer.from('DATABASE_URL=postgresql://synthetic:synthetic@ep-summer-bread-aoiy2u7t-pooler.c-2.ap-southeast-1.aws.neon.tech/neondb?sslmode=require\nAUTH_ACCESS_TTL_SECONDS='+access+'\nPHASE30_TEST_SESSION_DEADLINE_MS=9999999999999\n');
  let release,validated=false,imported=false;
  const gate=new Promise(resolve=>{release=resolve;});
  const env={PHASE30_TEST_SESSION_DEADLINE_MS:'9999999999999',INVOCATION_ID:'b'.repeat(32)};
  const processStub={getuid:()=>1001,versions:{node:'24.18.1'},argv:['node','script','run',file,stage,sha],env,chdir:p=>assert.equal(p,stage)};
  const moduleStub={exports:{}};
  const stat={isFile:()=>true,uid:1001,mode:0o100600,nlink:1,size:data.length,mtimeMs:1,ctimeMs:1};
  const filesystem={realpathSync:p=>p,openSync:p=>{assert.equal(p,file);return 7;},constants:{O_RDONLY:0,O_NOFOLLOW:1},fstatSync:()=>stat,readSync:(fd,b)=>data.copy(b),closeSync:()=>{},readFileSync:p=>{assert.equal(p,stage+'/.source-sha');return sha;},readdirSync:()=>[]};
  const requireStub=name=>{
   if(name==='node:fs')return filesystem;
   if(name==='node:path')return require('node:path').posix;
   if(name==='node:util')return require('node:util');
   if(name==='../phase30-sql-target.cjs')return require('../phase30-sql-target.cjs');
   if(name===stage+'/dist/config/env.validation.js')return {validateEnvironment:values=>{
    assert.equal(values.AUTH_ACCESS_TTL_SECONDS,access);assert.equal(values.PHASE30_TEST_SESSION_DEADLINE_MS,undefined);validated=true;
    return {PUBLIC_APP_URL:values.PUBLIC_APP_URL,CORS_ALLOWED_ORIGINS:[values.CORS_ALLOWED_ORIGINS],STORAGE_PROVIDER:'r2',STORAGE_API_URL:'https://synthetic.invalid',STORAGE_BUCKET:'synthetic',ATTACHMENTS:{enabled:true,text:true},AUTH_PERSISTENCE:'postgres'};
   }};
   if(name===stage+'/dist/attachments/storage/canonical-r2-target.js')return {isCanonicalAttachmentR2Target:()=>true};
   if(name===stage+'/scripts/deploy/check-migrations.cjs')return {checkMigrations:async()=>{assert.equal(validated,true);assert.equal(env.PHASE30_TEST_SESSION_DEADLINE_MS,undefined);await gate;}};
   if(name===stage+'/dist/main.js'){
    assert.equal(env.AUTH_ACCESS_TTL_SECONDS,String(Math.min(Number(access),600)));
    assert.equal(env.PHASE30_TEST_SESSION_DEADLINE_MS,String(1700000000000+600000));
    assert.equal(env.NODE_ENV,'test');assert.equal(env.PHASE30_TEST_RUNTIME,'vps');imported=true;return {};
   }
   throw Error('Unexpected module '+name);
  };
  requireStub.main=moduleStub;
  const running=vm.runInNewContext(fs.readFileSync(path.join(root,'scripts/deploy/phase30-test-config.cjs'),'utf8'),{require:requireStub,module:moduleStub,process:processStub,Buffer,TextDecoder,URL,Date:{now:()=>1700000000000},console:{error:()=>{throw Error('Launcher rejected');},log:()=>{}}});
  assert.equal(imported,false);release();await running;assert.equal(imported,true);assert.equal(processStub.exitCode,undefined);
 }
});
