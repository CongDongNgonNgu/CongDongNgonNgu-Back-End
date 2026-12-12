import { createPinnedPlanFixture, createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { ControlledAttachmentReads } from "./controlled-attachment-reads";
function fixture(withOwner=true,unbound=true) {
 const now=Date.now(),raw=JSON.parse(createPinnedPlanFixture(now).options.manifest!.toString());
 if(unbound)raw.inventory.attachments[0].parent=null;
 if(withOwner){raw.allocationSlots.push({key:"delete-upload-owner",operationKey:"upload",role:"UPLOAD_OWNER",id:"11111111-2222-4333-8444-555555555555",attachmentId:raw.inventory.attachments[0].id});raw.operations.find((o:any)=>o.key==="upload").slotKeys.push("delete-upload-owner");}
 raw.operations.push({kind:"DELETE",key:"remove",attachmentId:raw.inventory.attachments[0].id,principal:{kind:"ACTOR",actorId:raw.inventory.actors[0].id,sessionId:raw.inventory.actors[0].sessionIds[0]},assertion:"NORMAL_AUTHORIZATION",attemptKeys:["remove-attempt"],charges:{authenticatedRequests:1,anonymousRequests:0,ingressBytes:0,authenticatedEgressBytes:0,anonymousEgressBytes:0,processingAttempts:0},slotKeys:[]});
 const options=createPinnedPlanOptions(raw);options.nowMs=now;options.receipt.observedAt=new Date(now).toISOString();
 const d=validatePinnedDeclarations(options)!,p=lowerPinnedRequestPlan(d),policy=p.policies.find(v=>v.policyKey==="remove")!,candidate=p.prepared.requests!.candidates.find(v=>v.key===policy.candidateKey)!;
 const h:any={runId:d.envelope.runId,attemptKey:"request",operationKey:policy.instances[0].instanceKey,attachmentId:raw.inventory.attachments[0].id,slots:[],policyKey:policy.policyKey,policyAttemptKey:policy.instances[0].policyAttemptKey,candidateKey:candidate.key,candidate};
 const active:any={...d.envelope,sourceSha:d.sourceSha,manifestSha256:d.manifestSha256,service:"srv-dahnerh594qs73fp3420",branch:"dev",deploymentId:d.deploymentId,bootId:"11111111-1111-4111-8111-111111111111",mode:"CONTROLLED"};
 let denied=false;const query=jest.fn(async(text:string)=>({rows:text.includes("SELECT r.expires_at")?(denied?[]:[{expires_at:new Date(active.expiresAt)}]):text.includes("clock_timestamp()")?[{observed_at:new Date(now)}]:[]}));
 const release=jest.fn(),pool={connect:jest.fn(async()=>({query,release}))};
 const manager:any=new ControlledAttachmentReads(pool as any,d,p,input=>{if(input!==h)throw Error("FOREIGN");return {handle:h,active};});
 const principal={actorId:raw.inventory.actors[0].id,sessionId:raw.inventory.actors[0].sessionIds[0]};
 return {manager,h,principal,query,release,pool,deny:()=>denied=true};
}
it("admits one original DELETE context and runs only fresh authorized bounded removal",async()=>{
 const f=fixture(),context=f.manager.issueDelete(f.h,f.principal,new AbortController().signal),remove=jest.fn(async()=>({state:"DELETED"}));
 expect(f.manager.ownsDelete(context)).toBe(true);expect(f.manager.ownsDelete({...context})).toBe(false);
 await expect(f.manager.runDelete(context,f.h.attachmentId,{refresh:async()=>f.principal.actorId,remove})).resolves.toEqual({state:"DELETED"});
 expect(remove).toHaveBeenCalledTimes(1);expect(f.release).toHaveBeenCalledTimes(1);expect(f.manager.pendingTransfers).toBe(0);
 await expect(f.manager.runDelete(context,f.h.attachmentId,{refresh:async()=>f.principal.actorId,remove})).rejects.toThrow();
 expect(()=>f.manager.issueDelete(f.h,f.principal,new AbortController().signal)).toThrow();
});
it.each(["principal","copied","aborted","expired"])("rejects %s DELETE before domain mutation",async mode=>{
 const f=fixture(),controller=new AbortController(),remove=jest.fn();
 if(mode==="principal")expect(()=>f.manager.issueDelete(f.h,{...f.principal,sessionId:"foreign"},controller.signal)).toThrow();
 else if(mode==="copied")expect(()=>f.manager.issueDelete({...f.h},f.principal,controller.signal)).toThrow();
 else if(mode==="aborted"){controller.abort();expect(()=>f.manager.issueDelete(f.h,f.principal,controller.signal)).toThrow();}
 else {const context=f.manager.issueDelete(f.h,f.principal,controller.signal);f.deny();await expect(f.manager.runDelete(context,f.h.attachmentId,{refresh:async()=>f.principal.actorId,remove})).rejects.toThrow();}
 expect(remove).not.toHaveBeenCalled();
});
it("refresh rejection and wrong attachment cannot execute removal",async()=>{
 for(const changed of ["attachment","session"]){const f=fixture(),context=f.manager.issueDelete(f.h,f.principal,new AbortController().signal),remove=jest.fn();await expect(f.manager.runDelete(context,changed==="attachment"?"foreign":f.h.attachmentId,{refresh:async()=>{throw Error("REVOKED");},remove})).rejects.toThrow();expect(remove).not.toHaveBeenCalled();}
});

it("missing declared source upload owner fails with fixed unavailable before issuing a DELETE recipe",()=>{expect(()=>fixture(false)).toThrow("Attachments unavailable");});

it("rolls back DELETE if identity changes while the domain mutation awaits locks",async()=>{
 const f=fixture(),context=f.manager.issueDelete(f.h,f.principal,new AbortController().signal);let current=true;
 const remove=jest.fn(async()=>{current=false;return {state:"DELETED"};});
 await expect(f.manager.runDelete(context,f.h.attachmentId,{refresh:async()=>current?f.principal.actorId:null,remove})).rejects.toThrow();
 expect(remove).toHaveBeenCalledTimes(1);
 expect(f.query.mock.calls.some(([sql])=>sql==="ROLLBACK")).toBe(true);
 expect(f.query.mock.calls.some(([sql])=>sql==="COMMIT")).toBe(false);
 expect(f.release).toHaveBeenCalledTimes(1);expect(f.manager.pendingTransfers).toBe(0);
});

it("rejects a DELETE declaration with a parent before issuing a context",()=>{expect(()=>fixture(true,false)).toThrow("Attachments unavailable");});
