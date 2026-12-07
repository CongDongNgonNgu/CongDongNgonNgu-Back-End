import { createFreshnessCostObserver, beginFreshnessJobObservation } from './freshness-cost-observer';
afterEach(()=>jest.restoreAllMocks());
it('counts repeated synchronous calls and original failures with fixed bounded samples',()=>{
 const cpu=jest.spyOn(process,'cpuUsage'); cpu.mockReturnValueOnce({user:100,system:20}).mockReturnValueOnce({user:130,system:25}).mockReturnValueOnce({user:140,system:30}).mockReturnValueOnce({user:180,system:40});
 const o=createFreshnessCostObserver();const a=o.begin();a(false);const b=o.begin();b(true);
 expect(o.snapshot()).toMatchObject({calls:2,failures:1,userCpuMicros:70,systemCpuMicros:15,observationFailures:0,overflow:false});
});
it('isolates failed observation clocks and still counts original failures',()=>{
 jest.spyOn(process,'cpuUsage').mockImplementation(()=>{throw Error('private');});
 const o=createFreshnessCostObserver();o.begin()(true);expect(o.snapshot()).toMatchObject({calls:1,failures:1,observationFailures:2});
});
it('saturates counters safely and marks overflow',()=>{
 jest.spyOn(process,'cpuUsage').mockReturnValueOnce({user:0,system:0}).mockReturnValueOnce({user:Number.MAX_SAFE_INTEGER,system:0}).mockReturnValueOnce({user:0,system:0}).mockReturnValueOnce({user:1,system:0});
 const o=createFreshnessCostObserver();o.begin()(false);o.begin()(false);expect(o.snapshot()).toMatchObject({userCpuMicros:Number.MAX_SAFE_INTEGER,overflow:true});
});
it('emits one bounded delta and tolerates snapshot or logging failures',()=>{
 const o=createFreshnessCostObserver(),log=jest.spyOn(console,'info').mockImplementation(()=>{}),finish=beginFreshnessJobObservation(()=>o.snapshot());o.begin()(false);finish();finish();expect(log).toHaveBeenCalledTimes(1);expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({kind:'DIAGNOSTIC_VIDEO_FRESHNESS_COST',calls:1});expect(()=>beginFreshnessJobObservation(()=>{throw Error('secret');})()).not.toThrow();
});
it('wall-clock exceptions independently leave CPU and original failure counters usable',()=>{
 const old=Object.getOwnPropertyDescriptor(globalThis,'performance');Object.defineProperty(globalThis,'performance',{configurable:true,value:{now(){throw Error('clock');}}});
 try{const o=createFreshnessCostObserver();o.begin()(true);expect(o.snapshot()).toMatchObject({calls:1,failures:1,observationFailures:2,wallMicros:0});}finally{Object.defineProperty(globalThis,'performance',old!);}
});
it('logger exceptions are inert after a real delta and never retried',()=>{
 const o=createFreshnessCostObserver(),log=jest.spyOn(console,'info').mockImplementation(()=>{throw Error('log');}),finish=beginFreshnessJobObservation(o.snapshot);o.begin()(false);expect(()=>finish()).not.toThrow();finish();expect(log).toHaveBeenCalledTimes(1);
});
it('unavailable CPU emits null cost totals and maxima while preserving valid call/failure counts',()=>{
 const o=createFreshnessCostObserver(),log=jest.spyOn(console,'info').mockImplementation(()=>{}),finish=beginFreshnessJobObservation(o.snapshot);jest.spyOn(process,'cpuUsage').mockImplementation(()=>{throw Error('cpu');});o.begin()(true);finish();expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({calls:1,failures:1,observationFailures:2,costComplete:false,wallMicros:null,userCpuMicros:null,systemCpuMicros:null,runtimeMaxWallMicros:null,runtimeMaxUserCpuMicros:null,runtimeMaxSystemCpuMicros:null});
});
