import { resolve } from "node:path";
import { createTimeVersionAdmission } from "./time-version-admission";
const options = () => ({
  owner: {}, channel: {}, signal: new AbortController().signal,
  deadline: performance.now() + 500,
  configuration: { processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/broker"), brokerSha256: "a".repeat(64) },
  admitBroker: jest.fn(async () => performance.now() + 100),
  admitCommand: jest.fn(async () => performance.now() + 100),
});
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
it("binds an unused parent ticket to the real observer's no-dispatch receipt", async () => {
  const input = options(), manager = createTimeVersionAdmission(input), offer = manager.offerTime();
  expect(offer.request.kind).toBe("TIME_VERSION");
  expect(manager.hasUnsettled(offer.ticket)).toBe(true);
  manager.seal();
  const receipt = await manager.observeOriginal(offer.ticket);
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  await tick();
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(manager.hasUnsettled(offer.ticket)).toBe(false);
  expect(input.admitBroker).not.toHaveBeenCalled();
  expect(input.admitCommand).not.toHaveBeenCalled();
  expect(() => manager.offerTime()).toThrow();
});
it("keeps foreign tickets and copied receipts outside the original binding", async () => {
  const first = createTimeVersionAdmission(options()), second = createTimeVersionAdmission(options());
  const a = first.offerTime(), b = second.offerTime(); first.seal(); second.seal();
  const receipt = await first.observeOriginal(a.ticket);
  expect(() => second.inspectClosure(b.ticket, receipt)).toThrow();
  expect(() => first.inspectClosure(a.ticket, { ...receipt })).toThrow();
  expect(() => first.hasUnsettled({ ...a.ticket })).toThrow();
});
it("seals and retires the original unused invocation on a wrong request channel", async () => {
  const input = options(), manager = createTimeVersionAdmission(input), offer = manager.offerTime();
  await expect(manager.request({}, offer.request)).rejects.toThrow();
  const receipt = await manager.observeOriginal(offer.ticket); await tick();
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(input.admitBroker).not.toHaveBeenCalled();
});

it("closes a real pre-dispatch host/artifact failure without invoking either fresh gate", async () => {
  const input = options(), manager = createTimeVersionAdmission(input), offer = manager.offerTime();
  await manager.request(input.channel, offer.request);
  await expect(manager.result(offer.ticket)).rejects.toThrow("PROCESSING_UNAVAILABLE");
  const receipt = await manager.observeOriginal(offer.ticket); await tick();
  expect(manager.inspectClosure(offer.ticket, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(manager.state).toBe("SEALED_CLOSED");
  expect(input.admitBroker).not.toHaveBeenCalled();
  expect(input.admitCommand).not.toHaveBeenCalled();
});

it.each(['success', 'source-decode', 'options', 'disabled', 'logger', 'cpu', 'clock'] as const)('observes actual eager native construction without changing factories: %s', mode => {
  const keys = ['NODE_ENV', 'RENDER_SERVICE_ID', 'RENDER_GIT_BRANCH'] as const, prior = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const native: typeof import('./native-source-observer') = require('./native-source-observer'), versions: typeof import('./native-time-observer') = require('./native-time-observer');
  const crypto: typeof import('node:crypto') = require('node:crypto'), mp4: typeof import('../video/mp4') = require('../video/mp4');
  const admission: typeof import('./time-version-admission') = require('./time-version-admission');
  const source = Buffer.from(require('../video/synthetic-fixtures').syntheticMp4.videoOnly.base64, 'base64'), sourceSha256 = crypto.createHash('sha256').update(source).digest('hex');
  const input = { ...options(), deadline: performance.now() + 30000, configuration: { processorsDirectory: resolve('/owned/processors'), brokerDirectory: resolve('/owned/brokers'), source, sourceSha256,
    ...Object.fromEntries(['timeBrokerSha256', 'ffmpegVersionBrokerSha256', 'ffprobeVersionBrokerSha256', 'sourceProbeBrokerSha256', 'sourceDecodeBrokerSha256', 'normalizeBrokerSha256', 'normalizeAudioBrokerSha256', 'outputProbeBrokerSha256', 'outputDecodeBrokerSha256', 'thumbnailBrokerSha256', 'thumbnailDecodeBrokerSha256'].map(k => [k, 'a'.repeat(64)])) } } as any;
  const order: string[] = [], spies: jest.SpyInstance[] = [], secret = Error('private constructor detail');
  const intercept = (module: any, key: string) => { const original = module[key]; spies.push(jest.spyOn(module, key).mockImplementation((...args: any[]) => { order.push(key); if (key === 'createSourceDecodeObserver' && mode === 'source-decode') throw secret; return original(...args); })); };
  intercept(native, 'createNormalizeObserver'); for (const name of ['createNativeTimeObserver', 'createFfmpegVersionObserver', 'createFfprobeVersionObserver']) intercept(versions, name);
  intercept(native, 'createSourceProbeObserver'); intercept(native, 'createSourceDecodeObserver');
  const lazy = ['createOutputProbeObserver', 'createOutputDecodeObserver', 'createThumbnailObserver', 'createThumbnailDecodeObserver'].map(key => jest.spyOn(native as any, key));
  const copies = jest.spyOn(Buffer, 'from'), hashes = jest.spyOn(crypto, 'createHash'), parses = jest.spyOn(mp4, 'validateMp4Structure');
  const output = jest.spyOn(console, 'info').mockImplementation(() => { if (mode === 'logger') throw Error('private logger detail'); });
  const cpu = jest.spyOn(process, 'cpuUsage');
  try {
    process.env.NODE_ENV = 'test'; process.env.RENDER_SERVICE_ID = mode === 'disabled' ? 'other' : 'srv-dahnerh594qs73fp3420'; process.env.RENDER_GIT_BRANCH = 'dev';
    if (mode === 'cpu') cpu.mockImplementation(() => { throw Error('private CPU detail'); });
    if (mode === 'clock') jest.spyOn(performance, 'now').mockReturnValueOnce(performance.now()).mockReturnValueOnce(NaN);
    if (mode === 'options') input.configuration.extra = 'private configuration detail';
    let manager: ReturnType<typeof admission.createVideoNativeChecksAdmission> | undefined;
    if (mode === 'source-decode') expect(() => admission.createVideoNativeChecksAdmission(input)).toThrow(secret);
    else if (mode === 'options') expect(() => admission.createVideoNativeChecksAdmission(input)).toThrow('VIDEO_COMMAND_ADMISSION_UNAVAILABLE');
    else manager = admission.createVideoNativeChecksAdmission(input);
    const records = output.mock.calls.map(call => JSON.parse(call[0])), profile = records.find(r => r.role === 'VIDEO_ADMISSION_CONSTRUCTION');
    if (mode === 'disabled' || mode === 'clock') expect(records).toHaveLength(0); else {
      expect(records).toHaveLength(1); expect(profile).toMatchObject({ archiveObservation: 'NOT_APPLICABLE', originalClosureObserved: false, outcome: ['source-decode', 'options'].includes(mode) ? 'FOREGROUND_FAILURE' : 'OBSERVATION_COMPLETE' });
      const phases = ['OPTIONS_AND_OBSERVER_LOAD', 'NORMALIZE_CONSTRUCTOR', 'TIME_VERSION_CONSTRUCTOR', 'FFMPEG_VERSION_CONSTRUCTOR', 'FFPROBE_VERSION_CONSTRUCTOR', 'SOURCE_PROBE_CONSTRUCTOR', 'SOURCE_DECODE_CONSTRUCTOR', 'BINDING_CONSTRUCTION'];
      expect(profile.phases.map((p: any) => p.phase)).toEqual(phases.slice(0, mode === 'options' ? 1 : mode === 'source-decode' ? 7 : 8));
      expect(profile.phases.at(-1).completed).toBe(!['source-decode', 'options'].includes(mode)); expect(JSON.stringify(profile)).not.toContain('private');
    }
    expect(order).toEqual(mode === 'options' ? [] : ['createNormalizeObserver', 'createNativeTimeObserver', 'createFfmpegVersionObserver', 'createFfprobeVersionObserver', 'createSourceProbeObserver', 'createSourceDecodeObserver']);
    for (const spy of lazy) expect(spy).not.toHaveBeenCalled();
    if (!['source-decode', 'options'].includes(mode)) {
      expect({ copies: copies.mock.calls.filter(args => Buffer.isBuffer(args[0]) && args[0].length === source.length).length, hashes: hashes.mock.calls.length, parses: parses.mock.calls.length }).toEqual({ copies: 3, hashes: 3, parses: 3 });
      expect(input.admitBroker).not.toHaveBeenCalled(); expect(input.admitCommand).not.toHaveBeenCalled(); manager!.seal();
    }
    if (mode === 'disabled') expect(cpu).not.toHaveBeenCalled();
  } finally { jest.restoreAllMocks(); for (const k of keys) if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; }
});
