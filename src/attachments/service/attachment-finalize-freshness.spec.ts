const fixture={managers:{} as any,error:undefined as unknown,result:{state:'READY'}};
jest.mock('../test-admission/diagnostic-process-boot',()=>({diagnosticServiceManagers:()=>fixture.managers,beginDiagnosticFinalization:()=>({}),diagnosticInvocationSignal:()=>new AbortController().signal,closeDiagnosticInvocation:jest.fn()}));
jest.mock('../test-admission/controlled-text-finalize',()=>{class Manager{owns(){return true;}run(){return fixture.error?Promise.reject(fixture.error):Promise.resolve(fixture.result);}}return {ControlledTextFinalizations:Manager,ControlledImageFinalizations:Manager,ControlledVideoFinalizations:Manager};});
import { AttachmentFinalizeService } from './attachment-finalize-service';
import { ControlledVideoFinalizations } from '../test-admission/controlled-text-finalize';
import {createFreshnessCostObserver} from '../test-admission/freshness-cost-observer';
const saved={...process.env};
beforeEach(()=>{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';fixture.error=undefined;fixture.managers={video:new (ControlledVideoFinalizations as any)()};});
afterEach(()=>{process.env=saved;jest.restoreAllMocks();});
it.each([false,true])('actual diagnostic VIDEO consumer preserves original settlement (failure=%s) and emits once',async(fails)=>{
 const o=createFreshnessCostObserver(),snapshot=jest.fn(()=>{o.begin()(false);return o.snapshot();}),log=jest.spyOn(console,'info').mockImplementation(()=>{});
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticFreshnessCost:snapshot});
 const error=Error('original-private');if(fails)fixture.error=error;
 const result=service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any);
 if(fails)await expect(result).rejects.toBe(error);else await expect(result).resolves.toBe(fixture.result);
 expect(snapshot).toHaveBeenCalledTimes(2);expect(log).toHaveBeenCalledTimes(1);expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({kind:'DIAGNOSTIC_VIDEO_FRESHNESS_COST',calls:1});
});
it('snapshot/logging errors never replace original VIDEO error',async()=>{
 fixture.error=Error('original');const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticFreshnessCost:()=>{throw Error('observer');}});await expect(service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any)).rejects.toBe(fixture.error);
});
it('ordinary VIDEO uses no observation hook',async()=>{
 const snapshot=jest.fn();const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{controlledVideos:fixture.managers.video,diagnosticFreshnessCost:snapshot});await service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any);expect(snapshot).not.toHaveBeenCalled();
});
it('snapshot getter failure preserves successful diagnostic VIDEO result',async()=>{
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticFreshnessCost:()=>{throw Error('observer');}});await expect(service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any)).resolves.toBe(fixture.result);
});
