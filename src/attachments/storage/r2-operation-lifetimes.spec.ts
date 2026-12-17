import {createProcessingObservationScope} from './processing-quiescence-proof';
import {createReadTransferObservation} from './read-transfer-observation';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {R2AttachmentStorage} from './r2-attachment-storage';
const config={classification:'approved-test' as const,endpoint:'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com',bucket:'congdongngonngu',accessKeyId:'fake',secretAccessKey:'fake'};
const locator={attachmentId:'11111111-1111-4111-8111-111111111111',attemptId:'22222222-2222-4222-8222-222222222222',objectId:'33333333-3333-4333-8333-333333333333',kind:'source' as const};
const tick=()=>new Promise<void>(r=>setImmediate(r));
const deferred=<T>()=>{let resolve!:(v:T)=>void,reject!:(e:unknown)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const observe=(storage:R2AttachmentStorage)=>storage.observeOriginalOperations();
describe('original R2 operation lifetime',()=>{
 it('retains original send after foreground seal and joins its late body actual close',async()=>{
  const send=deferred<unknown>(),closing=deferred<void>();let finishClose!:(error?:Error|null)=>void;
  const body=new Readable({read(){},destroy(error,done){finishClose=()=>done(error);closing.resolve();}});
  const storage=new R2AttachmentStorage(config,{send:()=>send.promise,destroy(){}}),owner=observe(storage);
  const work=storage.head(locator).catch(()=>undefined);owner.sealAndAbort();await work;
  expect(owner.snapshot().state).toBe('SEALED_PENDING');let joined=false;
  const joinedTask=owner.observeOriginalSettlement().then(()=>{joined=true;});
  send.resolve({Body:body});await closing.promise;await tick();expect(joined).toBe(false);
  finishClose();await joinedTask;expect(owner.snapshot().state).toBe('KNOWN_OPERATION_TASKS_SETTLED');
  const receipt=await owner.observeOriginalSettlement();expect(owner.inspectReceipt(receipt)).toBe('KNOWN_OPERATION_TASKS_SETTLED');
  expect(()=>owner.inspectReceipt({...receipt})).toThrow();
 });
 it('retains a rejected SDK original response body until close',async()=>{
  const send=deferred<unknown>(),closing=deferred<void>();let release!:()=>void;
  const body=new Readable({read(){},destroy(error,done){release=()=>done(error);closing.resolve();}});
  const storage=new R2AttachmentStorage(config,{send:()=>send.promise,destroy(){}}),owner=observe(storage);
  const work=storage.head(locator).catch(()=>undefined);owner.sealAndAbort();await work;
  send.reject(Object.assign(new Error('synthetic'),{$response:{body}}));await closing.promise;await tick();
  expect(owner.snapshot().state).toBe('SEALED_PENDING');release();await owner.observeOriginalSettlement();
 });
 it('keeps unsupported body UNKNOWN and never calls a response body accessor',async()=>{
  for(const response of [{Body:{}},Object.defineProperty({},'Body',{get(){throw Error('GETTER_CALLED');}})]){
   const storage=new R2AttachmentStorage(config,{send:async()=>response,destroy(){}}),owner=observe(storage);
   await storage.head(locator).catch(()=>undefined);owner.sealAndAbort();await tick();expect(owner.snapshot().state).toBe('UNKNOWN');
  }
 });
 it('cannot observe retroactively or dispatch after terminal seal',async()=>{
  const send=jest.fn(async()=>({})),storage=new R2AttachmentStorage(config,{send,destroy(){}});
  await storage.head(locator).catch(()=>undefined);expect(()=>observe(storage)).toThrow();
  const other=new R2AttachmentStorage(config,{send,destroy(){}}),owner=observe(other);owner.sealAndAbort();
  await expect(other.confirmAbsent(locator)).rejects.toThrow();expect(send).toHaveBeenCalledTimes(1);
  const foreign=await owner.observeOriginalSettlement();const third=observe(new R2AttachmentStorage(config,{send,destroy(){}}));
  expect(()=>third.inspectReceipt(foreign)).toThrow();
 });
 it('retains admission and forbids its late SDK dispatch after terminal seal',async()=>{
  const admission=deferred<void>(),controller=new AbortController(),send=jest.fn(async()=>({}));
  const transfer=createReadTransferObservation(controller.signal,()=>admission.promise);
  const storage=new R2AttachmentStorage(config,{send,destroy(){}}),owner=observe(storage);
  const work=storage.headTransfer(locator,transfer.ticket,controller.signal).catch(()=>undefined);
  owner.sealAndAbort();await tick();expect(owner.snapshot().state).toBe('SEALED_PENDING');
  expect(send).not.toHaveBeenCalled();admission.resolve();await work;await owner.observeOriginalSettlement();
  expect(send).not.toHaveBeenCalled();await transfer.closed;
 });
 it('waits for PUT source and guard/pipeline actual closure, independently of SDK rejection',async()=>{
  const closing=deferred<void>();let release!:()=>void;
  const body=new Readable({read(){},destroy(error,done){release=()=>done(error);closing.resolve();}});
  const storage=new R2AttachmentStorage(config,{send:async()=>{throw Error('synthetic');},destroy(){}}),owner=observe(storage);
  await storage.putTemporary({locator,body,sizeBytes:1,sha256:createHash('sha256').update('x').digest('hex')}).catch(()=>undefined);
  owner.sealAndAbort();await closing.promise;await tick();expect(owner.snapshot().state).toBe('SEALED_PENDING');
  release();await owner.observeOriginalSettlement();expect(owner.snapshot().pendingBodies).toBe(0);
 });
 it('does not equate provider error or EOF with actual close',async()=>{
  const body=new Readable({read(){},autoDestroy:false});
  const storage=new R2AttachmentStorage(config,{send:async()=>({Body:body}),destroy(){}}),owner=observe(storage);
  await storage.head(locator).catch(()=>undefined);body.emit('error',Error('synthetic'));body.push(null);body.resume();await tick();
  expect(owner.snapshot().pendingBodies).toBe(1);owner.sealAndAbort();await owner.observeOriginalSettlement();
 });
 it('does not invoke accessor/proxy traps on success or rejected original response bodies',async()=>{
  const callback=jest.fn(()=>{throw Error('CALLBACK');});
  const values=[Object.defineProperty({},'Body',{get:callback}),Object.create(Object.defineProperty({},'Body',{get:callback})),
   new Proxy({},{get(_target,key){if(key==='then')return undefined;return callback();},getOwnPropertyDescriptor:callback,getPrototypeOf:callback})];
  for(const value of values){const storage=new R2AttachmentStorage(config,{send:async()=>value,destroy(){}}),owner=observe(storage);
   await storage.head(locator).catch(()=>undefined);owner.sealAndAbort();expect(owner.snapshot().state).toBe('UNKNOWN');}
  const error=Object.assign(new Error('synthetic'),{$response:Object.defineProperty({},'body',{get:callback})});
  const storage=new R2AttachmentStorage(config,{send:async()=>{throw error;},destroy(){}}),owner=observe(storage);
  await storage.head(locator).catch(()=>undefined);owner.sealAndAbort();expect(owner.snapshot().state).toBe('UNKNOWN');expect(callback).not.toHaveBeenCalled();
 });
 it('records destroy uncertainty and rejects borrowed observer methods',async()=>{
  const storage=new R2AttachmentStorage(config,{send:async()=>({}),destroy(){throw Error('synthetic');}}),owner=observe(storage);
  expect(()=>R2AttachmentStorage.prototype.observeOriginalOperations.call(Object.create(R2AttachmentStorage.prototype))).toThrow();
  expect(owner.snapshot().state).toBe('OPEN');expect(observe(storage)).toBe(owner);
  expect(()=>storage.close()).toThrow();owner.sealAndAbort();expect(owner.snapshot().state).toBe('UNKNOWN');
 });

 it('retains a late unsupported body after an external foreground abort as UNKNOWN',async()=>{
  const sent=deferred<unknown>(),controller=new AbortController();
  const transfer=createReadTransferObservation(controller.signal,async()=>{});
  const storage=new R2AttachmentStorage(config,{send:()=>sent.promise,destroy(){}}),owner=observe(storage);
  const work=storage.headTransfer(locator,transfer.ticket,controller.signal).catch(()=>undefined);await tick();
  controller.abort();await work;expect(owner.snapshot().pendingTasks).toBeGreaterThan(0);
  owner.sealAndAbort();sent.resolve({Body:{}});await tick();expect(owner.snapshot().state).toBe('UNKNOWN');
 });
 it('keeps original multi-call recovery enrolled and never dispatches its next step after seal',async()=>{
  const sent=deferred<unknown>(),send=jest.fn(()=>sent.promise);
  const storage=new R2AttachmentStorage(config,{send,destroy(){}}),owner=observe(storage);
  const work=storage.confirmAbsent(locator).catch(()=>undefined);owner.sealAndAbort();await work;
  expect(owner.snapshot().state).toBe('SEALED_PENDING');
  sent.reject(Object.assign(Error('synthetic'),{$metadata:{httpStatusCode:404}}));
  await owner.observeOriginalSettlement();expect(send).toHaveBeenCalledTimes(1);
 });
 it('permits admitted exact recovery before terminal seal without granting post-seal bypass',async()=>{
  const send=jest.fn(async (command:object)=>{if(command.constructor.name==='HeadObjectCommand')throw Object.assign(Error('missing'),{$metadata:{httpStatusCode:404}});return {Contents:[],IsTruncated:false};});
  const storage=new R2AttachmentStorage(config,{send,destroy(){}}),owner=observe(storage);
  await expect(storage.confirmAbsent(locator)).resolves.toEqual({headMissing:true,ownedListingResidual:0});
  expect(owner.snapshot().state).toBe('OPEN');owner.sealAndAbort();await owner.observeOriginalSettlement();
  await expect(storage.confirmAbsent(locator)).rejects.toThrow();expect(send).toHaveBeenCalledTimes(2);
 });
 it('does not retain a valid receipt after a later client destroy uncertainty',async()=>{
  const storage=new R2AttachmentStorage(config,{send:async()=>({}),destroy(){throw Error('synthetic');}}),owner=observe(storage);
  owner.sealAndAbort();const receipt=await owner.observeOriginalSettlement();expect(()=>storage.close()).toThrow();
  expect(()=>owner.inspectReceipt(receipt)).toThrow();expect(owner.snapshot().state).toBe('UNKNOWN');
 });

 it('settles an originally admitted processing HEAD as not-sent when terminal seal wins admission',async()=>{
  const admission=deferred<void>(),controller=new AbortController(),send=jest.fn(async()=>({}));
  const source={locator,sizeBytes:1,sha256:'a'.repeat(64),version:'opaque'};
  const scope=createProcessingObservationScope({owner:Object.freeze({}),source,deadline:performance.now()+30000,signal:controller.signal,admit:()=>admission.promise});scope.activate();
  const storage=new R2AttachmentStorage(config,{send,destroy(){}}),owner=observe(storage);
  const work=storage.headObserved(locator,scope.readTicket('SOURCE_PREFLIGHT_HEAD')).catch(()=>undefined);
  owner.sealAndAbort();admission.resolve();await work;await owner.observeOriginalSettlement();
  let settled=false;const proof=scope.seal(async()=>{}).then(()=>{settled=true;});await tick();
  expect(send).not.toHaveBeenCalled();expect(settled).toBe(true);await proof;scope.release();
 });

});

it('enrolls original call entry before a synchronous transport can seal it',async()=>{
 const sent=deferred<unknown>();let owner!:ReturnType<typeof observe>, atSeal: string | undefined;
 const storage=new R2AttachmentStorage(config,{send:()=>{
   owner.sealAndAbort();
   atSeal=owner.snapshot().state;
   return sent.promise;
 },destroy(){}});
 owner=observe(storage);
 const task=storage.head(locator).catch(()=>undefined);
 await task;
 expect(atSeal).toBe('SEALED_PENDING');
 expect(owner.snapshot().state).toBe('SEALED_PENDING');
 sent.resolve({});
 await owner.observeOriginalSettlement();
 expect(owner.snapshot().state).toBe('KNOWN_OPERATION_TASKS_SETTLED');
});

it('observes foreground abort even when the original send throws synchronously',async()=>{
 let owner!:ReturnType<typeof observe>;
 const storage=new R2AttachmentStorage(config,{send:()=>{owner.sealAndAbort();throw Error('SYNCHRONOUS_TRANSPORT_FAILURE');},destroy(){}});
 owner=observe(storage);
 await expect(storage.head(locator)).rejects.toThrow();
 await tick();
 const receipt=await owner.observeOriginalSettlement();
 expect(owner.inspectReceipt(receipt)).toBe('KNOWN_OPERATION_TASKS_SETTLED');
});
