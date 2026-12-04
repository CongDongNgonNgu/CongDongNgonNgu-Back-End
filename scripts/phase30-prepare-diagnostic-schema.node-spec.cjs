'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),path=require('node:path');
const script=path.join(__dirname,'phase30-prepare-diagnostic-schema.cjs');
function run(args,extra={}){const env={...extra};for(const key of ['PATH','SystemRoot','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];return spawnSync(process.execPath,[script,...args],{env,encoding:'utf8',timeout:10000,windowsHide:true});}
test('invalid mode rejects before credentials, compiled-module loading or database work',()=>{const result=run(['--reset']);assert.equal(result.status,1);assert.match(result.stderr,/DIAGNOSTIC_SCHEMA_PREPARATION_FAILED/);assert.doesNotMatch(result.stderr,/Cannot find module|password|postgresql:/);});
test('default check never auto-loads an env file',()=>{const result=run([]);assert.equal(result.status,1);assert.match(result.stderr,/DIAGNOSTIC_SCHEMA_PREPARATION_FAILED/);assert.equal(result.stdout,'');});
test('local CI or arbitrary URL is never accepted by the explicit remote TEST installer',()=>{for(const value of ['postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci','postgresql://user:PUBLIC_TEST_SECRET@foreign.invalid/neondb?sslmode=require']){const result=run(['--apply'],{PHASE22_TEST_DATABASE_URL:value});assert.equal(result.status,1);assert.match(result.stderr,/DIAGNOSTIC_SCHEMA_PREPARATION_FAILED/);assert.doesNotMatch(result.stderr,/PUBLIC_TEST_SECRET|foreign.invalid|Cannot find module/);}});
test('original process env-file loader tripwire remains untouched during default check',()=>{
 const code='let trips=0;process.loadEnvFile=()=>{trips++;throw Error("ENV_FILE_READ");};require('+JSON.stringify(script)+').main([]).then(()=>{process.exitCode=2;},()=>{console.log(JSON.stringify({trips}));});';
 const env={};for(const key of ['PATH','SystemRoot','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];const result=spawnSync(process.execPath,['-e',code],{env,encoding:'utf8',timeout:10000,windowsHide:true});assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout),{trips:0});
});
