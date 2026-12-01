import { resolve } from 'node:path';
import { createNativeTimeObserver } from './native-time-observer';

const configured = () => createNativeTimeObserver({
  processorsDirectory: resolve('/owned/processors'),
  brokerDirectory: resolve('/owned/broker'),
  brokerSha256: 'a'.repeat(64),
});
const preparation = () => ({
  signal: new AbortController().signal,
  deadline: performance.now() + 500,
  admitBroker: async () => performance.now() + 100,
  admitCommand: async () => performance.now() + 100,
});

describe('original native Time invocation ownership', () => {
  afterEach(() => jest.useRealTimers());

  it('rejects accessor startup declarations without reading them', () => {
    let calls = 0;
    const raw = { processorsDirectory: resolve('/owned/processors'), brokerDirectory: resolve('/owned/broker'), brokerSha256: 'a'.repeat(64) };
    Object.defineProperty(raw, 'brokerSha256', { enumerable: true, get() { calls++; return 'a'.repeat(64); } });
    expect(() => createNativeTimeObserver(raw)).toThrow('PROCESSING_UNAVAILABLE');
    expect(calls).toBe(0);
  });

  it('retiring an unused original invocation proves only that its broker was never dispatched', async () => {
    const observer = configured(), options = preparation();
    const gate = jest.fn(options.admitBroker);
    const invocation = observer.prepare({ ...options, admitBroker: gate });
    expect(observer.hasUnsettled(invocation)).toBe(true);
    observer.retire(invocation);
    const closure = await observer.observeOriginal(invocation);
    expect(observer.inspectClosure(invocation, closure)).toBe('NO_BROKER_DISPATCH');
    expect(observer.hasUnsettled(invocation)).toBe(false);
    await expect(observer.run(invocation)).rejects.toThrow('PROCESSING_UNAVAILABLE');
    expect(gate).not.toHaveBeenCalled();
  });

  it('rejects foreign and copied invocation/closure capabilities', async () => {
    const first = configured(), second = configured();
    const invocation = first.prepare(preparation());
    expect(() => second.retire(invocation)).toThrow('PROCESSING_UNAVAILABLE');
    expect(() => first.retire({ ...invocation })).toThrow('PROCESSING_UNAVAILABLE');
    first.retire(invocation);
    const closure = await first.observeOriginal(invocation);
    expect(() => first.inspectClosure(invocation, { ...closure })).toThrow('PROCESSING_UNAVAILABLE');
    const foreign = second.prepare(preparation());
    expect(() => second.inspectClosure(foreign, closure)).toThrow('PROCESSING_UNAVAILABLE');
    second.retire(foreign);
  });

  it('expires an unused original invocation without allocating a replacement', async () => {
    jest.useFakeTimers();
    const observer = configured(), options = preparation(), gate = jest.fn(options.admitBroker);
    const invocation = observer.prepare({ ...options, admitBroker: gate });
    jest.advanceTimersByTime(501);
    const closure = await observer.observeOriginal(invocation);
    expect(observer.inspectClosure(invocation, closure)).toBe('NO_BROKER_DISPATCH');
    await expect(observer.run(invocation)).rejects.toThrow('PROCESSING_UNAVAILABLE');
    expect(gate).not.toHaveBeenCalled();
  });
});
