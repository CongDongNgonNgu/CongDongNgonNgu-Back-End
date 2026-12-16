import {Agent,createServer,request} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {OriginalStartupRuntimeCapsule} from './diagnostic-http-runtime';
jest.mock('./startup-expectation-reader',()=>({assertOriginalStartupRuntimeCapsule:jest.fn()}));
const {assertOriginalStartupRuntimeCapsule}=require('./startup-expectation-reader');
const load=()=>require('./diagnostic-http-runtime') as typeof import('./diagnostic-http-runtime');
const tick=()=>new Promise<void>(r=>setImmediate(r));
async function freePort(){const server=createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as AddressInfo).port;await new Promise<void>(r=>server.close(()=>r()));return port;}
const get=(port:number,path:string,method='GET')=>new Promise<{status:number;body:string;headers:any}>(resolve=>{const req=request({host:'127.0.0.1',port,path,method,agent:false},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode!,body,headers:res.headers}));});req.end();});
let previous:string|undefined;beforeEach(()=>{previous=process.env.PORT;jest.mocked(assertOriginalStartupRuntimeCapsule).mockReset();});afterEach(()=>{if(previous===undefined)delete process.env.PORT;else process.env.PORT=previous;});
const capsule=()=>({reader:Object.freeze({stop:jest.fn()}),sql:{},identity:Object.freeze({waitingNonce:'synthetic',service:'srv-dahnerh594qs73fp3420'}),signal:new AbortController().signal}) as unknown as OriginalStartupRuntimeCapsule;
it('serves fixed health on one actual server and denies attachment aliases before any application',async()=>{
 process.env.PORT=String(await freePort());const owner=load().createOriginalDiagnosticHttpRuntime(capsule());await owner.ready;
 try{const health=await get(Number(process.env.PORT),'/api/v1/health');expect(health.status).toBe(200);expect(JSON.parse(health.body).data.status).toBe('ok');
 const head=await get(Number(process.env.PORT),'/api/v1/health','HEAD');expect(head.status).toBe(200);expect(head.body).toBe('');
 for(const path of ['/api/v1/attachments','/API/v1/attachments','/api//v1/attachments','/api/v1/%61ttachments'])expect((await get(Number(process.env.PORT),path)).status).toBe(503);
 expect(owner.snapshot().state).toBe('WAITING');}finally{await owner.stop();}
 const receipt=await owner.observeOriginalClosure();expect(owner.inspectClosure(receipt)).toBe('OWNED_WAITING_HTTP_CLOSED');expect(()=>owner.inspectClosure({...receipt})).toThrow();
});
it('rejects foreign capsule and invalid actual PORT before creating a listener',()=>{
 jest.mocked(assertOriginalStartupRuntimeCapsule).mockImplementationOnce(()=>{throw Error('FOREIGN');});expect(()=>load().createOriginalDiagnosticHttpRuntime(capsule())).toThrow('FOREIGN');
 for(const port of ['', '0','65536','1e3','-1']){process.env.PORT=port;expect(()=>load().createOriginalDiagnosticHttpRuntime(capsule())).toThrow();}
});
it('does not reuse the original capsule after stop',async()=>{process.env.PORT=String(await freePort());const original=capsule(),owner=load().createOriginalDiagnosticHttpRuntime(original);await owner.ready;await owner.stop();expect(()=>load().createOriginalDiagnosticHttpRuntime(original)).toThrow();});

it('retains health keepalive socket after response finish until actual terminal close',async()=>{
 process.env.PORT=String(await freePort());const owner=load().createOriginalDiagnosticHttpRuntime(capsule()),agent=new Agent({keepAlive:true});await owner.ready;
 try{await new Promise<void>(resolve=>{const req=request({host:'127.0.0.1',port:Number(process.env.PORT),path:'/api/v1/health',agent},res=>{res.resume();res.once('end',resolve);});req.end();});await tick();
 expect(owner.snapshot().sockets).toBe(1);let settled=false;const original=owner.observeOriginalClosure().then(()=>{settled=true;});await tick();expect(settled).toBe(false);await owner.stop();await original;expect(owner.snapshot().sockets).toBe(0);
 }finally{agent.destroy();await owner.stop();}
});
it('aborts the original waiting owner when its genuine signal aborts',async()=>{
 process.env.PORT=String(await freePort());const controller=new AbortController(),c=capsule();const original={...c,signal:controller.signal} as OriginalStartupRuntimeCapsule;const owner=load().createOriginalDiagnosticHttpRuntime(original);await owner.ready;controller.abort();await owner.observeOriginalClosure();expect(owner.snapshot().state).toBe('CLOSED');expect(c.reader.stop).toHaveBeenCalledTimes(1);
});

it('rechecks original capsule liveness at actual listen ACK before reporting ready',async()=>{
 process.env.PORT=String(await freePort());jest.mocked(assertOriginalStartupRuntimeCapsule).mockImplementationOnce(()=>{}).mockImplementation(()=>{throw Error('REVOKED');});
 const owner=load().createOriginalDiagnosticHttpRuntime(capsule());try{await expect(owner.ready).rejects.toThrow();}finally{await owner.stop();}expect(owner.snapshot().state).toBe('CLOSED');
});

it('actually cancels fixed-IP listen before ACK and joins original close without waiting for a suppressed listening event',async()=>{
 process.env.PORT=String(await freePort());const owner=load().createOriginalDiagnosticHttpRuntime(capsule());const original=owner.stop();let timer:ReturnType<typeof setTimeout>|undefined;
 try{await expect(owner.ready).rejects.toThrow();await Promise.race([original,new Promise<never>((_r,reject)=>{timer=setTimeout(()=>reject(Error('ORIGINAL_CLOSE_JOIN_TIMEOUT')),1500);})]);expect(owner.snapshot()).toMatchObject({state:'CLOSED',pendingListen:false,sockets:0,requests:0,responses:0});}
 finally{if(timer)clearTimeout(timer);void owner.stop();}
});

it('known occupied-port startup failure rejects ready but joins actual failed-bind server closure',async()=>{
 const occupied=createServer();await new Promise<void>(resolve=>occupied.listen(0,'0.0.0.0',resolve));process.env.PORT=String((occupied.address() as AddressInfo).port);
 const owner=load().createOriginalDiagnosticHttpRuntime(capsule());let timer:ReturnType<typeof setTimeout>|undefined;
 try{await expect(owner.ready).rejects.toThrow();const receipt=await Promise.race([owner.observeOriginalClosure(),new Promise<never>((_r,reject)=>{timer=setTimeout(()=>reject(Error('KNOWN_FAILED_BIND_JOIN_TIMEOUT')),1500);})]);expect(owner.inspectClosure(receipt)).toBe('OWNED_WAITING_HTTP_CLOSED');expect(owner.snapshot()).toMatchObject({state:'CLOSED',pendingListen:false,sockets:0,requests:0,responses:0});}
 finally{if(timer)clearTimeout(timer);void owner.stop();await new Promise<void>(resolve=>occupied.close(()=>resolve()));}
});

it('an unexpected live server error remains UNKNOWN even after its actual close',async()=>{
 const http=require('node:http'),original=http.createServer;let server:ReturnType<typeof createServer>|undefined;
 const capture=jest.spyOn(http,'createServer').mockImplementation((...args:any[])=>{server=original(...args);return server;});
 try{process.env.PORT=String(await freePort());const owner=load().createOriginalDiagnosticHttpRuntime(capsule());await owner.ready;
 const closed=new Promise<void>(resolve=>server!.once('close',()=>resolve()));server!.emit('error',Error('SYNTHETIC_UNEXPECTED_ERROR'));await closed;await tick();expect(owner.snapshot().state).toBe('UNKNOWN');
 let joined=false;void owner.observeOriginalClosure().then(()=>{joined=true;});await tick();expect(joined).toBe(false);void owner.stop();
 }finally{capture.mockRestore();}
});
