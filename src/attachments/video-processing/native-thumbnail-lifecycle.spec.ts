import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import * as probe from "./probe";
import * as native from "./native-source-observer";
import * as image from "../validation/image";
import * as stripping from "../processing/strip-image-metadata";
import { createSourceProbeObserver } from "./native-source-observer";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { validateMp4Structure } from "../video/mp4";
// Synthetic file/child boundaries exercise the real observer state machine;
// these are deadline regressions, not native execution or custody acceptance.
const files = require("node:fs/promises") as typeof import("node:fs/promises");
const processes = require("node:child_process") as typeof import("node:child_process");
const originalUid = Object.getOwnPropertyDescriptor(process, "getuid"), originalGid = Object.getOwnPropertyDescriptor(process, "getgid");

jest.mock("./native-identity", () => {
  const sha = (text: string) => require("node:crypto").createHash("sha256").update(text).digest("hex");
  return { MINIMAL_NATIVE: { ffprobe: { bytes: 1, sha256: sha("p") }, ffmpeg: { bytes: 1, sha256: sha("p") } }, assertMinimalNativeHost: () => {}, assertMinimalNativeManifest: () => {} };
});
jest.mock("./native-distribution", () => ({ MINIMAL_NATIVE_DISTRIBUTION: [] }));
jest.mock("./native-time", () => ({
  NATIVE_TIME: { bytes: 1, sha256: require("node:crypto").createHash("sha256").update("t").digest("hex") },
  NATIVE_TIME_DISTRIBUTION: [], assertNativeTimeHost: () => {}, assertNativeTimeManifest: () => {},
}));

afterEach(() => {
  jest.restoreAllMocks(); jest.useRealTimers();
  for (const [key, descriptor] of [["getuid", originalUid], ["getgid", originalGid]] as const) {
    if (descriptor) Object.defineProperty(process, key, descriptor); else delete (process as any)[key];
  }
});


function jpeg(width = 2): Buffer {
  const segment = (marker: number, data: Buffer) => { const h=Buffer.from([255,marker,0,0]);h.writeUInt16BE(data.length+2,2);return Buffer.concat([h,data]); };
  const sof=Buffer.from([8,0,2,0,0,1,1,17,0]);sof.writeUInt16BE(width,3);const huff=Buffer.from([0,1,...Array<number>(15).fill(0),0]);
  return Buffer.concat([Buffer.from([255,216]),segment(254,Buffer.from("PRIVATE")),segment(219,Buffer.from([0,...Array<number>(64).fill(1)])),segment(196,huff),segment(196,Buffer.from([16,...huff.subarray(1)])),segment(192,sof),segment(218,Buffer.from([1,1,0,0,63,0])),Buffer.from([63,255,217])]);
}
// Real observer transitions over explicitly synthetic original I/O; never Linux/native proof.
it.each(["private-copy","edge","cap","framing","poststrip-metadata","native-expired","abort","retire"])("keeps thumbnail artifact authority closed through %s", async mode => {
  jest.useFakeTimers({ doNotFake: ["setImmediate", "nextTick", "queueMicrotask"] });
  Object.defineProperty(process,"getuid",{configurable:true,value:()=>1000});Object.defineProperty(process,"getgid",{configurable:true,value:()=>1000});
  const bytes=Buffer.from(syntheticMp4.videoOnly.base64,"base64"),sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex"),metadata=validateMp4Structure(bytes,{filename:"source.mp4",mime:"video/mp4"});
  const broker=Buffer.alloc(64);Buffer.from("7f454c460201","hex").copy(broker);broker.writeUInt16LE(3,16);broker.writeUInt16LE(62,18);
  const config={processorsDirectory:resolve("/owned/processors"),brokerDirectory:resolve("/owned/brokers"),brokerSha256:sha(broker)};
  let activeKind="NORMALIZE",input:Buffer=bytes;const seen:{kind:string;hash:string}[]=[];
  jest.spyOn(files,"open").mockImplementation((async(file:string)=>{const content=file.endsWith("manifest.json")?Buffer.from("{}"):file.endsWith("ffprobe")||file.endsWith("ffmpeg")?Buffer.from("p"):file.endsWith("time")?Buffer.from("t"):broker;let cursor=0;return {fd:42,stat:async()=>({isFile:()=>true,size:content.length,mode:0o555}),close:async()=>{},read:async(target:Buffer,offset:number,length:number,position:number|null)=>{const start=position??cursor,count=Math.min(length,Math.max(0,content.length-start));content.copy(target,offset,start,start+count);if(position===null)cursor+=count;return {bytesRead:count,buffer:target};}};})as any);
  jest.spyOn(probe,"inspectProbe").mockReturnValue({width:metadata.width,height:metadata.height,frameRate:metadata.frameRate,durationSeconds:metadata.durationSeconds});
  jest.spyOn(processes,"spawn").mockImplementation((()=>{
    const kind=activeKind,content=input,control=new PassThrough(),writer=new PassThrough(),received:Buffer[]=[];writer.on("data",chunk=>received.push(Buffer.from(chunk)));
    const child=Object.assign(new EventEmitter(),{stdio:Array.from({length:kind==="NORMALIZE"||kind==="THUMBNAIL"?14:13},()=>new PassThrough())});child.stdio[0]=control;child.stdio[10]=writer;
    const nonce="a".repeat(64),frame=(status:string,extra={})=>child.stdio[1].write(JSON.stringify({kind,sequence:0,nonce,status,...extra})+"\n");
    setImmediate(()=>{child.stdio[4].end(Buffer.from("p"));child.stdio[9].end(Buffer.from("t"));child.stdio[11].end(content);frame("CHALLENGE",{clockUs:1000000,guardUs:16000000,uid:1000,gid:1000,parentPid:process.pid});frame("SCRATCH",{nativeBytes:1,timeBytes:1,sourceBytes:content.length,outputCapBytes:kind==="NORMALIZE"?3145728:kind==="THUMBNAIL"?262144:0,metricCapBytes:kind==="NORMALIZE"?3145728:kind==="THUMBNAIL"?262144:4096});});
    control.on("data",()=>{seen.push({kind,hash:sha(Buffer.concat(received))});frame("STARTED");child.stdio[5].end(kind==="OUTPUT_PROBE"?Buffer.from("{}"):undefined);child.stdio[6].end();child.stdio[12].end(Buffer.from("PHASE30_RSS_KIB=1\n"));if(kind==="NORMALIZE")child.stdio[13].end(bytes);if(kind==="THUMBNAIL")child.stdio[13].end(mode==="cap"?Buffer.alloc(262145):mode==="framing"?Buffer.from("bad"):jpeg(mode==="edge"?322:2));frame("RESOURCES", {selfPeakBytes:1024,rootPeakBytes:2048,rootUserCpuMicros:100,rootSystemCpuMicros:50});frame("COMMAND_CLOSED",{commandOk:true,rootCode:0,rootSignal:0,rootResult:"EXITED",stdoutEof:true,stderrEof:true,records:1});child.stdio[1].end();child.stdio[2].end();control.end();setImmediate(()=>child.emit("close",0,null));});return child;
  })as any);
  const abort=new AbortController(),deadline=performance.now()+1000,options=()=>({signal:abort.signal,deadline,admitBroker:async()=>deadline,admitCommand:async()=>deadline-100});
  const run=async(observer:native.NativeSourceObserver)=>{const invocation=observer.prepare(options()),result=await observer.run(invocation),receipt=await observer.observeOriginal(invocation);expect(observer.inspectClosure(invocation,receipt)).toBe("COMMAND_CLOSED");return result;};
  const normalization=await run(native.createNormalizeObserver({processorsDirectory:config.processorsDirectory,brokerDirectory:config.brokerDirectory,normalizeBrokerSha256:config.brokerSha256,normalizeAudioBrokerSha256:config.brokerSha256,source:bytes,sourceSha256:sha(bytes)} as any)) as native.NativeNormalizeResult;
  expect(()=>native.createThumbnailObserver({...config,normalization})).toThrow();
  activeKind="OUTPUT_PROBE";await run(native.createOutputProbeObserver({...config,normalization}));
  expect(()=>native.createThumbnailObserver({...config,normalization})).toThrow();
  activeKind="OUTPUT_DECODE";await run(native.createOutputDecodeObserver({...config,normalization}));
  activeKind="THUMBNAIL";const observer=native.createThumbnailObserver({...config,normalization}),invocation=observer.prepare(options());
  expect(()=>native.createThumbnailObserver({...config,normalization})).toThrow();
  if(mode==="poststrip-metadata")jest.spyOn(stripping,"stripImageMetadata").mockImplementation(raw=>({bytes:Buffer.from(raw),orientation:1}));
  if(["native-expired","abort","retire"].includes(mode)){const original=image.validateImageStructure;jest.spyOn(image,"validateImageStructure").mockImplementation((...args)=>{const result=original(...args);if(mode==="native-expired")jest.spyOn(performance,"now").mockReturnValue(deadline-99);if(mode==="abort")abort.abort();if(mode==="retire")observer.retire(invocation);return result;});}
  const outcome=await observer.run(invocation).then(value=>({value,code:""}),error=>({value:undefined,code:error.message}));
  if(mode==="cap"){expect(outcome.value).toBeUndefined();expect(observer.state(invocation)).toBe("UNKNOWN");expect(observer.hasUnsettled(invocation)).toBe(true);return;}
  const receipt=await observer.observeOriginal(invocation);expect(observer.inspectClosure(invocation,receipt)).toBe("COMMAND_CLOSED");expect(observer.hasUnsettled(invocation)).toBe(false);
  if(mode!=="private-copy"){expect(outcome.value).toBeUndefined();if(mode==="native-expired")expect(outcome.code).toBe("PROCESSING_TIMEOUT");return;}
  const thumb=outcome.value!;expect(thumb.thumbnail.includes(Buffer.from("PRIVATE"))).toBe(false);expect(image.validateImageStructure(thumb.thumbnail,{filename:"t.jpg",mime:"image/jpeg"}).metadataBytes).toBe(0);
  expect(()=>native.createThumbnailDecodeObserver({...config,thumbnail:{...thumb}})).toThrow();
  thumb.thumbnail.fill(0);activeKind="THUMBNAIL_DECODE";input=stripping.stripImageMetadata(jpeg(),"jpeg").bytes;
  const decoded=await run(native.createThumbnailDecodeObserver({...config,thumbnail:thumb}));expect(decoded.sourceSha256).toBe(thumb.thumbnailSha256);expect(seen.at(-1)).toEqual({kind:"THUMBNAIL_DECODE",hash:thumb.thumbnailSha256});
  expect(()=>native.createThumbnailDecodeObserver({...config,thumbnail:thumb})).toThrow();
});
