import * as proof from "./processing-quiescence-proof";
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import sharp from "sharp";
import * as jobs from "../video-processing/whole-video-job";
import { ControlledVideoProcessor } from "../video-processing/controlled-video-processor";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { validateMp4Structure } from "../video/mp4";
import { stripImageMetadata } from "../processing/strip-image-metadata";
import { createPutSupervisionAuthority, createPutLocalClosure } from "./put-supervision-proof";
import type { AttachmentPutClaim } from "../attachment-object-ledger";
import type { AttachmentStoredObject } from "./attachment-storage.port";
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
let thumbnail: Buffer;
beforeAll(async () => { thumbnail = stripImageMetadata(await sharp({create:{width:2,height:2,channels:3,background:"red"}}).jpeg().toBuffer(),"jpeg").bytes; });
afterEach(() => jest.restoreAllMocks());

function fixture(mode = "success", fresh: (gate: proof.VideoProcessingGate) => Promise<number> = async gate => gate.deadline) {
  // Real adapter and scope; explicitly synthetic job boundary, not OS/resource evidence.
  const bytes = Buffer.from(syntheticMp4.videoOnly.base64,"base64"), metadata = validateMp4Structure(bytes,{filename:"source.mp4",mime:"video/mp4"});
  let preparation!: jobs.WholeVideoJobPreparation, close!: () => void, closed = false;
  const invocation = Object.freeze({}), receipt = Object.freeze({}), original = new Promise<any>(resolve => { close = () => { closed = true; resolve(receipt); }; });
  const result = Object.freeze({ normalized: Buffer.from(bytes), thumbnail: Buffer.from(thumbnail), sourceSha256:sha(bytes), normalizedSha256:sha(bytes), thumbnailSha256:sha(thumbnail),
    width:metadata.width,height:metadata.height,durationSeconds:metadata.durationSeconds,thumbnailWidth:2,thumbnailHeight:2,
    resourceAcceptance:"OBSERVED_LIMITS_VERIFIED" as const,observedPeakRssBytes:1048576,scratchReservationBytes:8192 });
  let observed = false;
  const job = { prepare: jest.fn((_bytes, options) => { preparation=options; return invocation; }), observeOriginal:jest.fn(() => {observed=true;return original;}),
    run:jest.fn(async()=>{ expect(observed).toBe(true); await preparation.admitWorkerBroker(); await preparation.admitWorker();
      const kinds=["TIME_VERSION","FFMPEG_VERSION","FFPROBE_VERSION","SOURCE_PROBE","SOURCE_DECODE","NORMALIZE","OUTPUT_PROBE","OUTPUT_DECODE","THUMBNAIL","THUMBNAIL_DECODE"];
      for(let sequence=0;sequence<10;sequence++) {const ticket=Object.freeze({}) as any,request=Object.freeze({kind:kinds[sequence],sequence,nonce:"a".repeat(64)}) as any;
        await preparation.admitNativeBroker(ticket,request,preparation.deadline);await preparation.admitNativeCommand(ticket,request,preparation.deadline);
        if(mode==="failure"&&sequence===4)throw Error("NATIVE_FAILED");}
      if(mode!=="held")close();return result;}), retire:jest.fn(), hasUnsettled:()=>!closed,
    inspectClosure:jest.fn((h,r)=>{if(h!==invocation||r!==receipt||!closed)throw Error("FOREIGN");return "OWNED_JOB_CLOSED" as const;}),
    inspectResult:jest.fn((h,r,value)=>{if(h!==invocation||r!==receipt||value!==result||!closed)throw Error("FOREIGN");return {sourceSha256:result.sourceSha256,normalizedSha256:result.normalizedSha256,thumbnailSha256:result.thumbnailSha256,observedPeakRssBytes:1048576,scratchReservationBytes:8192};}) };
  jest.spyOn(jobs,"createWholeVideoJob").mockReturnValue(job as any);
  const processor=new ControlledVideoProcessor({} as any),owner={},controller=new AbortController(),gates:proof.VideoProcessingGate[]=[];
  const source:AttachmentStoredObject={locator:{attachmentId:randomUUID(),attemptId:randomUUID(),objectId:randomUUID(),kind:"source"},sizeBytes:bytes.length,sha256:sha(bytes),version:'"source"'};
  const scope=proof.createVideoProcessingObservationScope({owner,source,processor,deadline:performance.now()+10000,signal:controller.signal,admit:async()=>{},admitNative:async gate=>{gates.push(gate);return fresh(gate);}});
  return {bytes,source,scope,owner,controller,processor,job,close,gates};
}
async function read(f:ReturnType<typeof fixture>, slot:proof.ProcessingReadSlot, object:AttachmentStoredObject,body?:Readable) {
  const observation=await proof.admitProcessingRead(f.scope.readTicket(slot),slot==="SOURCE_GET"?"GET":"HEAD",object.locator);
  proof.startProcessingRead(observation);proof.processingReadResponse(observation,body);proof.validateProcessingRead(observation,object);
  if(body){body.resume();await new Promise<void>(resolve=>body.closed?resolve():body.once("close",resolve));}
}
async function source(f:ReturnType<typeof fixture>){f.scope.activate();await read(f,"SOURCE_PREFLIGHT_HEAD",f.source);await read(f,"SOURCE_GET",f.source,Readable.from([f.bytes]));}
async function put(f:ReturnType<typeof fixture>,kind:"normalized"|"thumbnail",bytes:Buffer,attemptId:string){
  const locator={...f.source.locator,objectId:randomUUID(),attemptId,kind},authority=createPutSupervisionAuthority(locator),stored={locator,sizeBytes:bytes.length,sha256:sha(bytes),version:'"'+kind+'"'};
  const claim:AttachmentPutClaim={attachmentId:locator.attachmentId,objectId:locator.objectId,claimId:randomUUID(),attachmentVersion:1,leaseOwner:randomUUID(),objectVersion:1,supervisionId:authority.handle.id,manifest:{locator,sizeBytes:bytes.length,sha256:sha(bytes)}};
  authority.start();authority.recordReceipt(stored);authority.settle();const closure=await createPutLocalClosure(claim,authority.handle,async()=>{});
  if(kind==="thumbnail")f.scope.bindThumbnail(claim,authority.handle,closure);else f.scope.bindNormalized(claim,authority.handle,closure);return stored;
}

it("exports a genuine VIDEO observation scope without allowing an ordinary or callback-shaped processor", () => {
  const create = (proof as any).createVideoProcessingObservationScope;
  expect(typeof create).toBe("function");
  const options = { owner: {}, source: { locator: { attachmentId: randomUUID(), attemptId: randomUUID(), objectId: randomUUID(), kind: "source" },
    sizeBytes: 1, sha256: "a".repeat(64), version: '"original"' }, deadline: performance.now() + 1000,
    signal: new AbortController().signal, admit: async () => {}, processor: { process: async () => ({}) }, admitNative: async () => performance.now() + 500 };
  expect(() => create(options)).toThrow();
});
it("requires original source reads, all22 fresh gates, actual adapter closure, two exact PUTs, five observations and moderation ALLOW",async()=>{
  const f=fixture();const fake=jest.fn();Object.defineProperty(f.processor,"runObserved",{value:fake});
  await source(f);const result=await f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"});expect(fake).not.toHaveBeenCalled();expect(f.gates).toHaveLength(22);
  expect(f.gates.slice(0,2).map(g=>g.phase)).toEqual(["WORKER_BROKER","WORKER"]);
  for(let sequence=0;sequence<10;sequence++){const a=f.gates[2+sequence*2],b=f.gates[3+sequence*2];expect(a.ticket).toBe(b.ticket);expect(a.request).toBe(b.request);expect(a.request!.sequence).toBe(sequence);}
  const attempt=randomUUID(),normal=await put(f,"normalized",result.normalized,attempt),thumb=await put(f,"thumbnail",result.thumbnail,attempt);
  await f.scope.observeModeration(async()=>"ALLOW");await read(f,"SOURCE_PUBLICATION_HEAD",f.source);await read(f,"NORMALIZED_PUBLICATION_HEAD",normal);await read(f,"THUMBNAIL_PUBLICATION_HEAD",thumb);
  const quiet=await f.scope.sealSuccess(async()=>{});expect(proof.verifyProcessingQuiescence(quiet,f.scope,f.owner,"SUCCESS")).toBe(true);f.scope.release();
});
it("foreground native failure retains original scope ownership until actual job closure",async()=>{
  const f=fixture("failure");await source(f);await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow("NATIVE_FAILED");
  expect(f.scope.hasUnsettled).toBe(true);let settled=false;const quiet=f.scope.seal(async()=>{}).then(value=>{settled=true;return value;});await tick();expect(settled).toBe(false);
  f.close();await tick();f.scope.retryNativeRetirement();const receipt=await quiet;expect(proof.verifyProcessingQuiescence(receipt,f.scope,f.owner,"RETIREMENT")).toBe(true);expect(f.gates).toHaveLength(12);f.scope.release();
});
it.each(["WORKER_BROKER","WORKER","NATIVE_BROKER","NATIVE_COMMAND"])("denial at fresh %s stops progress while original closure remains required",async phase=>{
  const f=fixture("success",async gate=>{if(gate.phase===phase)throw Error("REVOKED");return gate.deadline;});await source(f);
  await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow("REVOKED");expect(f.scope.hasUnsettled).toBe(true);
  const quiet=f.scope.seal(async()=>{});f.close();await tick();f.scope.retryNativeRetirement();await quiet;f.scope.release();
});
it.each(Array.from({length:22},(_,index)=>index))("revocation at original gate %i prevents every later gate without fabricating quiet",async denied=>{
  let checked=0;const f=fixture("success",async gate=>{if(checked++===denied)throw Error("REVOKED_AT_GATE");return gate.deadline;});await source(f);
  await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow("REVOKED_AT_GATE");
  expect(f.gates).toHaveLength(denied+1);expect(f.scope.hasUnsettled).toBe(true);
  let closed=false;const quiet=f.scope.seal(async()=>{}).then(receipt=>{closed=true;return receipt;});await tick();expect(closed).toBe(false);
  f.close();await tick();f.scope.retryNativeRetirement();await quiet;f.scope.release();
});
it.each(["extended","string","expired"])("rejects a %s admission deadline before allowing the worker to advance",async mode=>{
  const f=fixture("success",async gate=>mode==="extended"?gate.deadline+1:mode==="expired"?performance.now()-1:(String(gate.deadline) as any));await source(f);
  await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow();expect(f.gates).toHaveLength(1);
  const quiet=f.scope.seal(async()=>{});f.close();await tick();f.scope.retryNativeRetirement();await quiet;f.scope.release();
});
it("requires actual SOURCE_GET body closure and matching source hash before preparing the original processor",async()=>{
  const f=fixture();f.scope.activate();await read(f,"SOURCE_PREFLIGHT_HEAD",f.source);
  const body=new Readable({read(){}}),observation=await proof.admitProcessingRead(f.scope.readTicket("SOURCE_GET"),"GET",f.source.locator);
  proof.startProcessingRead(observation);proof.processingReadResponse(observation,body);proof.validateProcessingRead(observation,f.source);
  await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow();expect(f.job.prepare).not.toHaveBeenCalled();
  const quiet=f.scope.seal(async()=>{});body.destroy();await quiet;f.scope.release();
});
it("requires actual SOURCE_GET EOF rather than a destroyed body plus separately supplied matching bytes",async()=>{
  const f=fixture();f.scope.activate();await read(f,"SOURCE_PREFLIGHT_HEAD",f.source);
  const body=new Readable({read(){}}),observation=await proof.admitProcessingRead(f.scope.readTicket("SOURCE_GET"),"GET",f.source.locator);
  proof.startProcessingRead(observation);proof.processingReadResponse(observation,body);proof.validateProcessingRead(observation,f.source);body.destroy();await tick();
  await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow();expect(f.job.prepare).not.toHaveBeenCalled();
  const quiet=await f.scope.seal(async()=>{});expect(proof.verifyProcessingQuiescence(quiet,f.scope,f.owner,"RETIREMENT")).toBe(true);f.scope.release();
});
it("waits for actual source close after genuine EOF before preparing the VIDEO adapter",async()=>{
  const f=fixture();f.scope.activate();await read(f,"SOURCE_PREFLIGHT_HEAD",f.source);
  const body=new Readable({autoDestroy:false,read(){this.push(f.bytes);this.push(null);}}),observation=await proof.admitProcessingRead(f.scope.readTicket("SOURCE_GET"),"GET",f.source.locator);
  proof.startProcessingRead(observation);proof.processingReadResponse(observation,body);proof.validateProcessingRead(observation,f.source);body.resume();await new Promise<void>(resolve=>body.once("end",resolve));
  await expect(f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"})).rejects.toThrow();expect(f.job.prepare).not.toHaveBeenCalled();
  const quiet=f.scope.seal(async()=>{});body.destroy();await quiet;f.scope.release();
});
it("retains a late moderation callback after native success and cancellation until actual settlement",async()=>{
  const f=fixture();await source(f);await f.scope.runVideo(f.bytes,{filename:"source.mp4",mime:"video/mp4"});
  let release!:()=>void;const pending=new Promise<"ALLOW">(resolve=>{release=()=>resolve("ALLOW");});const moderation=f.scope.observeModeration(()=>pending);
  await tick();f.controller.abort();let settled=false;const quiet=f.scope.seal(async()=>{}).then(receipt=>{settled=true;return receipt;});await tick();expect(settled).toBe(false);
  release();await moderation;const receipt=await quiet;expect(proof.verifyProcessingQuiescence(receipt,f.scope,f.owner,"RETIREMENT")).toBe(true);expect(proof.verifyProcessingQuiescence(receipt,f.scope,f.owner,"SUCCESS")).toBe(false);f.scope.release();
});
