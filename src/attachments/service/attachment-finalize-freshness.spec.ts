const fixture={managers:{} as any,error:undefined as unknown,result:{state:'READY'},runs:0,events:[] as string[]};
jest.mock('../test-admission/diagnostic-process-boot',()=>({diagnosticServiceManagers:()=>fixture.managers,beginDiagnosticFinalization:()=>({}),beginDiagnosticStatus:()=>({}),diagnosticInvocationSignal:()=>new AbortController().signal,closeDiagnosticInvocation:jest.fn()}));
jest.mock('../test-admission/controlled-finalize-status',()=>({ControlledFinalizeStatuses:class {owns(){return true;}run(){return Promise.resolve(fixture.result);}}}));
jest.mock('../test-admission/controlled-text-finalize',()=>{class Manager{owns(){return true;}run(){fixture.runs++;fixture.events.push('manager');return fixture.error?Promise.reject(fixture.error):Promise.resolve(fixture.result);}}return {ControlledTextFinalizations:Manager,ControlledImageFinalizations:Manager,ControlledVideoFinalizations:Manager};});
import { AttachmentFinalizeService } from './attachment-finalize-service';
import { ControlledVideoFinalizations } from '../test-admission/controlled-text-finalize';
import {createFreshnessCostObserver} from '../test-admission/freshness-cost-observer';
const saved={...process.env};
beforeEach(()=>{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';fixture.error=undefined;fixture.runs=0;fixture.events=[];fixture.managers={video:new (ControlledVideoFinalizations as any)()};});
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
it.each([false,true])('CPU setup then direct manager exactly once then tail preserve settlement (failure=%s)',async(fails)=>{
 const original=Error('private-manager');if(fails)fixture.error=original;
 const begin=jest.fn(async()=>{fixture.events.push('setup');return async()=>{fixture.events.push('tail');};});
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticBeginCpuCapture:begin});
 const operation=service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any);
 if(fails)await expect(operation).rejects.toBe(original);else await expect(operation).resolves.toBe(fixture.result);
 expect(fixture.runs).toBe(1);expect(fixture.events).toEqual(['setup','manager','tail']);expect(begin).toHaveBeenCalledWith();
});
it.each(['setup','tail'])('CPU %s failure preserves original rejection and direct manager exactly once',async(stage)=>{
 fixture.error=Error('original');const begin=async()=>{if(stage==='setup')throw Error('observer');return async()=>{throw Error('observer');};};
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticBeginCpuCapture:begin});
 await expect(service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any)).rejects.toBe(fixture.error);expect(fixture.runs).toBe(1);
});
it('ordinary VIDEO never invokes CPU setup',async()=>{
 const begin=jest.fn();const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{controlledVideos:fixture.managers.video,diagnosticBeginCpuCapture:begin});await service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any);expect(begin).not.toHaveBeenCalled();
});
it.each(['image','text','status'])('diagnostic %s never invokes CPU capture',async(format)=>{
 const begin=jest.fn();let options:any;
 if(format==='status'){
  const {ControlledFinalizeStatuses}=require('../test-admission/controlled-finalize-status');
  fixture.managers.statuses=new ControlledFinalizeStatuses();options={controlledVideos:fixture.managers.video,controlledStatuses:fixture.managers.statuses};
 }else{
  const manager=fixture.managers.video;fixture.managers={[format]:manager};options={[format==='image'?'controlledImages':'controlled']:manager};
 }
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{...options,diagnosticAuthority:{} as any,diagnosticBeginCpuCapture:begin});
 await expect(service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any)).resolves.toBe(fixture.result);expect(begin).not.toHaveBeenCalled();
});
it('non-exact diagnostic environment leaves CPU capture inert',async()=>{
 process.env.RENDER_GIT_BRANCH='main';const begin=jest.fn();
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticBeginCpuCapture:begin});
 await service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any);expect(begin).not.toHaveBeenCalled();
});
it.each(['setup','tail'])('CPU %s failure also preserves original fulfillment',async(stage)=>{
 const begin=async()=>{if(stage==='setup')throw Error('observer');return async()=>{throw Error('observer');};};
 const service=new AttachmentFinalizeService({} as any,{} as any,{} as any,{diagnosticAuthority:{} as any,controlledVideos:fixture.managers.video,diagnosticBeginCpuCapture:begin});
 await expect(service.finalize({actorId:'a',attachmentId:'b',reauthorize:async()=>{}},{} as any)).resolves.toBe(fixture.result);expect(fixture.runs).toBe(1);
});
