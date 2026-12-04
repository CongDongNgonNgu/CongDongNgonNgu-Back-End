'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const fsPromises=require('node:fs/promises');
const http=require('node:http');
const net=require('node:net'),tls=require('node:tls'),childProcess=require('node:child_process'),crypto=require('node:crypto');
const timers=require('node:timers'),promiseTimers=require('node:timers/promises');
const workers=require('node:worker_threads');
const pg=require('pg');
assert.deepEqual(process.execArgv,[]);
assert.deepEqual(process.argv.slice(2),[]);
assert.equal(require.main,module);
require('./phase30-diagnostic-cold-proof.cjs').validateChildEnvironment(process.env);
let tripwires=0;
const deny=()=>{tripwires++;throw Error('COLD_CHILD_FORBIDDEN_IO');};
// Boundary tripwires only: no product module, class, context or receipt is mocked.
pg.Pool=new Proxy(pg.Pool,{construct:deny,apply:deny});
workers.Worker=new Proxy(workers.Worker,{construct:deny,apply:deny});
if(typeof process.loadEnvFile==='function')process.loadEnvFile=deny;
for(const [object,names]of [[http,['createServer']],[net.Server.prototype,['listen']],[net,['connect','createConnection']],[net.Socket.prototype,['connect']],[tls,['connect']],
 [childProcess,['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']],
 [crypto,['randomUUID']],[globalThis,['setTimeout','setInterval','setImmediate']],
 [timers,['setTimeout','setInterval','setImmediate']],[promiseTimers,['setTimeout','setInterval','setImmediate']]])
 for(const name of names)object[name]=deny;
const envPath=value=>{
 let text;if(typeof value==='string')text=value;else if(Buffer.isBuffer(value))text=value.toString();else if(value instanceof URL){try{text=require('node:url').fileURLToPath(value);}catch{return false;}}else return false;
 const base=text.replace(/\\/g,'/').split('/').at(-1);return base==='.env'||base?.startsWith('.env.');
};
for(const [object,names]of [[fs,['readFile','readFileSync','open','openSync','createReadStream','readdir','readdirSync']],[fsPromises,['readFile','open','readdir']]])
 for(const name of names){const original=object[name];object[name]=function(file,...args){if(envPath(file))deny();return original.call(this,file,...args);};}
require('node:module').syncBuiltinESMExports();
async function main(){
 const {DiagnosticProcessBoot}=require(path.join(__dirname,'../dist/attachments/test-admission/diagnostic-process-boot.js'));
 const {createDiagnosticStartupExpectation,startDiagnosticRuntime}=require(path.join(__dirname,'../dist/attachments/test-admission/startup-expectation-reader.js'));
 const startupExpectation=createDiagnosticStartupExpectation(undefined);assert.equal(startupExpectation,null);
 const startupRuntime=await startDiagnosticRuntime(undefined);assert.equal(startupRuntime,null);
 const boot=new DiagnosticProcessBoot(undefined),initial=boot.state,identity=boot.identity();
 assert.equal(initial,'COLD');assert.equal(identity,null);
 await boot.start();const afterStart=boot.state;assert.equal(afterStart,'COLD');
 const activation=await boot.activate();assert.equal(activation,null);boot.stop();const stopped=boot.state;assert.equal(stopped,'STOPPED');
 assert.equal(tripwires,0);
 process.stdout.write(JSON.stringify({proof:'DIAGNOSTIC_COLD_IMPORT',execArgv:process.execArgv,initial,identity,afterStart,activation,startupExpectation,startupRuntime,stopped,tripwires})+'\n');
}
main().catch(()=>{process.stderr.write('COLD_CHILD_FAILED\n');process.exitCode=1;});
