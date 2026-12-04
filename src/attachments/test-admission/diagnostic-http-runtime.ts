import {types} from 'node:util';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import type {DiagnosticPgSql} from './diagnostic-pg-owner';
import type {createDiagnosticStartupExpectation,StartupWaitingIdentity} from './startup-expectation-reader';
import {success} from '../../common/http/api-response';
export interface OriginalStartupRuntimeCapsule {
 readonly reader:NonNullable<ReturnType<typeof createDiagnosticStartupExpectation>>;
 readonly sql:DiagnosticPgSql;
 readonly identity:Readonly<StartupWaitingIdentity>;
 readonly signal:AbortSignal;
}
declare const closureBrand:unique symbol;
export interface WaitingHttpClosure {readonly [closureBrand]:true;}
const used=new WeakSet<object>();
const unavailable=()=>Error('DIAGNOSTIC_HTTP_RUNTIME');
/** Internal fixed consumer only. Public minting belongs exclusively to the reader owner. */
export function createOriginalDiagnosticHttpRuntime(capsule:OriginalStartupRuntimeCapsule){
 // Lazy edge avoids reader?fixed factory?reader initialization cycles. No fallback verifier.
 const {assertOriginalStartupRuntimeCapsule}=require('./startup-expectation-reader');
 if(typeof assertOriginalStartupRuntimeCapsule!=='function')throw unavailable();
 assertOriginalStartupRuntimeCapsule(capsule);
 if(used.has(capsule)||capsule.signal.aborted)throw unavailable();
 const raw=process.env.PORT;
 if(typeof raw!=='string'||!/^[1-9][0-9]{0,4}$/.test(raw)||Number(raw)>65535)throw unavailable();
 used.add(capsule);
 const sockets=new Set<Socket>(),requests=new Set<IncomingMessage>(),responses=new Set<ServerResponse>();
 let sealed=false,unknown=false,closed=false,listenSettled=false,readySettled=false,closeRequested=false;
 let receipt:WaitingHttpClosure|undefined;
 let resolveClosure!:(value:WaitingHttpClosure)=>void;
 const closure=new Promise<WaitingHttpClosure>(resolve=>{resolveClosure=resolve;});
 let resolveReady!:()=>void,rejectReady!:(error:Error)=>void;
 const ready=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});void ready.catch(()=>undefined);
 function complete(){if(sealed&&closed&&listenSettled&&!unknown&&!sockets.size&&!requests.size&&!responses.size&&!receipt){receipt=Object.freeze({}) as WaitingHttpClosure;resolveClosure(receipt);}}
 function settleReady(error?:Error){if(readySettled)return;readySettled=true;error?rejectReady(error):resolveReady();}
 // Own all transport references from creation, not after Nest/health acceptance.
 const server=createServer((req,res)=>{
  if(!sockets.has(req.socket)){unknown=true;req.destroy();return;}
  requests.add(req);responses.add(res);
  req.once('close',()=>{requests.delete(req);complete();});res.once('close',()=>{responses.delete(res);complete();});
  req.on('error',()=>{req.destroy();});res.on('error',()=>{res.destroy();});
  try{
   assertOriginalStartupRuntimeCapsule(capsule);
   if(sealed||capsule.signal.aborted)throw unavailable();
   // No parser, auth, Nest or resource work is reachable in this waiting phase.
   const health=req.url==='/api/v1/health'&&(req.method==='GET'||req.method==='HEAD');
   const environment=process.env.NODE_ENV;
   if(!['development','test','production'].includes(environment??''))throw unavailable();
   const value=health?success({status:'ok',service:'congdongngonngu-backend',environment}):{success:false,error:{code:'ATTACHMENTS_UNAVAILABLE',message:'Attachments are temporarily unavailable'}};
   const bytes=Buffer.from(JSON.stringify(value));res.statusCode=health?200:503;
   res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Content-Length',bytes.length);res.setHeader('Cache-Control','private, no-store');
   if(!health)res.setHeader('Connection','close');res.end(req.method==='HEAD'?undefined:bytes);
  }catch{res.destroy();}
 });
 server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>socket.destroy());socket.once('close',()=>{sockets.delete(socket);complete();});if(sealed)socket.destroy();});
 server.on('clientError',(_error,socket)=>{socket.destroy();});
 server.on('error',(error:Error)=>{
  const own=(key:string)=>{const descriptor=Object.getOwnPropertyDescriptor(error,key);return descriptor&&'value'in descriptor?descriptor.value:undefined;};
  const knownFailedBind=!listenSettled&&!closed&&!types.isProxy(error)&&types.isNativeError(error)&&
   own('code')==='EADDRINUSE'&&own('syscall')==='listen'&&own('address')==='0.0.0.0'&&own('port')===Number(raw);
  // Startup rejection and original transport closure are separate outcomes.
  // Stock Node closes/nulls a failed bind handle before emitting this exact error.
  if(!knownFailedBind)unknown=true;
  listenSettled=true;settleReady(unavailable());stop();
 });
 server.on('close',()=>{
  closed=true;
  // Fixed IPv4 + exclusive stock Node listen: close invalidates its listening generation.
  // dns.lookup(IP) queues no native DNS work; its nextTick precedes this close event.
  // A cancelled original attempt suppresses listening rather than calling its callback.
  if(sealed&&closeRequested)listenSettled=true;
  settleReady(unavailable());complete();
 });
 function requestTransportClose(){closeRequested=true;try{server.close(()=>undefined);}catch{unknown=true;}}
 function stop(){
  if(!sealed){sealed=true;try{capsule.reader.stop();}catch{unknown=true;}capsule.signal.removeEventListener('abort',stop);
   for(const res of responses)res.destroy();for(const req of requests)req.destroy();for(const socket of sockets)socket.destroy();
  }
  // Retry the original close request if a sealed listener ever reports a late ACK.
  // The callback itself remains insufficient; actual close is always required.
  if(!closed)requestTransportClose();
  complete();return closure;
 }
 capsule.signal.addEventListener('abort',stop,{once:true});
 // The original listen lifetime is registered by state before dispatch/reentrancy.
 try{server.listen({port:Number(raw),host:'0.0.0.0',exclusive:true},()=>{closed=false;if(receipt)unknown=true;listenSettled=true;try{assertOriginalStartupRuntimeCapsule(capsule);if(sealed||capsule.signal.aborted)throw unavailable();settleReady();}catch{settleReady(unavailable());stop();}complete();});}
 catch{unknown=true;listenSettled=true;settleReady(unavailable());stop();}
 if(capsule.signal.aborted)stop();
 return Object.freeze({ready,identity:()=>capsule.identity,snapshot:()=>Object.freeze({state:unknown?'UNKNOWN':receipt?'CLOSED':sealed?'STOPPING':'WAITING',pendingListen:!listenSettled,sockets:sockets.size,requests:requests.size,responses:responses.size}),stop,observeOriginalClosure:()=>closure,
  inspectClosure(value:WaitingHttpClosure){if(!receipt||value!==receipt||unknown)throw unavailable();return 'OWNED_WAITING_HTTP_CLOSED' as const;}});
}
