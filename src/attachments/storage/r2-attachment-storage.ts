import {types as nodeTypes} from 'node:util';
import {admitReadTransfer,startReadTransfer,settleReadTransfer,validateReadTransfer,readTransferBody,type ReadTransferTicket} from "./read-transfer-observation";
import {admitProcessingRead,startProcessingRead,processingReadResponse,processingReadRejected,processingReadNotSent,processingReadSignal,validateProcessingRead,type ProcessingReadTicket,type ProcessingReadObservation} from './processing-quiescence-proof';
import type {PlannedPutSupervisionIdentity} from './put-supervision-proof';
import {createPutSupervisionAuthority} from './put-supervision-proof';
import { createHash } from 'node:crypto';
import {ATTACHMENT_LIMITS as L} from '../attachment-policy';
import { Readable, Transform, pipeline } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, type HeadObjectCommandOutput, type GetObjectCommandOutput, type ListObjectsV2CommandOutput, type PutObjectCommandOutput } from '@aws-sdk/client-s3';
import { AttachmentStorageError, type AttachmentObjectLocator, type AttachmentStoredObject, type AttachmentByteRange, type AttachmentStorage, type AttachmentPutSupervision } from './attachment-storage.port';

const PREFIX = 'attachments/test/v1/';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const KINDS = new Set(['source', 'normalized', 'thumbnail']);
interface PutSupervisionEntry {authority:ReturnType<typeof createPutSupervisionAuthority>;used:boolean;reserved:boolean;}
type Command = PutObjectCommand | HeadObjectCommand | GetObjectCommand | DeleteObjectCommand | ListObjectsV2Command;
export interface AttachmentStorageTransport { send(command: Command, options: { abortSignal: AbortSignal }): Promise<unknown>; destroy(): void }
export interface R2AttachmentStorageConfiguration { classification: 'approved-test'; endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string }
function fail(code: ConstructorParameters<typeof AttachmentStorageError>[0]): never { throw new AttachmentStorageError(code); }
function maxBytes(locator: AttachmentObjectLocator): number { return locator.kind === 'thumbnail' ? 256 * 1024 : 4 * 1024 * 1024; }
export function attachmentObjectKey(locator: AttachmentObjectLocator): string {
  if (!locator || !UUID.test(locator.attachmentId) || !UUID.test(locator.attemptId) || !UUID.test(locator.objectId) || !KINDS.has(locator.kind)) fail('INVALID_INPUT');
  return `${PREFIX}${locator.attachmentId}/${locator.attemptId}/${locator.kind}/${locator.objectId}`;
}
function metadataFor(locator: AttachmentObjectLocator, sha256: string): Record<string, string> { return { 'attachment-id': locator.attachmentId, 'attempt-id': locator.attemptId, 'object-id': locator.objectId, kind: locator.kind, sha256 }; }
function validateSize(locator: AttachmentObjectLocator, size: number): void { if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes(locator)) fail('INVALID_INPUT'); }
function validateVersion(value: unknown): asserts value is string { if (typeof value !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(value)) fail('INTEGRITY'); }
function status(error: unknown): number | undefined { return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode; }
function safeError(error: unknown): AttachmentStorageError { if (error instanceof AttachmentStorageError) return error; return new AttachmentStorageError(status(error) === 404 ? 'NOT_FOUND' : status(error) === 409 || status(error) === 412 ? 'CONFLICT' : 'UNAVAILABLE'); }
function closeProviderBody(source:Readable):Promise<void>{
  if(source.closed)return Promise.resolve();
  return new Promise<void>(resolve=>{
    const ignore=()=>undefined;
    source.on('error',ignore);
    source.once('close',()=>{source.removeListener('error',ignore);resolve();});
    source.destroy();
  });
}
function ownedHead(locator: AttachmentObjectLocator, result: HeadObjectCommandOutput): AttachmentStoredObject {
  const metadata = result.Metadata;
  if (!metadata || !SHA256.test(metadata.sha256 || '')) fail('OWNERSHIP');
  const expected = metadataFor(locator, metadata.sha256);
  if (Object.entries(expected).some(([key, value]) => metadata[key] !== value)) fail('OWNERSHIP');
  if (!Number.isSafeInteger(result.ContentLength) || result.ContentLength! < 1 || result.ContentLength! > maxBytes(locator)) fail('INTEGRITY');
  validateVersion(result.ETag);
  return { locator: { ...locator }, sizeBytes: result.ContentLength!, sha256: metadata.sha256, version: result.ETag };
}
/** A size/digest guard whose final failure prevents a successful completed PUT/read. */
function byteGuard(size: number, checksum?: string, closeOwnedSource?:()=>Promise<void>): Transform {
  let received = 0; const digest = createHash('sha256');
  return new Transform({ highWaterMark: 64 * 1024, transform(chunk: Buffer, _encoding, callback) {
    received += chunk.length;
    if (received > size) { callback(new AttachmentStorageError('INTEGRITY')); return; }
    digest.update(chunk); callback(null, chunk);
  }, flush(callback) {
    callback(received !== size || (checksum && digest.digest('hex') !== checksum) ? new AttachmentStorageError('INTEGRITY') : undefined);
  }, destroy(error, callback) {
    const failure=error?safeError(error):null;
    if(!closeOwnedSource){callback(failure);return;}
    // A returned guard must not report closure while its hidden provider body
    // still owns a socket/resource. Destruction requested is not actual closure.
    void closeOwnedSource().then(()=>callback(failure),()=>callback(new AttachmentStorageError('UNAVAILABLE')));
  } });
}

export type R2OperationLifetimeReceipt = Readonly<{ readonly __r2OriginalReceipt: unique symbol }>;
export interface R2OperationLifetimeObserver {
  sealAndAbort(): void;
  snapshot(): Readonly<{state:'OPEN'|'SEALED_PENDING'|'UNKNOWN'|'KNOWN_OPERATION_TASKS_SETTLED';pendingTasks:number;pendingBodies:number}>;
  observeOriginalSettlement(): Promise<R2OperationLifetimeReceipt>;
  inspectReceipt(receipt: R2OperationLifetimeReceipt): 'KNOWN_OPERATION_TASKS_SETTLED';
}
/** Private known-operation accounting. It makes no HTTP-agent or remote-absence assertion. */
class OriginalR2Operations {
  sealed=false;
  private entered=0;
  unknown=false;
  readonly tasks=new Set<Promise<unknown>>();
  readonly bodies=new Set<Readable>();
  readonly controllers=new Set<AbortController>();
  private receipt?:R2OperationLifetimeReceipt;
  private resolve!:(value:R2OperationLifetimeReceipt)=>void;
  private readonly settled=new Promise<R2OperationLifetimeReceipt>(resolve=>{this.resolve=resolve;});
  readonly observer:R2OperationLifetimeObserver=Object.freeze({
    sealAndAbort:()=>{this.sealed=true;for(const controller of this.controllers)controller.abort();for(const body of this.bodies)this.destroy(body);this.check();},
    snapshot:()=>Object.freeze({state:this.unknown?'UNKNOWN':!this.sealed?'OPEN':this.receipt?'KNOWN_OPERATION_TASKS_SETTLED':'SEALED_PENDING',pendingTasks:this.tasks.size+this.entered,pendingBodies:this.bodies.size}),
    observeOriginalSettlement:()=>this.settled,
    inspectReceipt:(receipt:R2OperationLifetimeReceipt)=>{if(this.unknown||!this.sealed||!this.receipt||receipt!==this.receipt)throw Error('ATTACHMENT_R2_ORIGINAL_RECEIPT');return 'KNOWN_OPERATION_TASKS_SETTLED' as const;},
  });
  private check(){if(this.sealed&&!this.unknown&&!this.entered&&!this.tasks.size&&!this.bodies.size&&!this.receipt){this.receipt=Object.freeze({}) as R2OperationLifetimeReceipt;this.resolve(this.receipt);}}
  enter(){this.entered++;}
  leave(){this.entered--;this.check();}
  track<T>(task:Promise<T>):Promise<T>{this.tasks.add(task);void task.then(()=>{this.tasks.delete(task);this.check();},()=>{this.tasks.delete(task);this.check();});return task;}
  private destroy(body:Readable){try{body.destroy();}catch{this.unknown=true;}}
  body(body:unknown):boolean {
    if(body===undefined)return true;
    if(nodeTypes.isProxy(body)||!(body instanceof Readable)){this.unknown=true;return false;}
    if(this.bodies.has(body))return true;
    this.bodies.add(body);
    body.on('error',()=>undefined);
    body.once('close',()=>{this.bodies.delete(body);this.check();});
    const closed=Object.getOwnPropertyDescriptor(Readable.prototype,'closed')!.get!.call(body);
    if(closed)this.bodies.delete(body);
    if(this.sealed)this.destroy(body);
    return true;
  }
  /** Only bounded own DATA slots; no response getters/proxy traps are invoked. */
  response(value:unknown,rejected=false):boolean {
    if(value===null||(typeof value!=='object'&&typeof value!=='function'))return true;
    if(nodeTypes.isProxy(value)){this.unknown=true;return false;}
    const own=(object:object,key:string):{ok:boolean;value?:unknown}=>{
      if(nodeTypes.isProxy(object))return {ok:false};
      const slot=Object.getOwnPropertyDescriptor(object,key);
      if(slot)return 'value' in slot?{ok:true,value:slot.value}:{ok:false};
      let parent=Object.getPrototypeOf(object);
      for(let depth=0;parent!==null&&depth<8;depth++){
        if(nodeTypes.isProxy(parent)||Object.getOwnPropertyDescriptor(parent,key))return {ok:false};
        parent=Object.getPrototypeOf(parent);
      }
      return parent===null?{ok:true}:{ok:false};
    };
    let ok=true;
    const direct=own(value,'Body');if(!direct.ok){this.unknown=true;ok=false;}else if(!this.body(direct.value))ok=false;
    if(rejected){const response=own(value,'$response');if(!response.ok){this.unknown=true;ok=false;}
      else if(response.value!==undefined){if(response.value===null||typeof response.value!=='object'){this.unknown=true;ok=false;}
        else {const body=own(response.value,'body');if(!body.ok){this.unknown=true;ok=false;}else if(!this.body(body.value))ok=false;}}
    }
    return ok;
  }
}

export class R2AttachmentStorage implements AttachmentStorage {
  #operationObserver?:OriginalR2Operations;
  #operationEntered=false;
  observeOriginalOperations():R2OperationLifetimeObserver {
    if(this.#operationObserver)return this.#operationObserver.observer;
    if(this.#operationEntered||this.closed)fail('CONFLICT');
    this.#operationObserver=new OriginalR2Operations();return this.#operationObserver.observer;
  }
  private originalOperation<T>(work:()=>Promise<T>):Promise<T>{
    this.#operationEntered=true;
    if(this.#operationObserver?.sealed)return Promise.reject(new AttachmentStorageError('UNAVAILABLE'));
    const original=this.#operationObserver;
    original?.enter();
    let task:Promise<T>;try{task=work();}catch(error){task=Promise.reject(error);}
    if(original){original.track(task);void task.then(()=>original.leave(),()=>original.leave());}
    return task;
  }

  private readonly bucket = 'congdongngonngu';
  private readonly transport: AttachmentStorageTransport;
  private readonly active = new Set<AbortController>();
  private readonly streams = new Set<Readable>();
  private closed = false;
  private readonly putSupervisions=new Map<string,PutSupervisionEntry>();
  private supervisionReservations=0;
  private readonly handles=new WeakMap<AttachmentPutSupervision,PutSupervisionEntry>();
  /** Observe actual SDK request settlement, independently of foreground timeout.
   * Released unresolved sends remain counted, without retaining a locator map.
   * Caller still owns durable claim fencing and file/native producer closure. */
  supervisePut(locator:AttachmentObjectLocator,plannedId?:PlannedPutSupervisionIdentity):AttachmentPutSupervision {
    const key=attachmentObjectKey(locator);
    if(this.closed||this.supervisionReservations>=L.deploymentMetadata*3)fail('UNAVAILABLE');
    if(this.putSupervisions.has(key))fail('CONFLICT');
    let entry!:PutSupervisionEntry;
    const authority=createPutSupervisionAuthority(locator,()=>{if(this.putSupervisions.get(key)===entry)this.putSupervisions.delete(key);this.releaseSupervisionReservation(entry);},plannedId);
    entry={authority,used:false,reserved:true};this.handles.set(authority.handle,entry);
    this.putSupervisions.set(key,entry);this.supervisionReservations++;return authority.handle;
  }
  private releaseSupervisionReservation(entry:PutSupervisionEntry):void {
    if(entry.authority.released&&entry.authority.state!=='STARTED'&&entry.reserved){entry.reserved=false;this.supervisionReservations--;}
  }
  private actualSendSettled(entry:PutSupervisionEntry|undefined):void {
    if(!entry)return;entry.authority.settle();this.releaseSupervisionReservation(entry);
  }
  constructor(configuration: R2AttachmentStorageConfiguration, transport?: AttachmentStorageTransport) {
    let endpoint: URL;
    try { endpoint = new URL(configuration.endpoint); } catch { fail('INVALID_CONFIGURATION'); }
    if (configuration.classification !== 'approved-test' || configuration.bucket !== 'congdongngonngu' || endpoint.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint.hostname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/' || !configuration.accessKeyId?.trim() || !configuration.secretAccessKey?.trim()) fail('INVALID_CONFIGURATION');
    const client = transport ? undefined : new S3Client({ endpoint: endpoint.origin, region: 'auto', forcePathStyle: true, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', credentials: { accessKeyId: configuration.accessKeyId, secretAccessKey: configuration.secretAccessKey } });
    this.transport = transport || { send: client!.send.bind(client!) as AttachmentStorageTransport['send'], destroy: () => client!.destroy() };
  }
  private call<T>(command: Command, signal?: AbortSignal, supervision?:PutSupervisionEntry,onActualResult?:(result:T)=>void|Promise<void>,observation?:ProcessingReadObservation,transfer?:ReadTransferTicket): Promise<T> {
    // An already-admitted processing observation must retire as genuinely not sent.
    if(this.#operationObserver?.sealed){if(observation)processingReadNotSent(observation);if(transfer)settleReadTransfer(transfer);return Promise.reject(new AttachmentStorageError('UNAVAILABLE'));}
    return this.originalOperation(async()=>{
    if(transfer)await admitReadTransfer(transfer);
    if (this.closed||this.#operationObserver?.sealed) {if(transfer)settleReadTransfer(transfer);if(observation)processingReadNotSent(observation);fail('UNAVAILABLE');}
    const controller = new AbortController(); this.active.add(controller);this.#operationObserver?.controllers.add(controller);
    const abort = () => controller.abort(); const timer = setTimeout(abort, 10000);
    signal?.addEventListener('abort', abort, { once: true });
    const interrupted = new Promise<never>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(new AttachmentStorageError('UNAVAILABLE')), { once: true }));
    // A synchronous original send can abort then throw before Promise.race attaches.
    void interrupted.catch(()=>undefined);
    let actualStarted=false,actualSettled=false;
    try {
      if (signal?.aborted) fail('UNAVAILABLE');
      // A transport can finish after abort won the race. Its eventual response
      // still belongs to this request and must not leave a socket/body alive.
      if(supervision)supervision.authority.start();
      if(observation)startProcessingRead(observation);
      if(transfer)startReadTransfer(transfer);
      let dispatched:Promise<unknown>;
      try{actualStarted=true;dispatched=this.transport.send(command,{abortSignal:controller.signal});this.#operationObserver?.track(dispatched);}
      catch(error){this.#operationObserver?.controllers.delete(controller);const known=this.#operationObserver?.response(error,true);actualSettled=true;this.actualSendSettled(supervision);if(known===false)fail('INTEGRITY');if(transfer)settleReadTransfer(transfer);if(observation)processingReadRejected(observation);throw error;}
      const operation = Promise.resolve(dispatched).then(async result => {
        if(this.#operationObserver&&!this.#operationObserver.response(result)){this.actualSendSettled(supervision);fail('INTEGRITY');}
        if(transfer){const body=(result as {Body?:unknown}|null)?.Body;readTransferBody(transfer,body);if(command instanceof HeadObjectCommand&&body instanceof Readable)await closeProviderBody(body);}
        if(observation){const body=(result as {Body?:unknown}|null)?.Body;processingReadResponse(observation,body);if(command instanceof HeadObjectCommand&&body instanceof Readable)await closeProviderBody(body);}
        try{await onActualResult?.(result as T);}finally{this.actualSendSettled(supervision);}
        if (controller.signal.aborted || this.closed) {
          const body = (result as { Body?: unknown } | null)?.Body;
          if (body instanceof Readable) await closeProviderBody(body);
          actualSettled=true;
          fail('UNAVAILABLE');
        }
        actualSettled=true;
        return result;
      },error=>{const known=this.#operationObserver?.response(error,true);actualSettled=true;this.actualSendSettled(supervision);if(observation)processingReadRejected(observation);if(known===false)fail('INTEGRITY');throw error;});
      this.#operationObserver?.track(operation);
      const controllerRetired=operation.then(()=>this.#operationObserver?.controllers.delete(controller),()=>this.#operationObserver?.controllers.delete(controller));
      this.#operationObserver?.track(controllerRetired);
      if(transfer){const transferRetired=operation.then(()=>settleReadTransfer(transfer),()=>settleReadTransfer(transfer));this.#operationObserver?.track(transferRetired);}
      return await Promise.race([operation, interrupted]) as T;
    }
    catch (error) { const safe=safeError(error);throw actualStarted&&!actualSettled?new AttachmentStorageError(safe.code,false):safe; }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); this.active.delete(controller);if(!actualStarted)this.#operationObserver?.controllers.delete(controller);if(observation&&!actualStarted)processingReadNotSent(observation);if(transfer&&!actualStarted)settleReadTransfer(transfer); }
    });
  }
  putSupervised(handle:AttachmentPutSupervision,input:Parameters<AttachmentStorage['putTemporary']>[0]):Promise<AttachmentStoredObject>{
    return this.originalOperation(async()=>{
    const entry=this.handles.get(handle),key=attachmentObjectKey(input.locator);
    if(!entry||entry.authority.released||entry.authority.state!=='ISSUED'||this.putSupervisions.get(key)!==entry)fail('CONFLICT');
    return this.put(input,entry);
    });
  }
  putTemporary(input:Parameters<AttachmentStorage['putTemporary']>[0]):Promise<AttachmentStoredObject>{
    return this.originalOperation(async()=>{
    return this.put(input,this.putSupervisions.get(attachmentObjectKey(input.locator)));
    });
  }
  private put(input:Parameters<AttachmentStorage['putTemporary']>[0],supervision?:PutSupervisionEntry):Promise<AttachmentStoredObject>{
    return this.originalOperation(async()=>{
    const key = attachmentObjectKey(input.locator); validateSize(input.locator, input.sizeBytes); if (!SHA256.test(input.sha256) || !(input.body instanceof Readable)) fail('INVALID_INPUT');
    if(supervision){if(supervision.used||supervision.authority.released||supervision.authority.state!=='ISSUED')fail('CONFLICT');supervision.used=true;}
    const guarded = byteGuard(input.sizeBytes, input.sha256); let streamFailure: unknown;
    this.#operationObserver?.body(input.body);this.#operationObserver?.body(guarded);
    // Consume errors immediately even if transport fails before reading its request body.
    guarded.on('error', error => { streamFailure = error; });
    let pipelineDone!:()=>void;const pipelineTask=new Promise<void>(resolve=>{pipelineDone=resolve;});this.#operationObserver?.track(pipelineTask);
    pipeline(input.body, guarded, error => { if (error) streamFailure = error;pipelineDone(); });
    try {
      const result = await this.call<PutObjectCommandOutput>(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: guarded, ContentLength: input.sizeBytes, ContentType: 'application/octet-stream', CacheControl: 'private, no-store', IfNoneMatch: '*', Metadata: metadataFor(input.locator, input.sha256) }), input.signal, supervision,result=>{if(supervision&&guarded.readableEnded&&!streamFailure){validateVersion(result.ETag);supervision.authority.recordReceipt({locator:{...input.locator},sizeBytes:input.sizeBytes,sha256:input.sha256,version:result.ETag!});}});
      if (streamFailure) throw streamFailure;
      // A transport returning before the stream finishes cannot establish a successful persisted upload.
      if (!guarded.readableEnded) fail('INTEGRITY');
      validateVersion(result.ETag); return { locator: { ...input.locator }, sizeBytes: input.sizeBytes, sha256: input.sha256, version: result.ETag };
    } catch (error) { throw safeError(streamFailure || error); }
    finally { guarded.destroy(); input.body.destroy(); }
    });
  }
  headObserved(locator:AttachmentObjectLocator,ticket:ProcessingReadTicket,signal?:AbortSignal):Promise<AttachmentStoredObject|null>{
    return this.originalOperation(async()=>{
    const key=attachmentObjectKey(locator);
    // Admission stays outside provider error normalization: native 401 identity is preserved.
    const observation=await admitProcessingRead(ticket,'HEAD',locator);
    const originalSignal=processingReadSignal(observation),combined=signal?AbortSignal.any([originalSignal,signal]):originalSignal;
    try{
      const value=ownedHead(locator,await this.call<HeadObjectCommandOutput>(new HeadObjectCommand({Bucket:this.bucket,Key:key}),combined,undefined,undefined,observation));
      validateProcessingRead(observation,value);return value;
    }catch(error){if(error instanceof AttachmentStorageError&&error.code==='NOT_FOUND')return null;throw safeError(error);}
    });
  }
  headTransfer(locator:AttachmentObjectLocator,ticket:ReadTransferTicket,signal:AbortSignal):Promise<AttachmentStoredObject|null>{
    return this.originalOperation(async()=>{
    try{const value=ownedHead(locator,await this.call<HeadObjectCommandOutput>(new HeadObjectCommand({Bucket:this.bucket,Key:attachmentObjectKey(locator)}),signal,undefined,undefined,undefined,ticket));validateReadTransfer(ticket,value);return value;}
    catch(error){if(error instanceof AttachmentStorageError&&error.code==='NOT_FOUND')return null;throw error;}
    });
  }
  openReadTransfer(expected:AttachmentStoredObject,range:AttachmentByteRange|undefined,tickets:{head:ReadTransferTicket;get:ReadTransferTicket},signal:AbortSignal){
    return this.originalOperation(async()=>{return this.read(expected,range,signal,undefined,tickets);
    });
  }
  openReadObserved(expected:AttachmentStoredObject,tickets:{headTicket:ProcessingReadTicket;getTicket:ProcessingReadTicket},signal?:AbortSignal){
    return this.originalOperation(async()=>{
    return this.read(expected,undefined,signal,tickets);
    });
  }
  head(locator: AttachmentObjectLocator): Promise<AttachmentStoredObject | null> {
    return this.originalOperation(async()=>{
    const key = attachmentObjectKey(locator);
    try { return ownedHead(locator, await this.call<HeadObjectCommandOutput>(new HeadObjectCommand({ Bucket: this.bucket, Key: key }))); }
    catch (error) { if (error instanceof AttachmentStorageError && error.code === 'NOT_FOUND') return null; throw safeError(error); }
    });
  }
  openRead(expected: AttachmentStoredObject, range?: AttachmentByteRange, signal?: AbortSignal): Promise<AttachmentStoredObject & { body: Readable; responseBytes: number }> {
    return this.originalOperation(async()=>{return this.read(expected,range,signal);
    });
  }
  private read(expected:AttachmentStoredObject,range?:AttachmentByteRange,signal?:AbortSignal,tickets?:{headTicket:ProcessingReadTicket;getTicket:ProcessingReadTicket},transfer?:{head:ReadTransferTicket;get:ReadTransferTicket}):Promise<AttachmentStoredObject&{body:Readable;responseBytes:number}>{
    return this.originalOperation(async()=>{
    const locator = expected.locator; const key = attachmentObjectKey(locator); validateSize(locator, expected.sizeBytes); validateVersion(expected.version); if (!SHA256.test(expected.sha256)) fail('INVALID_INPUT'); if (signal?.aborted) fail('UNAVAILABLE');
    const object = transfer?await this.headTransfer(locator,transfer.head,signal!):tickets?await this.headObserved(locator,tickets.headTicket,signal):await this.head(locator); if (!object) fail('NOT_FOUND');
    if (object.version !== expected.version || object.sha256 !== expected.sha256 || object.sizeBytes !== expected.sizeBytes) fail('INTEGRITY');
    if (range && (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start || range.end >= object.sizeBytes)) fail('INVALID_INPUT');
    const observation=tickets?await admitProcessingRead(tickets.getTicket,'GET',locator):undefined;
    if(observation){const originalSignal=processingReadSignal(observation);signal=signal?AbortSignal.any([originalSignal,signal]):originalSignal;}
    const transferGet=transfer?.get;
    const response = await this.call<GetObjectCommandOutput>(new GetObjectCommand({ Bucket: this.bucket, Key: key, IfMatch: object.version, ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}) }), signal,undefined,undefined,observation,transferGet);
    const source = response.Body;
    if (!(source instanceof Readable)) fail('INTEGRITY');
    try {
      if (ownedHead(locator, { ...response, ContentLength: object.sizeBytes }).version !== object.version || response.Metadata?.sha256 !== object.sha256) fail('INTEGRITY');
      const responseBytes = range ? range.end - range.start + 1 : object.sizeBytes;
      if (response.ContentLength !== responseBytes || (range ? response.ContentRange !== `bytes ${range.start}-${range.end}/${object.sizeBytes}` : response.ContentRange !== undefined)) fail('INTEGRITY');
      if(transferGet)validateReadTransfer(transferGet,object);
      const body = byteGuard(responseBytes, range ? undefined : object.sha256,()=>closeProviderBody(source));
      this.#operationObserver?.body(body);
      // Keep timers alive through body consumption, independently of SDK header completion.
      const abort = () => { source.destroy(new AttachmentStorageError('UNAVAILABLE')); body.destroy(new AttachmentStorageError('UNAVAILABLE')); };
      let idle = setTimeout(abort, 10000); const total = setTimeout(abort, 60000);
      const onData = () => { clearTimeout(idle); idle = setTimeout(abort, 10000); };
      const cleanup = () => { clearTimeout(idle); clearTimeout(total); source.removeListener('data', onData); signal?.removeEventListener('abort', abort); this.streams.delete(body); source.destroy(); };
      body.on('error', () => undefined); source.on('error', () => undefined);
      if(observation)body.once('end',()=>{try{validateProcessingRead(observation,object);}catch{body.destroy(new AttachmentStorageError('INTEGRITY'));}});
      body.once('close', cleanup); source.on('data', onData); signal?.addEventListener('abort', abort, { once: true }); this.streams.add(body);
      let pipelineDone!:()=>void;const pipelineTask=new Promise<void>(resolve=>{pipelineDone=resolve;});this.#operationObserver?.track(pipelineTask);
      pipeline(source, body, error => { if (error) body.destroy(safeError(error));pipelineDone(); });
      if (signal?.aborted || this.closed) abort();
      return { ...object, body, responseBytes };
    } catch (error) { await closeProviderBody(source); throw safeError(error); }
    });
  }
  deleteOwned(expected: AttachmentStoredObject): Promise<void> {
    return this.originalOperation(async()=>{
    const locator=expected.locator, key=attachmentObjectKey(locator);
    validateSize(locator,expected.sizeBytes);validateVersion(expected.version);
    if(!SHA256.test(expected.sha256))fail('INVALID_INPUT');
    const object=await this.head(locator);if(!object)return;
    if(object.version!==expected.version || object.sha256!==expected.sha256 || object.sizeBytes!==expected.sizeBytes)fail('OWNERSHIP');
    // Executed R2 TEST probe ignored DeleteObject IfMatch. Safety requires the
    // caller's durable single-use-key/producer fence, not an atomic provider CAS.
    await this.call(new DeleteObjectCommand({Bucket:this.bucket,Key:key}));
    if(await this.head(locator))fail('INTEGRITY');
    });
  }
  confirmAbsent(locator: AttachmentObjectLocator): Promise<{headMissing:true;ownedListingResidual:0}> {
    return this.originalOperation(async()=>{
    const key=attachmentObjectKey(locator);
    if(await this.head(locator))fail('INTEGRITY');
    // Full generated object key, never the shared bucket or retained backups.
    // A truncation or any residual (including an unknown suffix) fails closed.
    const listing=await this.call<ListObjectsV2CommandOutput>(new ListObjectsV2Command({Bucket:this.bucket,Prefix:key,MaxKeys:2}));
    if(listing.IsTruncated!==false||(listing.Contents!==undefined&&!Array.isArray(listing.Contents))||(listing.Contents?.length??0)!==0)fail('INTEGRITY');
    return {headMissing:true,ownedListingResidual:0};
    });
  }
  listOwnedPrefix(cursor?: string): Promise<{ objects: Array<{ locator: AttachmentObjectLocator; sizeBytes: number }>; unrecognizedObjects: number; cursor?: string }> {
    return this.originalOperation(async()=>{
    if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length < 1 || cursor.length > 2048 || /[\u0000-\u0020\u007f]/.test(cursor))) fail('INVALID_INPUT');
    const result = await this.call<ListObjectsV2CommandOutput>(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: PREFIX, MaxKeys: 100, ...(cursor ? { ContinuationToken: cursor } : {}) }));
    if ((result.Contents?.length || 0) > 100) fail('INTEGRITY');
    const objects: Array<{ locator: AttachmentObjectLocator; sizeBytes: number }> = []; let unrecognizedObjects = 0;
    for (const item of result.Contents || []) {
      if (!item.Key?.startsWith(PREFIX)) fail('INTEGRITY');
      const [attachmentId, attemptId, kind, objectId, extra] = item.Key.slice(PREFIX.length).split('/');
      const locator = { attachmentId, attemptId, kind, objectId } as AttachmentObjectLocator;
      try { if (extra !== undefined || attachmentObjectKey(locator) !== item.Key) fail('INVALID_INPUT'); validateSize(locator, item.Size!); } catch { unrecognizedObjects++; continue; }
      objects.push({ locator, sizeBytes: item.Size! });
    }
    if (result.IsTruncated && (!result.NextContinuationToken || result.NextContinuationToken.length > 2048)) fail('INTEGRITY');
    return { objects, unrecognizedObjects, ...(result.IsTruncated ? { cursor: result.NextContinuationToken } : {}) };
    });
  }
  close(): void { this.closed = true;try{for (const controller of this.active) controller.abort(); for (const stream of this.streams) stream.destroy(new AttachmentStorageError('UNAVAILABLE'));this.transport.destroy();}catch(error){if(this.#operationObserver)this.#operationObserver.unknown=true;throw error;} }
}
