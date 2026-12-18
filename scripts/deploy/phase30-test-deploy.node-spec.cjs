const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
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

test('private configuration rejects execution hooks, foreign DB and identity overrides',()=>{
 const {selectValues}=require('./phase30-test-config.cjs');
 const valid={DATABASE_URL:'postgresql://synthetic:synthetic@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require'};
 assert.equal(selectValues(valid).PORT,'4321');
 for(const patch of [{NODE_OPTIONS:'--require=evil'},{LD_PRELOAD:'/evil'},{AUTH_GOOGLE_CLIENT_SECRET:'extra'},{NODE_ENV:'production'},{PORT:'3201'},{DATABASE_URL:'postgresql://synthetic:synthetic@unapproved/neondb?sslmode=require'}]){
  assert.throws(()=>selectValues({...valid,...patch}));
 }
});

test('optimized Python cannot bypass archive validation',{skip:process.platform!=='linux'},()=>{
 const r=spawnSync('python3',['-I','-O','scripts/deploy/phase30-test-bundle.py','/nonexistent/bundle.tgz','/nonexistent','0'.repeat(64)],{cwd:root,encoding:'utf8',timeout:5000});
 assert.notEqual(r.status,0);assert.match(r.stderr,/TEST_SOFTWARE_EXTRACT=REJECTED/);
});
