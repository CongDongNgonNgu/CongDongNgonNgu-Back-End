"use strict";
/* Real actual-header Linux tests; unsupported hosts fail, never skip as proof. */
const {test,before,after}=require("node:test"),a=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto"),{spawnSync}=require("node:child_process");
const env=Object.freeze({PATH:"/usr/sbin:/usr/bin:/sbin:/bin",LANG:"C",LC_ALL:"C"}),sha=b=>crypto.createHash("sha256").update(b).digest("hex");
let directory,binary,binarySha,hostNS,headerSha,fixtureSha,hasClose;const observed=[];
before(()=>{
 a.equal(process.platform,"linux","NOT_RUN_LINUX: Windows supports node --check only");
 a.equal(process.getuid(),0,"NOT_RUN_ROOT: invoke reviewed namespace harness as root");
 hostNS=fs.readlinkSync("/proc/self/ns/pid");a.match(hostNS,/^pid:\[\d+\]$/);
 const header=fs.readFileSync(path.join(__dirname,"owned-child-core.h")),fixture=fs.readFileSync(path.join(__dirname,"owned-child-core-regression.c"));headerSha=sha(header);fixtureSha=sha(fixture);hasClose=header.toString().includes("static void close_child_hint(void)");
 directory=fs.mkdtempSync(path.join(os.tmpdir(),"phase30-child-core-regression-"));fs.chmodSync(directory,0o755);
 fs.writeFileSync(path.join(directory,"owned-child-core.h"),header,{flag:"wx"});fs.writeFileSync(path.join(directory,"probe.c"),fixture,{flag:"wx"});binary=path.join(directory,"probe");
 const args=["-std=c11","-D_FORTIFY_SOURCE=2","-O2","-Wall","-Wextra","-Werror","-Wpedantic",...(hasClose?["-DAUDIT_HAS_HINT_CLOSE=1"]:[]),path.join(directory,"probe.c"),"-o",binary],built=spawnSync("cc",args,{env,encoding:"utf8",shell:false,timeout:10000,maxBuffer:16384});
 a.equal(built.error,undefined);a.equal(built.status,0,"strict actual-header compile: "+built.stderr);fs.chmodSync(binary,0o755);binarySha=sha(fs.readFileSync(binary));
});
after(()=>{
 try{if(binarySha){const report={kind:"ACTUAL_OWNED_CHILD_CORE_CASE_OBSERVATIONS",scope:"RAW_CASES_ONLY_NODE_TEST_EXIT_AUTHORITATIVE_NOT_RENDER_OR_FULL_JOB_ACCEPTANCE",kernel:os.release(),headerSha256:headerSha,fixtureSha256:fixtureSha,binarySha256:binarySha,hasOriginalHintClose:hasClose,cases:observed};fs.writeFileSync("phase30-owned-child-core-report.json",JSON.stringify(report,null,2)+"\n",{flag:"wx"});console.info(JSON.stringify(report));}}
 finally{if(directory){a.equal(path.dirname(directory),fs.realpathSync(os.tmpdir()));a(path.basename(directory).startsWith("phase30-child-core-regression-"));a.equal(fs.realpathSync(directory),directory);a(!fs.lstatSync(directory).isSymbolicLink());fs.rmSync(directory,{recursive:true});}}
});
function run(scenario,reason){
 a.equal(sha(fs.readFileSync(binary)),binarySha);
 const r=spawnSync("unshare",["--pid","--fork","--mount-proc","--kill-child=SIGKILL","--",binary,scenario,hostNS],{env,encoding:"utf8",shell:false,timeout:10000,maxBuffer:8192,killSignal:"SIGKILL"});
 a.equal(r.error,undefined,"owned namespace launch/timeout");a.equal(r.signal,null);a.equal(r.stderr,"");a.equal(r.status,reason?42:0,r.stdout);const lines=r.stdout.trim().split("\n");a.equal(lines.length,1);const value=JSON.parse(lines[0]);observed.push(value);
 a.equal(value.status,reason?"UNKNOWN":"PASS");if(reason){a.equal(value.reason,reason);return value;}a.equal(value.case,scenario);a.equal(value.hintOpens,1,"one original proc descriptor for every repeated discovery");a.equal(value.hintCloses,1,"exact original descriptor close is required before success");return value;
}
test("actual shared header sees a new direct child after first empty read",()=>{const v=run("direct-freshness");a.equal(v.records,1);a.equal(v.rootOk,true);});
test("same descriptor observes an adopted grandchild after root death",()=>{a.equal(run("adopt-freshness").records,2);});
test("original pidfd cancellation reaps the child before final close",()=>{const v=run("cancel");a.equal(v.stopped,true);a.equal(v.rootSignal,9);});
test("positional discovery retries the original EINTR read",()=>{const v=run("read-eintr");a.equal(v.interrupted,1);a.equal(v.hintReads,2);});
test("a repeated final close never closes a recycled descriptor",()=>{run("double-close");});
test("forked child cannot use its parent's retained proc descriptor",()=>{a.equal(run("owner-fork").childRejected,true);});
test("forked child cannot close its parent\'s retained proc descriptor",()=>{a.equal(run("owner-fork-close").childRejected,true);});
test("30000 live-child samples use one fd without changing read frequency",()=>{const v=run("bench-live");a.equal(v.iterations,30000);a.equal(v.hotLoopHintReads,30000);a.equal(v.hotLoopHintOpens,0);a.equal(v.hotLoopHintCloses,0);});
for(const [scenario,reason]of [["open-error","HINT_OPEN"],["read-error","HINT_READ"],["close-error","HINT_READ"],["close-eintr","HINT_READ"],["bad-format","HINT_FORMAT"],["overflow","HINT_READ"],["invalidated-fd","HINT_READ"],["capacity","RECORD_CAPACITY"],["pidfd-error","PIDFD_CAPTURE"],["close-while-live","HINT_CLOSE_LIVE"],["use-after-close","HINT_CLOSED"]]){
 test("retains UNKNOWN without a clean receipt for "+scenario,()=>{run(scenario,reason);});
}
