import { createParentObservedProfile, createLazyObserverConstructionProfile } from "./diagnostic-parent-profile";
import { createJobArchivalScope, bindJobArchivalInvocation, sealJobArchivalScope } from "./job-archival-verification";
import {createSerializedNativeResourceAccount,createSerializedNativeScratchAccount} from "./video-resource-observation";
import { createNativeTimeObserver, createFfmpegVersionObserver, createFfprobeVersionObserver, NativeTimeClosure, NativeTimeInvocation, NativeTimeObserver, NativeTimeObserverConfiguration } from "./native-time-observer";
import type { NativeSourceResult, NativeNormalizeResult, NativeThumbnailResult } from "./native-source-observer";
import { createVideoCommandAdmission, VideoCommandOffer, VideoCommandRequest, VideoCommandTicket } from "./video-command-admission";
export interface TimeVersionAdmissionOptions {
  readonly owner: object;
  readonly channel: object;
  readonly signal: AbortSignal;
  readonly deadline: number;
  readonly configuration: NativeTimeObserverConfiguration;
  /** Trusted fresh gates bind the original parent ticket/request to the existing SQL tuple. */
  readonly admitBroker: (ticket: VideoCommandTicket, request: Readonly<VideoCommandRequest>, deadline: number) => Promise<number>;
  readonly admitCommand: (ticket: VideoCommandTicket, request: Readonly<VideoCommandRequest>, deadline: number) => Promise<number>;
}
export interface VideoVersionObserverConfiguration {
  readonly processorsDirectory: string;
  readonly brokerDirectory: string;
  readonly timeBrokerSha256: string;
  readonly ffmpegVersionBrokerSha256: string;
  readonly ffprobeVersionBrokerSha256: string;
}
export interface VideoVersionAdmissionOptions extends Omit<TimeVersionAdmissionOptions, "configuration"> {
  readonly configuration: VideoVersionObserverConfiguration;
}
const unavailable = (): never => { throw Error("VIDEO_COMMAND_ADMISSION_UNAVAILABLE"); };
function record(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== keys.length) return unavailable();
  const raw: Record<string, unknown> = {};
  for (const key of keys) { const d = Object.getOwnPropertyDescriptor(input, key); if (!d || !d.enumerable || !("value" in d)) return unavailable(); raw[key] = d.value; }
  return raw;
}
function options(input: unknown): TimeVersionAdmissionOptions {
  return record(input, ["owner", "channel", "signal", "deadline", "configuration", "admitBroker", "admitCommand"]) as unknown as TimeVersionAdmissionOptions;
}
function classified() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes; }); return { promise, resolve }; }
interface BoundObserver<R> extends Omit<NativeTimeObserver, "run"> { run(invocation: NativeTimeInvocation): Promise<R> }
type BoundSpecification<R> = BoundObserver<R> | (() => BoundObserver<R>);
interface Entry<R> {
  observer: BoundObserver<R>;
  invocation: NativeTimeInvocation;
  original: Promise<NativeTimeClosure>;
  classification: ReturnType<typeof classified>;
  classified: boolean;
  sequence: number;
  deadline: number;
  succeeded: boolean;
  completed: boolean;
  nativePeakBytes:number|null;
  request?: Readonly<VideoCommandRequest>;
  foreground?: Promise<R>;
}
const kinds = ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION"] as const;
/** Actual fixed version prefix only. It cannot dispatch any of the remaining seven commands. */
export function createVideoVersionAdmission(input: VideoVersionAdmissionOptions) {
  const own = options(input), config = record(own.configuration, ["processorsDirectory", "brokerDirectory", "timeBrokerSha256", "ffmpegVersionBrokerSha256", "ffprobeVersionBrokerSha256"]);
  const configuration = (hash: unknown) => ({ processorsDirectory: config.processorsDirectory, brokerDirectory: config.brokerDirectory, brokerSha256: hash }) as NativeTimeObserverConfiguration;
  return bindVersions(own, [createNativeTimeObserver(configuration(config.timeBrokerSha256)), createFfmpegVersionObserver(configuration(config.ffmpegVersionBrokerSha256)), createFfprobeVersionObserver(configuration(config.ffprobeVersionBrokerSha256))]);
}
export interface VideoSourceChecksConfiguration extends VideoVersionObserverConfiguration {
  readonly sourceProbeBrokerSha256: string;
  readonly sourceDecodeBrokerSha256: string;
  readonly source: Buffer;
  readonly sourceSha256: string;
}
export interface VideoSourceChecksOptions extends Omit<TimeVersionAdmissionOptions, "configuration"> { readonly configuration: VideoSourceChecksConfiguration }
export type VideoSourceChecksResult = Readonly<{ version: string }> | Readonly<NativeSourceResult>;
/** Continue the SAME finite protocol through SOURCE_PROBE3 and SOURCE_DECODE4.
 * The remaining five native stages are deliberately unavailable; no ordinary fallback. */
export function createVideoSourceChecksAdmission(input: VideoSourceChecksOptions) {
  const originalBegan = performance.now();
  const { createSourceProbeObserver, createSourceDecodeObserver } = require("./native-source-observer") as typeof import("./native-source-observer");
  const own = options(input);
  if (typeof own.deadline !== "number" || !Number.isFinite(own.deadline) || own.deadline <= originalBegan) return unavailable();
  const config = record(own.configuration, ["processorsDirectory", "brokerDirectory", "timeBrokerSha256", "ffmpegVersionBrokerSha256", "ffprobeVersionBrokerSha256", "sourceProbeBrokerSha256", "sourceDecodeBrokerSha256", "source", "sourceSha256"]);
  const version = (hash: unknown) => ({ processorsDirectory: config.processorsDirectory, brokerDirectory: config.brokerDirectory, brokerSha256: hash }) as NativeTimeObserverConfiguration;
  const source = (hash: unknown) => ({ ...version(hash), source: config.source as Buffer, sourceSha256: config.sourceSha256 as string });
  const binding = bindVersions<VideoSourceChecksResult>({ ...own, deadline: Math.min(own.deadline, originalBegan + 15000) }, [
    createNativeTimeObserver(version(config.timeBrokerSha256)), createFfmpegVersionObserver(version(config.ffmpegVersionBrokerSha256)), createFfprobeVersionObserver(version(config.ffprobeVersionBrokerSha256)),
    createSourceProbeObserver(source(config.sourceProbeBrokerSha256)), createSourceDecodeObserver(source(config.sourceDecodeBrokerSha256)),
  ], ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION", "SOURCE_PROBE", "SOURCE_DECODE"], [15000, 15000, 15000, 15000, 15000]);
  return Object.freeze({ resourceSnapshot:binding.resourceSnapshot, get state() { return binding.state; }, get sourceChecksComplete() { return binding.versionsComplete; }, offerNextCommand: binding.offerNextVersion, request: binding.request, result: binding.result, observeOriginal: binding.observeOriginal, inspectClosure: binding.inspectClosure, hasUnsettled: binding.hasUnsettled, seal: binding.seal });
}
export interface VideoNormalizedChecksConfiguration extends VideoSourceChecksConfiguration {
  readonly normalizeBrokerSha256: string;
  readonly normalizeAudioBrokerSha256: string;
  readonly outputProbeBrokerSha256: string;
  readonly outputDecodeBrokerSha256: string;
}
export interface VideoNormalizedChecksOptions extends Omit<TimeVersionAdmissionOptions, "configuration"> { readonly configuration: VideoNormalizedChecksConfiguration }
export type VideoNormalizedChecksResult = VideoSourceChecksResult | Readonly<NativeNormalizeResult>;
export type VideoNativeChecksResult = VideoNormalizedChecksResult | Readonly<NativeThumbnailResult>;
/** Eight exact commands share ONE original protocol/ticket chain. Lazy output
 * observers can consume only THIS chain's genuine successful normalize result. */
export function createVideoNormalizedChecksAdmission(input: VideoNormalizedChecksOptions) {
  const binding = normalizedAdmission(input, false);
  return Object.freeze({ resourceSnapshot:binding.resourceSnapshot, get state() { return binding.state; }, get normalizedChecksComplete() { return binding.normalizedChecksComplete; }, offerNextCommand: binding.offerNextCommand, request: binding.request,
    result(ticket: VideoCommandTicket): Promise<VideoNormalizedChecksResult> { return binding.result(ticket) as Promise<VideoNormalizedChecksResult>; }, observeOriginal: binding.observeOriginal, inspectClosure: binding.inspectClosure, hasUnsettled: binding.hasUnsettled, seal: binding.seal });
}
export interface VideoNativeChecksConfiguration extends VideoNormalizedChecksConfiguration { readonly thumbnailBrokerSha256: string; readonly thumbnailDecodeBrokerSha256: string }
export interface VideoNativeChecksOptions extends Omit<TimeVersionAdmissionOptions, "configuration"> { readonly configuration: VideoNativeChecksConfiguration }
/** Complete finite protocol only. Whole VIDEO resource/runtime/publication gates remain independent. */
export function createVideoNativeChecksAdmission(input: VideoNativeChecksOptions) {
  const binding = normalizedAdmission(input, true);
  return Object.freeze({ resourceSnapshot:binding.resourceSnapshot, get state() { return binding.state; }, get nativeChecksComplete() { return binding.normalizedChecksComplete; }, offerNextCommand: binding.offerNextCommand,
    request: binding.request, result: binding.result, observeOriginal: binding.observeOriginal, inspectClosure: binding.inspectClosure, hasUnsettled: binding.hasUnsettled, seal: binding.seal });
}
function normalizedAdmission(input: VideoNormalizedChecksOptions | VideoNativeChecksOptions, complete: boolean) {
  const originalBegan = performance.now();
  const construction = createParentObservedProfile("VIDEO_ADMISSION_CONSTRUCTION");
  construction.phase("OPTIONS_AND_OBSERVER_LOAD");
  try {
  const own = options(input);
  if (typeof own.deadline !== "number" || !Number.isFinite(own.deadline) || own.deadline <= originalBegan) return unavailable();
  const config = record(own.configuration, ["processorsDirectory", "brokerDirectory", "timeBrokerSha256", "ffmpegVersionBrokerSha256", "ffprobeVersionBrokerSha256", "sourceProbeBrokerSha256", "sourceDecodeBrokerSha256", "source", "sourceSha256", "normalizeBrokerSha256", "normalizeAudioBrokerSha256", "outputProbeBrokerSha256", "outputDecodeBrokerSha256", ...(complete ? ["thumbnailBrokerSha256", "thumbnailDecodeBrokerSha256"] : [])]);
  const { createSourceProbeObserver, createSourceDecodeObserver, createNormalizeObserver, createOutputProbeObserver, createOutputDecodeObserver, createThumbnailObserver, createThumbnailDecodeObserver } = require("./native-source-observer") as typeof import("./native-source-observer");
  const version = (hash: unknown) => ({ processorsDirectory: config.processorsDirectory, brokerDirectory: config.brokerDirectory, brokerSha256: hash }) as NativeTimeObserverConfiguration;
  const source = (hash: unknown) => ({ ...version(hash), source: config.source as Buffer, sourceSha256: config.sourceSha256 as string });
  construction.phase("NORMALIZE_CONSTRUCTOR");
  const normalize = createNormalizeObserver({ processorsDirectory: config.processorsDirectory as string, brokerDirectory: config.brokerDirectory as string,
    source: config.source as Buffer, sourceSha256: config.sourceSha256 as string, normalizeBrokerSha256: config.normalizeBrokerSha256 as string, normalizeAudioBrokerSha256: config.normalizeAudioBrokerSha256 as string });
  let normalization: Readonly<NativeNormalizeResult> | undefined, thumbnail: Readonly<NativeThumbnailResult> | undefined;
  const normalizationObserver: BoundObserver<VideoNativeChecksResult> = { ...normalize, run(invocation) { return normalize.run(invocation).then(result => { normalization = result; return result; }); } };
  const artifact = (): Readonly<NativeNormalizeResult> => normalization || unavailable();
  construction.phase("TIME_VERSION_CONSTRUCTOR");
  const timeObserver = createNativeTimeObserver(version(config.timeBrokerSha256));
  construction.phase("FFMPEG_VERSION_CONSTRUCTOR");
  const ffmpegObserver = createFfmpegVersionObserver(version(config.ffmpegVersionBrokerSha256));
  construction.phase("FFPROBE_VERSION_CONSTRUCTOR");
  const ffprobeObserver = createFfprobeVersionObserver(version(config.ffprobeVersionBrokerSha256));
  construction.phase("SOURCE_PROBE_CONSTRUCTOR");
  const sourceProbeObserver = createSourceProbeObserver(source(config.sourceProbeBrokerSha256));
  construction.phase("SOURCE_DECODE_CONSTRUCTOR");
  const sourceDecodeObserver = createSourceDecodeObserver(source(config.sourceDecodeBrokerSha256));
  construction.phase("BINDING_CONSTRUCTION");
  const binding = bindVersions<VideoNativeChecksResult>({ ...own, deadline: Math.min(own.deadline, originalBegan + 15000) }, [
    timeObserver, ffmpegObserver, ffprobeObserver, sourceProbeObserver, sourceDecodeObserver, normalizationObserver,
    () => createOutputProbeObserver({ ...version(config.outputProbeBrokerSha256), normalization: artifact() }),
    () => createOutputDecodeObserver({ ...version(config.outputDecodeBrokerSha256), normalization: artifact() }),
    ...(complete ? [
      () => { const original = createThumbnailObserver({ ...version(config.thumbnailBrokerSha256), normalization: artifact() });
        return { ...original, run(invocation: NativeTimeInvocation) { return original.run(invocation).then(result => { thumbnail = result; return result; }); } }; },
      () => createThumbnailDecodeObserver({ ...version(config.thumbnailDecodeBrokerSha256), thumbnail: thumbnail || unavailable() }),
    ] : []),
  ], ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION", "SOURCE_PROBE", "SOURCE_DECODE", "NORMALIZE", "OUTPUT_PROBE", "OUTPUT_DECODE", ...(complete ? ["THUMBNAIL", "THUMBNAIL_DECODE"] : [])], [15000, 15000, 15000, 15000, 15000, 15000, 15000, 15000, ...(complete ? [15000, 15000] : [])]);
  construction.finish("OBSERVATION_COMPLETE", false);
  return Object.freeze({ resourceSnapshot:binding.resourceSnapshot, get state() { return binding.state; }, get normalizedChecksComplete() { return binding.versionsComplete; }, offerNextCommand: binding.offerNextVersion,
    request: binding.request, result: binding.result, observeOriginal: binding.observeOriginal, inspectClosure: binding.inspectClosure, hasUnsettled: binding.hasUnsettled, seal: binding.seal });
  } catch (error) {
    construction.finish("FOREGROUND_FAILURE", false);
    throw error;
  }
}
/** Preserve the one-Time API; use the same result-and-original-closure sequencing boundary. */
export function createTimeVersionAdmission(input: TimeVersionAdmissionOptions) {
  const own = options(input), binding = bindVersions(own, [createNativeTimeObserver(own.configuration)]);
  return Object.freeze({ resourceSnapshot:binding.resourceSnapshot, get state() { return binding.state; }, offerTime: binding.offerNextVersion, request: binding.request,
    result: binding.result, observeOriginal: binding.observeOriginal, inspectClosure: binding.inspectClosure, hasUnsettled: binding.hasUnsettled, seal: binding.seal });
}
function bindVersions<R>(input: TimeVersionAdmissionOptions, observers: readonly BoundSpecification<R>[], commandKinds: readonly string[] = kinds, windows: readonly number[] = observers.map(() => 15000)) {
  const { owner, channel, signal, admitBroker, admitCommand } = input, began = performance.now();
  if (typeof input.deadline !== "number" || !Number.isFinite(input.deadline) || input.deadline <= began || typeof admitBroker !== "function" || typeof admitCommand !== "function") return unavailable();
  const deadline = Math.min(input.deadline, began + 15000), entries = new WeakMap<VideoCommandTicket, Entry<R>>(), originals: Entry<R>[] = [];
  const resourceAccount=createSerializedNativeResourceAccount(),scratchAccount=createSerializedNativeScratchAccount();
  const archives=createJobArchivalScope(owner,input.configuration.processorsDirectory,signal,deadline);
  let sealed = false;
  const entry = (ticket: VideoCommandTicket): Entry<R> => entries.get(ticket) || unavailable();
  const protocol = createVideoCommandAdmission({
    owner, channel, signal, deadline,
    observeOriginalClose(ticket) {
      const sequence = originals.length, specification = observers[sequence];
      if (!specification) return unavailable();
      const construction = typeof specification === "function" ? createLazyObserverConstructionProfile(commandKinds[sequence], sequence) : undefined;
      let observer: BoundObserver<R>, invocation: NativeTimeInvocation, commandDeadline: number;
      try {
        construction?.phase("LAZY_FACTORY");
        observer = typeof specification === "function" ? specification() : specification;
        commandDeadline = Math.min(deadline, performance.now() + windows[sequence]);
        const gate = (callback: TimeVersionAdmissionOptions["admitBroker"]) => {
          const value = entry(ticket);
          if (!value.request) return unavailable();
          return callback(ticket, value.request, value.deadline);
        };
        construction?.phase("INVOCATION_PREPARATION");
        invocation = observer.prepare({ signal, deadline: commandDeadline, admitBroker: () => gate(admitBroker), admitCommand: () => gate(admitCommand) });
        construction?.finish("OBSERVATION_COMPLETE", false);
      } catch (error) {
        construction?.finish("FOREGROUND_FAILURE", false);
        throw error;
      }
      bindJobArchivalInvocation(archives,owner,invocation);
      const nativeOriginal = observer.observeOriginal(invocation);
      const value: Entry<R> = { observer, invocation, original: nativeOriginal, classification: classified(), classified: false, sequence, deadline: commandDeadline, succeeded: false, completed: false, nativePeakBytes:null };
      entries.set(ticket, value); originals.push(value);
      // The native receipt may arrive before the foreground result. Neither alone advances.
      const joint = nativeOriginal.then(async receipt => { if (value.foreground) await value.foreground.catch(() => {}); return receipt; });
      value.original = joint.then(async receipt => { await value.classification.promise; return receipt; });
      return joint;
    },
    inspectOriginalClose(ticket, receipt) {
      const value = entry(ticket), kind = value.observer.inspectClosure(value.invocation, receipt as NativeTimeClosure);
      if(kind==="COMMAND_CLOSED"&&value.succeeded){
        try{scratchAccount.recordClosedCommand(ticket,value.observer.scratchObservation(value.invocation,receipt as NativeTimeClosure));resourceAccount.recordClosedCommand(ticket,value.observer.resourceObservation(value.invocation,receipt as NativeTimeClosure),value.nativePeakBytes);}catch{value.succeeded=false;seal();}
      }
      value.classified = true;
      value.completed = kind === "COMMAND_CLOSED" && value.succeeded;
      if (!value.completed) seal();
      else if(originals.length===observers.length&&originals.every(original=>original.completed))sealJobArchivalScope(archives,owner);
      value.classification.resolve();
      return kind;
    },
    async admit(ticket, request) {
      const value = entry(ticket);
      if (request.kind !== commandKinds[value.sequence] || request.sequence !== value.sequence || value.request) return unavailable();
      value.request = request;
      // Protocol bookkeeping is not a grant. Both fresh gates run inside the original observer.
      return value.deadline;
    },
    sendPermit(ticket, permit) {
      const value = entry(ticket);
      if (!value.request || permit.kind !== value.request.kind || permit.sequence !== value.request.sequence || permit.nonce !== value.request.nonce || permit.deadline !== value.deadline || value.foreground) return unavailable();
      value.foreground = value.observer.run(value.invocation).then(result => { value.nativePeakBytes=value.sequence>=3?(result as NativeSourceResult).peakRssBytes:null;value.succeeded = true; return result; }, error => { seal(); throw error; });
      void value.foreground.catch(() => {});
    },
  });
  function seal() { sealed = true; sealJobArchivalScope(archives,owner); protocol.seal(); for (const value of originals) value.observer.retire(value.invocation); return protocol.state; }
  return Object.freeze({
    get state() { return protocol.state; },
    resourceSnapshot:()=>Object.freeze({...resourceAccount.snapshot(),maximumScratchReservationBytes:scratchAccount.snapshot().maximumScratchReservationBytes}),
    get versionsComplete() { return !sealed && originals.length === observers.length && originals.every(value => value.completed) && (protocol.state === "PROTOCOL_OPEN" || observers.length === 10 && protocol.state === "PROTOCOL_COMPLETE"); },
    offerNextVersion(): Readonly<VideoCommandOffer> {
      if (sealed || originals.length >= observers.length || originals.some(value => !value.completed || !value.classified || value.observer.hasUnsettled(value.invocation))) return unavailable();
      return protocol.offerNext();
    },
    async request(requestChannel: object, value: unknown): Promise<void> { try { await protocol.request(requestChannel, value); } catch (e) { seal(); throw e; } },
    result(ticket: VideoCommandTicket): Promise<R> { return entry(ticket).foreground || Promise.reject(Error("VIDEO_COMMAND_ADMISSION_UNAVAILABLE")); },
    observeOriginal(ticket: VideoCommandTicket): Promise<NativeTimeClosure> { return entry(ticket).original; },
    inspectClosure(ticket: VideoCommandTicket, receipt: NativeTimeClosure) { const value = entry(ticket); return value.observer.inspectClosure(value.invocation, receipt); },
    hasUnsettled(ticket: VideoCommandTicket) { const value = entry(ticket); return !value.classified || value.observer.hasUnsettled(value.invocation); },
    seal,
  });
}
