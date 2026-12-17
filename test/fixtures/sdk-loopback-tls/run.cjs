'use strict';
// TEST ONLY self-signed CA loaded in a separate child through NODE_EXTRA_CA_CERTS.
const assert=require('node:assert/strict'),https=require('node:https'),fs=require('node:fs');
const {HttpRequest}=require('@smithy/core/protocols');
const {S3Client,HeadObjectCommand}=require('@aws-sdk/client-s3');
const {createOwnedSdkHttpTransport}=require(process.argv[2]);
const key=fs.readFileSync(process.argv[3]),cert=fs.readFileSync(process.argv[4]);
let held=0;const paths=[];
const server=https.createServer({key,cert},(req,res)=>{paths.push(req.url);req.resume();if(req.url==='/hold'){held++;return;}if(req.url==='/body'){res.write('partial');return;}res.end('ok');});
server.on('checkContinue',(req,res)=>{res.writeContinue();req.resume();req.once('end',()=>res.end('ok'));});
const accepted=new Set();server.on('connection',socket=>{accepted.add(socket);socket.once('close',()=>accepted.delete(socket));});
function consume(body){return new Promise((resolve,reject)=>{body.on('error',reject);body.on('end',resolve);body.resume();});}
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=server.address().port,origin=`https://127.0.0.1:${port}`;
 const owner=createOwnedSdkHttpTransport(origin);
 try{
  if(process.argv[5]==='untrusted'){
   await assert.rejects(owner.handler.handle(new HttpRequest({protocol:'https:',hostname:'127.0.0.1',port,path:'/',method:'GET'})),error=>/CERT|SELF_SIGNED/.test(error.code));
   owner.observation.sealAndAbort();
   const rejectedReceipt=await owner.observation.observeOriginalSettlement();
   assert.equal(owner.observation.inspectReceipt(rejectedReceipt),'KNOWN_SDK_TRANSPORT_TASKS_CLOSED');
   process.stdout.write('OWNED_TLS_REJECT_UNTRUSTED_CLOSE_PASS\n');return;
  }
  for(let i=0;i<2;i++){
   const {response}=await owner.handler.handle(new HttpRequest({protocol:'https:',hostname:'127.0.0.1',port,path:'/',method:'GET'}));
   await consume(response.body);
  }
  assert.equal(owner.observation.snapshot().socketsCreated,1,'keepalive reuses exact owned TLS socket');
  const values=['before'],query={q:values},queryOwner=createOwnedSdkHttpTransport(origin);
  const capturedQuery=queryOwner.handler.handle(new HttpRequest({protocol:'https:',hostname:'127.0.0.1',port,path:'/',method:'GET',query}));
  values[0]='after';query.q=['replacement'];
  await consume((await capturedQuery).response.body);
  assert(paths.includes('/?q=before'),'query string arrays detached before first stock config await');
  assert(!paths.some(path=>path.includes('after')||path.includes('replacement')),'later query mutation never selects outgoing request');
  queryOwner.observation.sealAndAbort();await queryOwner.observation.observeOriginalSettlement();
  const {response}=await owner.handler.handle(new HttpRequest({protocol:'https:',hostname:'127.0.0.1',port,path:'/',method:'PUT',headers:{Expect:'100-continue','content-length':'1'},body:Buffer.from('x')}));
  await consume(response.body);
  assert.equal(owner.observation.snapshot().socketsCreated,1,'Expect100 must not create an unowned ad hoc Agent');
  owner.observation.sealAndAbort();
  const receipt=await owner.observation.observeOriginalSettlement();
  assert.equal(owner.observation.inspectReceipt(receipt),'KNOWN_SDK_TRANSPORT_TASKS_CLOSED');
  assert.deepEqual([owner.observation.snapshot().liveRequests,owner.observation.snapshot().liveSockets],[0,0]);
  process.stdout.write('OWNED_TLS_REUSE_EXPECT_CLOSE_PASS\n');
  const queued=createOwnedSdkHttpTransport(origin);
  const tasks=Array.from({length:51},()=>queued.handler.handle(new HttpRequest({protocol:'https:',hostname:'127.0.0.1',port,path:'/hold',method:'GET'})));
  for(const task of tasks)void task.catch(()=>{});
  await new Promise((resolve,reject)=>{const start=Date.now(),timer=setInterval(()=>{if(held===50){clearInterval(timer);resolve();}else if(Date.now()-start>8000){clearInterval(timer);reject(Error('QUEUE_NOT_OBSERVED'));}},5);});
  assert.equal(queued.observation.snapshot().requestsCreated,51);
  assert.equal(queued.observation.snapshot().socketsCreated,50);
  queued.observation.sealAndAbort();
  const outcomes=await Promise.allSettled(tasks);
  assert(outcomes.every(result=>result.status==='rejected'));
  const queueReceipt=await queued.observation.observeOriginalSettlement();
  assert.equal(queued.observation.inspectReceipt(queueReceipt),'KNOWN_SDK_TRANSPORT_TASKS_CLOSED');
  assert.equal(queued.observation.snapshot().liveRequests,0);
  assert.equal(queued.observation.snapshot().liveSockets,0);
  process.stdout.write('OWNED_TLS_QUEUED_ABORT_CLOSE_PASS\n');
  const slow=createOwnedSdkHttpTransport(origin);
  const slowResponse=await slow.handler.handle(new HttpRequest({protocol:'https:',hostname:'127.0.0.1',port,path:'/body',method:'GET'}));
  const body=slowResponse.response.body;
  body.on('error',()=>{});
  const bodyClosed=new Promise(resolve=>body.once('close',resolve));
  assert.equal(slow.observation.snapshot().liveRequests,1);
  assert.equal(slow.observation.snapshot().liveSockets,1);
  slow.observation.sealAndAbort();
  await Promise.all([bodyClosed,slow.observation.observeOriginalSettlement()]);
  process.stdout.write('OWNED_TLS_HEADERS_NOT_CLOSE_PASS\n');
  const sdkOwner=createOwnedSdkHttpTransport(origin);
  const sdk=new S3Client({endpoint:origin,region:'auto',forcePathStyle:true,maxAttempts:1,requestHandler:sdkOwner.handler,credentials:{accessKeyId:'public-loopback-test',secretAccessKey:'public-loopback-test'}});
  try{
   await sdk.send(new HeadObjectCommand({Bucket:'loopback-test',Key:'fixed-test-object'}));
   sdk.destroy();
   const sdkReceipt=await sdkOwner.observation.observeOriginalSettlement();
   assert.equal(sdkOwner.observation.inspectReceipt(sdkReceipt),'KNOWN_SDK_TRANSPORT_TASKS_CLOSED');
   assert.equal(sdkOwner.observation.snapshot().requestsCreated,1);
   process.stdout.write('OWNED_GENUINE_SDK_TLS_CLOSE_PASS\n');
  }finally{sdk.destroy();}
 }finally{
  owner.observation.sealAndAbort();
  for(const socket of accepted)socket.destroy();
  await new Promise(resolve=>server.close(resolve));
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
setTimeout(()=>{console.error('TLS_TEST_WATCHDOG');process.exit(1);},15000).unref();
