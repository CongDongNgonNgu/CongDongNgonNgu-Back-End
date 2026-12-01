'use strict';
/* Standalone Linux self-fixture research. Not a runtime broker or OS-design acceptance. */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const modes = Object.freeze(['normal','root-death','double-fork','late-child','missing-hint','wait-eintr','parent-eof','invalid-frame','capacity','pidfd-unavailable']);
const minimalEnv = Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C',LC_ALL:'C'});
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function namespaceInit(args) {
  const [binary, expectedHash, ownedDirectory, hostNamespace, mode] = args;
  const fail = message => {process.stdout.write(JSON.stringify({harnessError:message})+'\n');process.exit(1);};
  try {
    if(args.length!==5 || process.platform!=='linux' || process.getuid()!==0 || process.pid!==1 || !modes.includes(mode)) return fail('NAMESPACE_INIT_GUARD');
    if(!/^pid:\[\d+\]$/.test(hostNamespace) || fs.readlinkSync('/proc/self/ns/pid')===hostNamespace) return fail('HOST_NAMESPACE_NOT_ISOLATED');
    if(!/^[a-f0-9]{64}$/.test(expectedHash)) return fail('BINARY_HASH_FORMAT');
    const actualDirectory=fs.realpathSync(ownedDirectory), actualBinary=fs.realpathSync(binary);
    if(actualDirectory!==ownedDirectory || path.dirname(actualDirectory)!==fs.realpathSync(os.tmpdir()) || !path.basename(actualDirectory).startsWith('phase30-owned-probe-') || actualBinary!==path.join(actualDirectory,'owned-process-probe') || !fs.lstatSync(actualBinary).isFile() || digest(actualBinary)!==expectedHash) return fail('OWNED_BINARY_MISMATCH');
    const child=spawn(actualBinary,[mode],{cwd:actualDirectory,env:minimalEnv,shell:false,stdio:['pipe','pipe','pipe']});
    let output='',errors='',record,done=false;
    const finish=(ok,value)=>{if(done)return;done=true;clearTimeout(watchdog);process.stdout.write(JSON.stringify(value)+'\n',()=>process.exit(ok?0:1));};
    // Namespace PID 1 exiting causes the kernel to kill only this namespace's tasks.
    // No host PID/PGID or process namespace scan is used for timeout cleanup.
    const watchdog=setTimeout(()=>finish(false,{harnessError:'OWNED_NAMESPACE_TIMEOUT'}),5000);
    child.on('error',()=>finish(false,{harnessError:'ORIGINAL_CHILD_SPAWN_FAILED'}));
    child.stderr.on('data',chunk=>{errors+=chunk.toString('utf8');if(errors.length>1024)finish(false,{harnessError:'CHILD_STDERR_BOUND'});});
    child.stdout.on('data',chunk=>{
      output+=chunk.toString('utf8');if(output.length>4096)return finish(false,{harnessError:'CHILD_STATUS_BOUND'});
      if(!output.includes('\n'))return;
      if(record || output.indexOf('\n')!==output.length-1)return finish(false,{harnessError:'CHILD_STATUS_FRAMING'});
      try{record=JSON.parse(output);}catch{return finish(false,{harnessError:'CHILD_STATUS_JSON'});}
      if(record.status==='UNKNOWN') {
        // Confirm original UNKNOWN broker is retained, then end OUR namespace.
        setTimeout(()=>{if(child.exitCode!==null||child.signalCode!==null)return finish(false,{harnessError:'UNKNOWN_BROKER_EXITED'});finish(true,{...record,retainedOriginal:true,namespaceTeardown:true});},30);
      } else if(record.status!=='OWNED_FIXTURE_REAPED') finish(false,{harnessError:'UNEXPECTED_STATUS'});
    });
    child.on('close',(code,signal)=>{
      if(record?.status==='UNKNOWN')return finish(false,{harnessError:'UNKNOWN_BROKER_EXITED'});
      if(code!==0||signal!==null||errors||record?.status!=='OWNED_FIXTURE_REAPED')return finish(false,{harnessError:'ORIGINAL_CHILD_NOT_REAPED'});
      finish(true,record);
    });
    if(mode==='parent-eof')child.stdin.end();
    else if(mode==='invalid-frame')child.stdin.end('X');
  } catch {fail('NAMESPACE_INIT_EXCEPTION');}
}
if(process.argv[2]==='--namespace-init') {
  namespaceInit(process.argv.slice(3));
} else {
  const {test,before,after}=require('node:test');
  const assert=require('node:assert/strict');
  let directory,binary,hash,hostNamespace;
  before(()=>{
    // Unsupported hosts FAIL clearly: a skip/pass is not Linux kernel evidence.
    assert.equal(process.platform,'linux','NOT_RUN_LINUX: real Linux >=5.4, cc and unshare required; on Windows use node --check only');
    assert.equal(process.getuid(),0,'NOT_RUN_ROOT: invoke the entire reviewed Node harness as root; no nested sudo launch');
    hostNamespace=fs.readlinkSync('/proc/self/ns/pid');
    directory=fs.mkdtempSync(path.join(os.tmpdir(),'phase30-owned-probe-'));
    fs.chmodSync(directory,0o755);
    binary=path.join(directory,'owned-process-probe');
    const source=path.join(__dirname,'owned-process-probe.c');
    const compiled=spawnSync('cc',['-std=c11','-D_FORTIFY_SOURCE=2','-O2','-Wall','-Wextra','-Werror','-Wpedantic',source,'-o',binary],{env:minimalEnv,encoding:'utf8',shell:false,timeout:10000,maxBuffer:16384});
    assert.equal(compiled.error,undefined,'Linux C compiler unavailable or timed out');
    assert.equal(compiled.status,0,'strict C11 compilation failed: '+compiled.stderr);
    fs.chmodSync(binary,0o755);hash=digest(binary);

  });
  after(()=>{if(directory){assert.equal(path.dirname(directory),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(directory).startsWith('phase30-owned-probe-'));fs.rmSync(directory,{recursive:true,force:true});}});
  function run(mode) {
    assert.ok(modes.includes(mode));
    const result=spawnSync('unshare',['--pid','--fork','--mount-proc','--kill-child=SIGKILL','--',process.execPath,__filename,'--namespace-init',binary,hash,directory,hostNamespace,mode],{env:minimalEnv,encoding:'utf8',shell:false,timeout:9000,maxBuffer:8192,killSignal:'SIGKILL'});
    assert.equal(result.error,undefined,'owned namespace harness timeout/launch failure');
    assert.equal(result.status,0,'owned namespace failed: '+result.stdout+' '+result.stderr);
    assert.equal(result.stderr,'');
    const lines=result.stdout.trim().split('\n');assert.equal(lines.length,1,'bounded single namespace status');
    return JSON.parse(lines[0]);
  }
  for(const mode of ['normal','root-death','double-fork','late-child','wait-eintr','parent-eof'])test('actual owned Linux fixture reaps '+mode,()=>{
    const actual=run(mode);assert.equal(actual.status,'OWNED_FIXTURE_REAPED');assert.ok(actual.records>=1&&actual.records<=32);
    if(['root-death','double-fork','late-child','parent-eof'].includes(mode))assert.ok(actual.records>=2,'adopted original descendant must be captured');
    if(mode==='wait-eintr')assert.equal(actual.eintr,1,'actual blocking waitid interrupted by real SIGALRM');
    assert.equal(actual.retainedOriginal,undefined);
  });
  for(const [mode,reason] of [['missing-hint','HINT_INCOMPLETE'],['invalid-frame','INVALID_CONTROL_FRAME'],['capacity','RECORD_CAPACITY'],['pidfd-unavailable','SCRIPTED_PIDFD_UNAVAILABLE']])test('actual owned Linux fixture retains UNKNOWN for '+mode,()=>{
    const actual=run(mode);assert.equal(actual.status,'UNKNOWN');assert.equal(actual.reason,reason);assert.equal(actual.retainedOriginal,true);assert.equal(actual.namespaceTeardown,true);
    // Namespace teardown is containment, NOT a successful broker/OS quiet receipt.
  });
}
