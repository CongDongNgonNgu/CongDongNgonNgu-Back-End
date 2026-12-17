import { isAbsolute, resolve } from 'node:path';

declare const scopeBrand: unique symbol;
export interface JobArchivalScope { readonly [scopeBrand]: true }
/** Observation only; never accepted as an authorization proof. */
export type ArchivalVerificationObservation="VERIFIED_NOW"|"REUSED"|"STANDALONE_VERIFIED";
interface ScopeFacts {
  owner: object;
  directory: string;
  signal: AbortSignal;
  deadline: number;
  verified: boolean;
  verifying: boolean;
  sealed: boolean;
}
const scopes=new WeakMap<object,ScopeFacts>(),bindings=new WeakMap<object,ScopeFacts>();
const unavailable=():never=>{throw Error('PROCESSING_UNAVAILABLE');};
function facts(scope:JobArchivalScope,owner:object):ScopeFacts {
  const value=scope&&typeof scope==='object'?scopes.get(scope):undefined;
  return value&&value.owner===owner?value:unavailable();
}
function live(value:ScopeFacts):void {
  if(value.signal.aborted)throw Error('PROCESSING_CANCELLED');
  if(performance.now()>=value.deadline)throw Error('PROCESSING_TIMEOUT');
  if(value.sealed)return unavailable();
}
/** Constructor-only private state: no filesystem/network work or retained archive bytes. */
export function createJobArchivalScope(owner:object,directory:string,signal:AbortSignal,deadline:number):JobArchivalScope {
  const now=performance.now();
  if(!owner||typeof owner!=='object'||typeof directory!=='string'||!isAbsolute(directory)||resolve(directory)!==directory||!(signal instanceof AbortSignal)||signal.aborted||!Number.isFinite(deadline)||deadline<=now||deadline>now+15000)return unavailable();
  const scope=Object.freeze({}) as JobArchivalScope;
  scopes.set(scope,{owner,directory,signal,deadline,verified:false,verifying:false,sealed:false});
  return scope;
}
/** Called only by the fixed admission manager, after original observer preparation. */
export function bindJobArchivalInvocation(scope:JobArchivalScope,owner:object,invocation:object):void {
  // Identity registration is not permission to run; retain even an expired/sealed original.
  const value=facts(scope,owner);
  if(!invocation||Object.getPrototypeOf(invocation)!==Object.prototype||!Object.isFrozen(invocation)||Reflect.ownKeys(invocation).length||bindings.has(invocation))return unavailable();
  bindings.set(invocation,value);
}
/** The verifier is fixed observer code, never a request/worker callback or a completion claim. */
export async function verifyJobArchives(invocation:object,directory:string,signal:AbortSignal,deadline:number,verify:()=>Promise<void>):Promise<ArchivalVerificationObservation> {
  const value=bindings.get(invocation);
  if(typeof verify!=='function')return unavailable();
  if(!value){const original=verify();if(!(original instanceof Promise))return unavailable();await original;return "STANDALONE_VERIFIED";}
  let started=false;
  try{
    live(value);
    if(value.directory!==directory||value.signal!==signal||!Number.isFinite(deadline)||deadline>value.deadline||deadline<=performance.now())return unavailable();
    if(value.verifying)return unavailable();
    if(value.verified)return "REUSED";
    value.verifying=true;started=true;
    const original=verify();if(!(original instanceof Promise))return unavailable();
    // Never race this original with abort/seal or replace a pending close promise.
    await original;
    live(value);
    if(performance.now()>=deadline)throw Error('PROCESSING_TIMEOUT');
    value.verified=true;return "VERIFIED_NOW";
  }catch(error){value.sealed=true;throw error;}
  finally{if(started)value.verifying=false;}
}
/** Invalidation only; this is deliberately not a resource-closure certificate. */
export function sealJobArchivalScope(scope:JobArchivalScope,owner:object):void {facts(scope,owner).sealed=true;}
