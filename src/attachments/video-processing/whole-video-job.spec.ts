import { createHash } from "node:crypto";
import { createWholeVideoJob, type WholeVideoJobPreparation } from "./whole-video-job";
import * as workers from "./controlled-video-worker-custody";
import * as natives from "./time-version-admission";
jest.mock("./controlled-video-worker-custody", () => ({ createWholeVideoWorkerCustody: jest.fn() }));
jest.mock("./time-version-admission", () => ({ createVideoNativeChecksAdmission: jest.fn() }));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise, resolve, reject }; }
function fixture(heldCommand = false) {
  // Synthetic original ports prove coordinator composition; Linux harness proves actual processes.
  const log: string[] = [], source = Buffer.from("source"), normalized = Buffer.from("normalized"), thumbnail = Buffer.from("thumbnail");
  const structure = { width: 128, height: 72, frameRate: 4, durationSeconds: 1 };
  const workerResult = deferred<any>(), workerOriginal = deferred<any>(), commandOriginal = deferred<any>();
  let command = 0, nativeOptions: any;
  const worker = { prepare: jest.fn(() => ({})), run: jest.fn(() => workerResult.promise),
    sourceValidated: jest.fn(async () => { log.push("SOURCE"); return { sha256: hash(source), bytes: source.length, metadata: structure }; }),
    validateNormalized: jest.fn(async (_h, bytes: Buffer) => { log.push("NORMALIZED"); return { sha256: hash(bytes), metadata: structure }; }),
    validateThumbnail: jest.fn(async (_h, bytes: Buffer) => { log.push("THUMBNAIL"); return { record: { sha256: hash(bytes), metadata: { width: 128, height: 72 } }, thumbnail: Buffer.from(bytes) }; }),
    finish: jest.fn(async () => { log.push("FINISH"); workerResult.resolve({}); workerOriginal.resolve({}); }),
    releaseCleanup: jest.fn(),
    resourceSnapshot: jest.fn(() => ({ selfPeakBytes: 1048576, rootPeakBytes: 32 * 1048576 })),
    resourceObservation: jest.fn(() => ({ selfPeakBytes: 1048576, rootPeakBytes: 32 * 1048576 })),
    scratchSnapshot: jest.fn(() => ({ sourceBytes: source.length, uniqueFiles: 1 })),
    retire: jest.fn(() => { workerResult.reject(Error("CANCELLED")); workerOriginal.resolve({}); }),
    observeOriginal: jest.fn(() => workerOriginal.promise), inspectClosure: jest.fn(() => "OWNED_WORKER_REAPED"), hasUnsettled: jest.fn(() => false) };
  const results = Array.from({ length: 10 }, (_, sequence) => sequence < 3 ? { version: "pinned" } : sequence === 5 ?
    { normalized, normalizedBytes: normalized.length, normalizedSha256: hash(normalized), structure } : sequence === 8 ?
    { thumbnail, thumbnailBytes: thumbnail.length, thumbnailSha256: hash(thumbnail), width: 128, height: 72 } :
    { sourceSha256: sequence === 9 ? hash(thumbnail) : hash(source), probe: sequence === 3 ? structure : null });
  const native = { offerNextCommand: jest.fn(() => { const sequence = command++; log.push("NATIVE" + sequence); return { ticket: { sequence }, request: { sequence } }; }),
    request: jest.fn(async () => {}), result: jest.fn(async (ticket: any) => results[ticket.sequence]),
    observeOriginal: jest.fn((ticket: any) => heldCommand && ticket.sequence === 0 ? commandOriginal.promise : Promise.resolve({})),
    inspectClosure: jest.fn(() => "COMMAND_CLOSED"), hasUnsettled: jest.fn(() => false), seal: jest.fn(), get nativeChecksComplete() { return command === 10; }, resourceSnapshot: jest.fn(() => ({ closedCommands: command, maximumCommandBytes: command ? 16 * 1048576 : 0, maximumScratchReservationBytes: command ? 16 * 1048576 : 0 })) };
  jest.mocked(workers.createWholeVideoWorkerCustody).mockReturnValue(worker as any);
  jest.mocked(natives.createVideoNativeChecksAdmission).mockImplementation((options: any) => { nativeOptions = options; return native as any; });
  const pins = Object.fromEntries(["processorsDirectory", "brokerDirectory", "timeBrokerSha256", "ffmpegVersionBrokerSha256", "ffprobeVersionBrokerSha256", "sourceProbeBrokerSha256", "sourceDecodeBrokerSha256", "normalizeBrokerSha256", "normalizeAudioBrokerSha256", "outputProbeBrokerSha256", "outputDecodeBrokerSha256", "thumbnailBrokerSha256", "thumbnailDecodeBrokerSha256"].map(key => [key, "a".repeat(64)]));
  const manager = createWholeVideoJob({ worker: {} as any, native: pins as any }), controller = new AbortController();
  const deadline = performance.now() + 5000;
  const options: WholeVideoJobPreparation = { owner: {}, signal: controller.signal, deadline, admitWorkerBroker: async () => deadline, admitWorker: async () => deadline,
    admitNativeBroker: async () => deadline, admitNativeCommand: async () => deadline };
  return { manager, options, source, controller, log, worker, native, commandOriginal, nativeOptions: () => nativeOptions };
}
afterEach(() => jest.clearAllMocks());
it("connects one original worker to all ten ordered commands and exact poststrip thumbnail", async () => {
  const f = fixture(), h = f.manager.prepare(f.source, f.options);
  const result = await f.manager.run(h), receipt = await f.manager.observeOriginal(h);
  expect(f.log).toEqual(["SOURCE", "NATIVE0", "NATIVE1", "NATIVE2", "NATIVE3", "NATIVE4", "NATIVE5", "NORMALIZED", "NATIVE6", "NATIVE7", "NATIVE8", "THUMBNAIL", "NATIVE9", "FINISH"]);
  expect(result.thumbnailSha256).toBe(hash(result.thumbnail)); expect(result.resourceAcceptance).toBe("OBSERVED_LIMITS_VERIFIED");
  expect(result.observedPeakRssBytes).toBe(49 * 1048576);
  expect(f.manager.inspectClosure(h, receipt)).toBe("OWNED_JOB_CLOSED"); expect(f.manager.hasUnsettled(h)).toBe(false);
  expect(f.manager.inspectResult(h, receipt, result).scratchReservationBytes).toBeGreaterThan(0);
  expect(() => f.manager.inspectResult(h, receipt, { ...result })).toThrow();
  result.thumbnail.fill(0); expect(() => f.manager.inspectResult(h, receipt, result)).toThrow();
  expect(f.worker.prepare).toHaveBeenCalledTimes(1); expect(f.worker.run).toHaveBeenCalledTimes(1);
  expect(f.nativeOptions().configuration.source).not.toBe(f.source);
});
it("rejects promptly on cancellation but retains busy ownership until the original command receipt", async () => {
  const f = fixture(true), h = f.manager.prepare(f.source, f.options), outcome = f.manager.run(h);
  await new Promise<void>(resolve => setImmediate(resolve)); f.controller.abort();
  await expect(outcome).rejects.toThrow("CONTROLLED_VIDEO_JOB_UNAVAILABLE");
  expect(f.manager.hasUnsettled(h)).toBe(true); expect(f.native.seal).toHaveBeenCalled(); expect(f.worker.retire).toHaveBeenCalled();
  expect(f.worker.releaseCleanup).not.toHaveBeenCalled();
  expect(() => f.manager.prepare(f.source, { ...f.options, signal: new AbortController().signal })).toThrow();
  f.commandOriginal.resolve({}); await f.manager.observeOriginal(h);
  expect(f.manager.hasUnsettled(h)).toBe(false); expect(f.native.offerNextCommand).toHaveBeenCalledTimes(1);
  expect(f.worker.releaseCleanup).toHaveBeenCalledTimes(1);
});
it("retires an unrun job without invoking either original process port", async () => {
  const f = fixture(), h = f.manager.prepare(f.source, f.options); f.manager.retire(h);
  await f.manager.observeOriginal(h); await expect(f.manager.run(h)).rejects.toThrow();
  expect(f.worker.prepare).not.toHaveBeenCalled(); expect(f.native.offerNextCommand).not.toHaveBeenCalled();
});
it("rejects the combined observed worker plus serialized native peak and stops the next command", async () => {
  const f = fixture();
  Object.assign(f.worker, { resourceSnapshot: () => ({ selfPeakBytes: 8 * 1048576, rootPeakBytes: 96 * 1048576 }), resourceObservation: () => ({ selfPeakBytes: 8 * 1048576, rootPeakBytes: 96 * 1048576 }) });
  Object.assign(f.native, { resourceSnapshot: () => ({ closedCommands: f.native.offerNextCommand.mock.calls.length, maximumCommandBytes: f.native.offerNextCommand.mock.calls.length ? 96 * 1048576 : 0 }) });
  const h = f.manager.prepare(f.source, f.options);
  await expect(f.manager.run(h)).rejects.toThrow("PROCESSING_MEMORY_LIMIT");
  await f.manager.observeOriginal(h);
  expect(f.native.offerNextCommand).toHaveBeenCalledTimes(1);
  expect(f.native.seal).toHaveBeenCalled(); expect(f.worker.retire).toHaveBeenCalled();
  expect(f.manager.hasUnsettled(h)).toBe(false);
});
it("rejects an excessive final original worker peak even when live samples and ten native stages passed", async () => {
  const f = fixture();
  f.worker.resourceObservation.mockReturnValue({ selfPeakBytes: 8 * 1048576, rootPeakBytes: 176 * 1048576 });
  const h = f.manager.prepare(f.source, f.options);
  await expect(f.manager.run(h)).rejects.toThrow("PROCESSING_MEMORY_LIMIT");
  await f.manager.observeOriginal(h);
  expect(f.native.offerNextCommand).toHaveBeenCalledTimes(10); expect(f.manager.hasUnsettled(h)).toBe(false);
});
it("rejects original source plus native scratch reservation above64MiB before dispatching a successor", async () => {
  const f = fixture();
  f.native.resourceSnapshot.mockImplementation(() => ({ closedCommands: f.native.offerNextCommand.mock.calls.length, maximumCommandBytes: 1,
    maximumScratchReservationBytes: f.native.offerNextCommand.mock.calls.length ? 64 * 1048576 : 0 }));
  const h = f.manager.prepare(f.source, f.options);
  await expect(f.manager.run(h)).rejects.toThrow("PROCESSING_DISK_LIMIT"); await f.manager.observeOriginal(h);
  expect(f.native.offerNextCommand).toHaveBeenCalledTimes(1); expect(f.native.seal).toHaveBeenCalled(); expect(f.worker.retire).toHaveBeenCalled();
});

it.each([true,false])('reports bounded TEST-only failure stage without serializing errors (enabled=%s)',async enabled=>{
 const previous={NODE_ENV:process.env.NODE_ENV,RENDER_SERVICE_ID:process.env.RENDER_SERVICE_ID,RENDER_GIT_BRANCH:process.env.RENDER_GIT_BRANCH};
 const output=jest.spyOn(console,'info').mockImplementation(()=>{});
 try{
  process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID=enabled?'srv-dahnerh594qs73fp3420':'other';process.env.RENDER_GIT_BRANCH='dev';
  const f=fixture();f.worker.sourceValidated.mockRejectedValueOnce(Error('credential-secret-and-private-file-content'));
  const h=f.manager.prepare(f.source,f.options);await expect(f.manager.run(h)).rejects.toThrow('CONTROLLED_VIDEO_JOB_UNAVAILABLE');await f.manager.observeOriginal(h);
  if(enabled){expect(output).toHaveBeenCalledTimes(3);const records=output.mock.calls.map(call=>JSON.parse(call[0]));expect(records[0].kind).toBe('DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT');const record=records.find(r=>r.kind==='DIAGNOSTIC_VIDEO_JOB_FAILURE');expect(record).toEqual({kind:'DIAGNOSTIC_VIDEO_JOB_FAILURE',stage:'SOURCE_VALIDATION',sequence:null,elapsedMs:expect.any(Number),remainingOriginalBudgetMs:expect.any(Number)});expect(JSON.stringify(record)).not.toContain('credential');}else expect(output).not.toHaveBeenCalled();
  expect(f.manager.hasUnsettled(h)).toBe(false);expect(f.native.offerNextCommand).not.toHaveBeenCalled();
 }finally{for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;output.mockRestore();}
});

it.each(['enabled','disabled','logger-throws'])('reports at most ten verified original command closures (%s)',async mode=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const output=jest.spyOn(console,'info').mockImplementation(()=>{if(mode==='logger-throws')throw Error('private logger detail');});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID=mode==='disabled'?'other':'srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';const f=fixture(),h=f.manager.prepare(f.source,f.options);await f.manager.run(h);await f.manager.observeOriginal(h);
  const all=output.mock.calls.map(call=>JSON.parse(call[0]));expect(all).toHaveLength(mode==='disabled'?0:12);if(mode!=='disabled')expect(all[0].kind).toBe('DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT');const records=all.filter(record=>record.kind==='DIAGNOSTIC_VIDEO_COMMAND_CLOSED');expect(records).toHaveLength(mode==='disabled'?0:10);
  records.forEach((record,sequence)=>{expect(record).toEqual({apiCurrentRssBytes:expect.any(Number),apiProcessLifetimeMaxRssBytes:process.platform==='linux'?expect.any(Number):null,apiResourceScope:'API_PARENT_SAMPLES_LIFETIME_MAX_NOT_PER_JOB_PEAK_OR_CONTAINER_USAGE',remainingOriginalBudgetMs:expect.any(Number),kind:'DIAGNOSTIC_VIDEO_COMMAND_CLOSED',sequence,elapsedMs:expect.any(Number),commandElapsedMs:expect.any(Number),combinedObservedJobPeakBytes:49*1048576,scratchReservationBytes:expect.any(Number),resourceScope:'WORKER_AND_SERIAL_NATIVE_NOT_API'});expect(record.scratchReservationBytes).toBeGreaterThan(0);expect(record.scratchReservationBytes).toBeLessThanOrEqual(67108864);});
 }finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();}
});
it('does not report command closure while its original receipt is pending or after cancellation',async()=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]])),output=jest.spyOn(console,'info').mockImplementation(()=>{});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';const f=fixture(true),h=f.manager.prepare(f.source,f.options),outcome=f.manager.run(h);await new Promise<void>(resolve=>setImmediate(resolve));expect(output.mock.calls.map(call=>JSON.parse(call[0]).kind)).toEqual(['DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT','DIAGNOSTIC_PARENT_OBSERVED_PREFLIGHT']);f.controller.abort();await expect(outcome).rejects.toThrow();f.commandOriginal.resolve({});await f.manager.observeOriginal(h);expect(output.mock.calls.map(call=>JSON.parse(call[0])).filter(record=>record.kind==='DIAGNOSTIC_VIDEO_COMMAND_CLOSED')).toHaveLength(0);
 }finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();}
});

it('records API parent baseline and closed-step RSS separately from worker/native memory',async()=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]])),output=jest.spyOn(console,'info').mockImplementation(()=>{});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';const f=fixture(),h=f.manager.prepare(f.source,f.options);await f.manager.run(h);await f.manager.observeOriginal(h);
  const records=output.mock.calls.map(call=>JSON.parse(call[0])),baseline=records.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT');expect(baseline).toHaveLength(1);expect(baseline[0].stage).toBe('BEFORE_WORKER');
  for(const r of [...baseline,...records.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_COMMAND_CLOSED')]){expect(Number.isSafeInteger(r.apiCurrentRssBytes)).toBe(true);expect(r.apiCurrentRssBytes).toBeGreaterThan(0);expect(r.apiResourceScope).toBe('API_PARENT_SAMPLES_LIFETIME_MAX_NOT_PER_JOB_PEAK_OR_CONTAINER_USAGE');if(process.platform==='linux')expect(r.apiProcessLifetimeMaxRssBytes).toBeGreaterThan(0);else expect(r.apiProcessLifetimeMaxRssBytes).toBeNull();}
 }finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();}
});

it('observes the remaining original budget after preparation without resetting it to15seconds',async()=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]])),output=jest.spyOn(console,'info').mockImplementation(()=>{});
 jest.useFakeTimers();try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';const f=fixture(),h=f.manager.prepare(f.source,f.options);jest.advanceTimersByTime(750);await f.manager.run(h);await f.manager.observeOriginal(h);const record=output.mock.calls.map(c=>JSON.parse(c[0])).find(r=>r.kind==='DIAGNOSTIC_VIDEO_API_RESOURCE_SNAPSHOT');expect(record.remainingOriginalBudgetMs).toBe(4250);expect(f.options.deadline).toBe(5000);
 }finally{jest.useRealTimers();for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();}
});

it.each(['success', 'prepare', 'run', 'await-source', 'constructor'] as const)('profiles bounded startup through %s without changing original custody', async failure => {
  const keys = ['NODE_ENV', 'RENDER_SERVICE_ID', 'RENDER_GIT_BRANCH'] as const, prior = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const output = jest.spyOn(console, 'info').mockImplementation(() => {});
  try {
    process.env.NODE_ENV = 'test'; process.env.RENDER_SERVICE_ID = 'srv-dahnerh594qs73fp3420'; process.env.RENDER_GIT_BRANCH = 'dev';
    const f = fixture(), secret = Error('private source-and-credential');
    if (failure === 'prepare') f.worker.prepare.mockImplementationOnce(() => { throw secret; });
    if (failure === 'run') f.worker.run.mockImplementationOnce(() => { throw secret; });
    if (failure === 'await-source') f.worker.sourceValidated.mockRejectedValueOnce(secret);
    if (failure === 'constructor') jest.mocked(natives.createVideoNativeChecksAdmission).mockImplementationOnce(() => { throw secret; });
    const h = f.manager.prepare(f.source, f.options), outcome = f.manager.run(h);
    if (failure === 'success') await outcome; else await expect(outcome).rejects.toThrow('CONTROLLED_VIDEO_JOB_UNAVAILABLE');
    await f.manager.observeOriginal(h);
    const records = output.mock.calls.map(call => JSON.parse(call[0])), startup = records.filter(r => r.role === 'VIDEO_JOB_STARTUP');
    expect(startup).toHaveLength(1);
    const r = startup[0], phases = ['WORKER_PREPARE', 'WAIT_SOURCE_VALIDATED', 'SOURCE_RESOURCE_CHECKS', 'SOURCE_HASH', 'NATIVE_ADMISSION_CONSTRUCTION'];
    const active = failure === 'prepare' || failure === 'run' ? 0 : failure === 'await-source' ? 1 : 4;
    expect(r.phases.map((p: any) => p.phase)).toEqual(phases.slice(0, failure === 'success' ? 5 : active + 1));
    expect(r).toMatchObject({ outcome: failure === 'success' ? 'OBSERVATION_COMPLETE' : 'FOREGROUND_FAILURE', originalClosureObserved: false, archiveObservation: 'NOT_APPLICABLE', phasesTruncated: false });
    expect(r.phases.at(-1).completed).toBe(failure === 'success'); expect(JSON.stringify(r)).not.toMatch(/private|credential|sourceSha256|deadline/);
    expect(f.manager.hasUnsettled(h)).toBe(false);
    if (failure === 'success') {
      expect(records.indexOf(r)).toBeLessThan(records.findIndex(r => r.kind === 'DIAGNOSTIC_VIDEO_COMMAND_CLOSED'));
      expect(f.worker.prepare).toHaveBeenCalledWith(expect.any(Buffer), expect.objectContaining({ deadline: f.options.deadline }));
      expect(f.nativeOptions().deadline).toBe(f.options.deadline);
      expect(f.nativeOptions().admitBroker).toBe(f.options.admitNativeBroker); expect(f.nativeOptions().admitCommand).toBe(f.options.admitNativeCommand);
      expect(f.native.offerNextCommand).toHaveBeenCalledTimes(10);
    } else expect(f.native.offerNextCommand).not.toHaveBeenCalled();
  } finally { for (const k of keys) if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; output.mockRestore(); }
});

it.each(['disabled', 'clock', 'cpu', 'logger-expiry'] as const)('startup observer remains inert and uses the original budget: %s', mode => {
  // Return the async body so the original joins always complete before environment restoration.
  return (async () => {
    const keys = ['NODE_ENV', 'RENDER_SERVICE_ID', 'RENDER_GIT_BRANCH'] as const, prior = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    const output = jest.spyOn(console, 'info').mockImplementation(() => {}), cpu = jest.spyOn(process, 'cpuUsage');
    try {
      process.env.NODE_ENV = 'test'; process.env.RENDER_SERVICE_ID = mode === 'disabled' ? 'other' : 'srv-dahnerh594qs73fp3420'; process.env.RENDER_GIT_BRANCH = 'dev';
      const f = fixture(), h = f.manager.prepare(f.source, f.options);
      if (mode === 'cpu') cpu.mockImplementation(() => { throw Error('private CPU detail'); });
      if (mode === 'clock') { const now = performance.now.bind(performance); let calls = 0; jest.spyOn(performance, 'now').mockImplementation(() => ++calls === 2 ? NaN : now()); }
      if (mode === 'logger-expiry') output.mockImplementation(raw => { if (JSON.parse(raw).role === 'VIDEO_JOB_STARTUP') jest.spyOn(performance, 'now').mockReturnValue(f.options.deadline + 1); });
      if (mode === 'logger-expiry') await expect(f.manager.run(h)).rejects.toThrow('CONTROLLED_VIDEO_JOB_UNAVAILABLE'); else await f.manager.run(h);
      await f.manager.observeOriginal(h);
      const startup = output.mock.calls.map(c => JSON.parse(c[0])).filter(r => r.role === 'VIDEO_JOB_STARTUP');
      expect(startup).toHaveLength(mode === 'disabled' || mode === 'clock' ? 0 : 1);
      if (mode === 'disabled') { expect(output).not.toHaveBeenCalled(); expect(cpu).not.toHaveBeenCalled(); }
      if (mode === 'cpu') expect(startup[0].phases.every((p: any) => p.cpuUsageMicros === null)).toBe(true);
      if (mode === 'logger-expiry') expect(f.native.offerNextCommand).not.toHaveBeenCalled();
      expect(f.nativeOptions().deadline).toBe(f.options.deadline); expect(f.manager.hasUnsettled(h)).toBe(false);
    } finally { jest.restoreAllMocks(); for (const k of keys) if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; }
  })();
});
