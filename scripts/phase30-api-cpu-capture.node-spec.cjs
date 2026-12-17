"use strict";
// Isolated real-inspector smoke; child prints fixed outcomes/counts, never profiles.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { resolve } = require("node:path");
test("API capture preserves profiler coexistence and reduces an actually sampled deep stack", () => {
  const helper = pathToFileURL(
    resolve(
      __dirname,
      "../src/attachments/test-admission/diagnostic-api-cpu-capture.ts",
    ),
  ).href;
  const code = `
    import {Session} from 'node:inspector';
    import {createApiCpuCapture,reduceApiCpuProfile} from ${JSON.stringify(helper)};
    const check=value=>{if(!value)throw Error('SMOKE_CHECK');};
    const post=(session,method)=>new Promise((resolve,reject)=>session.post(method,method==='Profiler.setSamplingInterval'?{interval:10000}:{},(error,result)=>error?reject(Error('COMMAND_FAILED')):resolve(result)));
    const busy=(duration=70)=>{const end=performance.now()+duration;let value=1;while(performance.now()<end)value=Math.imul(value,3);return value;};
    function nested(depth){if(depth===0)return busy(200);const value=nested(depth-1);return value+depth;}
    let phase='COEXISTENCE';
    async function scenario(abortCapture){
      const first=new Session();first.connect();
      let controller;
      try{
        await post(first,'Profiler.enable');await post(first,'Profiler.setSamplingInterval');await post(first,'Profiler.start');
        const abort=new AbortController();let registered=false,task,record,debt=false;
        controller=createApiCpuCapture({signal:abort.signal,deadline:performance.now()+5000,register(value){registered=true;task=value;},onDebt(){debt=true;},emit(value){record=value;}});
        check(registered);
        const finish=await controller.begin();busy();
        if(abortCapture)abort.abort();else await finish();
        await task;await controller.join();await finish();
        check(!debt&&controller.snapshot().pendingNative===0&&controller.snapshot().continuations===0);
        check(record&&record.result.state===(abortCapture?'UNAVAILABLE':'COMPLETE'));
        busy();
        let stopped=await post(first,'Profiler.stop');
        check(stopped&&Array.isArray(stopped.profile.nodes)&&stopped.profile.nodes.length>0);
        stopped=undefined;
      }finally{controller?.seal();first.disconnect();}
    }
    async function deepProfile(){
      const session=new Session();session.connect();let stopped;
      try{
        await post(session,'Profiler.enable');await post(session,'Profiler.setSamplingInterval');await post(session,'Profiler.start');
        nested(48);stopped=await post(session,'Profiler.stop');
        const profile=stopped.profile;
        check(Array.isArray(profile.nodes)&&profile.nodes.length<=20000&&Array.isArray(profile.samples)&&profile.samples.length<=4096);
        const parents=new Map(),depths=new Map();
        for(const node of profile.nodes)for(const child of node.children??[])parents.set(child,node.id);
        for(const node of profile.nodes){
          let at=node.id;const path=[];
          while(at!==undefined&&!depths.has(at)){check(path.length<20000);path.push(at);at=parents.get(at);}
          let depth=at===undefined?0:depths.get(at);
          while(path.length)depths.set(path.pop(),++depth);
        }
        let maxDepth=0,maxSampleDepth=0;
        for(const depth of depths.values())maxDepth=Math.max(maxDepth,depth);
        for(const id of profile.samples)maxSampleDepth=Math.max(maxSampleDepth,depths.get(id)??0);
        check(maxDepth>32&&maxSampleDepth>32);
        phase='DEEP_REDUCTION';
        check(reduceApiCpuProfile(profile).state==='COMPLETE');
      }finally{stopped=undefined;session.disconnect();}
    }
    try{
      await scenario(false);await scenario(true);
      phase='DEEP_GRAPH';await deepProfile();
      process.stdout.write(JSON.stringify({outcome:'API_CPU_CAPTURE_COEXISTENCE_OK',node:process.version,scenarios:3,deepSampleDepthVerified:true})+'\\n');
    }catch{process.stdout.write(phase==='DEEP_REDUCTION'?'API_CPU_CAPTURE_DEEP_REDUCTION_FAILED\\n':'API_CPU_CAPTURE_SMOKE_FAILED\\n');process.exitCode=1;}
  `;
  const child = spawnSync(
    process.execPath,
    [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "--input-type=module",
      "-e",
      code,
    ],
    {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 4096,
      env: { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" },
    },
  );
  assert.equal(
    child.status,
    0,
    child.stdout === "API_CPU_CAPTURE_DEEP_REDUCTION_FAILED\n"
      ? "API_CPU_CAPTURE_DEEP_REDUCTION_FAILED"
      : "API_CPU_CAPTURE_CHILD_FAILED",
  );
  assert.equal(child.stderr === "", true, "API_CPU_CAPTURE_UNEXPECTED_STDERR");
  let result;
  try {
    result = JSON.parse(child.stdout);
  } catch {
    assert.fail("API_CPU_CAPTURE_INVALID_FIXED_OUTCOME");
  }
  assert.equal(
    result?.outcome === "API_CPU_CAPTURE_COEXISTENCE_OK" &&
      result?.node === process.version &&
      result?.scenarios === 3 &&
      result?.deepSampleDepthVerified === true,
    true,
    "API_CPU_CAPTURE_INVALID_FIXED_OUTCOME",
  );
});
