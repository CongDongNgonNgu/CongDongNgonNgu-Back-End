'use strict';
/** Explicit TEST tooling only. No env-file loading or runtime import/hook. */
async function main(args=process.argv.slice(2)) {
 if(args.length>1||(args.length===1&&!['--check','--apply'].includes(args[0])))throw Error('DIAGNOSTIC_SCHEMA_ARGUMENTS');
 const apply=args[0]==='--apply';
 const {validatedTestTarget}=require('./phase30-sql-target.cjs');
 const connectionString=process.env.PHASE22_TEST_DATABASE_URL||process.env.DATABASE_URL;
 if(!connectionString||validatedTestTarget(connectionString).local)throw Error('REMOTE_TEST_REQUIRED');
 const {createDiagnosticPgOwner}=require('../dist/attachments/test-admission/diagnostic-pg-owner');
 const {prepareDiagnosticSchema}=require('../dist/attachments/test-admission/diagnostic-schema-installation');
 const owner=createDiagnosticPgOwner({connectionString}),abort=new AbortController();
 const terminate=()=>abort.abort(),deadline=performance.now()+25000;
 process.once('SIGTERM',terminate);const timer=setTimeout(terminate,25000);timer.unref();
 let failed=false,result;
 try{result=await prepareDiagnosticSchema(owner.sql,abort.signal,deadline,apply);}catch{failed=true;}
 // The recipe returns its ORIGINAL transaction/helper task, never an abort race.
 // Original pool/client closure is still required, even on a rejected transaction.
 try{const receipt=await owner.finishResourcePhase();owner.inspectClosure(receipt);}catch{failed=true;}
 finally{clearTimeout(timer);process.removeListener('SIGTERM',terminate);}
 if(failed)throw Error('DIAGNOSTIC_SCHEMA_UNCONFIRMED');
 console.log(JSON.stringify({kind:'DIAGNOSTIC_SCHEMA_PREPARATION',mode:apply?'APPLY':'CHECK',schema:'phase30_test_execution',state:result.state,scope:'schema tooling only; no operator/deployment/runtime approval'}));
}
if(require.main===module)main().catch(()=>{console.error('DIAGNOSTIC_SCHEMA_PREPARATION_FAILED: review actual canonical state before retry; no automatic reset');process.exitCode=1;});
module.exports={main};
