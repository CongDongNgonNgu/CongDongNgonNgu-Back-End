'use strict';
// Explicit FINAL build assembly only: never compiler/download/runtime approval.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'..'),DIST=path.join(ROOT,'dist'),ATTACH=path.join(DIST,'attachments');
async function originalPin(file,maximum,collect=false){
 const h=await fs.open(file,require('node:fs').constants.O_RDONLY|require('node:fs').constants.O_NOFOLLOW|require('node:fs').constants.O_NONBLOCK);
 try{
  const before=await h.stat({bigint:true});if(!before.isFile()||before.size<1n||before.size>BigInt(maximum))throw Error('RESOURCE_EXPORT_FILE');
  const digest=crypto.createHash('sha256'),buffer=Buffer.alloc(65536),chunks=[];let at=0;
  while(at<Number(before.size)){const {bytesRead}=await h.read(buffer,0,Math.min(buffer.length,Number(before.size)-at),at);if(!bytesRead)throw Error('RESOURCE_EXPORT_EOF');digest.update(buffer.subarray(0,bytesRead));if(collect)chunks.push(Buffer.from(buffer.subarray(0,bytesRead)));at+=bytesRead;}
  const extra=await h.read(buffer,0,1,at),after=await h.stat({bigint:true});if(extra.bytesRead||['dev','ino','size','mtimeNs','ctimeNs'].some(k=>before[k]!==after[k]))throw Error('RESOURCE_EXPORT_CHANGED');
  return {bytes:at,sha256:digest.digest('hex'),...(collect?{contents:Buffer.concat(chunks)}:{})};
 }finally{await h.close();}
}
async function exportResources(sourceSha){
 if(typeof sourceSha!=='string'||!/^[a-f0-9]{40}$/.test(sourceSha)||process.platform!=='linux'||process.arch!=='x64')throw Error('RESOURCE_EXPORT_INPUT');
 const api=require(path.join(ATTACH,'test-admission/processor-resource-descriptor.js'));
 const processors=path.join(ATTACH,'processors'),graph={},nativeBrokers={};
 for(const name of api.RESOURCE_GRAPH)graph[name]=await originalPin(path.join(ATTACH,name),1048576);
 const {verifyPackage}=require('./package-phase30-native-broker.cjs'),{verifyWorkerPackage}=require('./package-phase30-worker-custodian.cjs');
 const kinds={timeBrokerSha256:'TIME_VERSION',ffmpegVersionBrokerSha256:'FFMPEG_VERSION',ffprobeVersionBrokerSha256:'FFPROBE_VERSION',sourceProbeBrokerSha256:'SOURCE_PROBE',sourceDecodeBrokerSha256:'SOURCE_DECODE',normalizeBrokerSha256:'NORMALIZE_VIDEO',normalizeAudioBrokerSha256:'NORMALIZE_AUDIO',outputProbeBrokerSha256:'OUTPUT_PROBE',outputDecodeBrokerSha256:'OUTPUT_DECODE',thumbnailBrokerSha256:'THUMBNAIL',thumbnailDecodeBrokerSha256:'THUMBNAIL_DECODE'};
 for(const [field,name]of Object.entries(api.RESOURCE_BROKERS)){
  const manifest=JSON.parse((await originalPin(path.join(processors,name+'-manifest.json'),16384,true)).contents.toString('utf8'));
  const observed=await verifyPackage(processors,manifest.binary.sha256,kinds[field]);nativeBrokers[field]=await originalPin(observed.binaryPath,1048576);
 }
 const workerRoot=path.join(processors,'worker'),workerManifest=JSON.parse((await originalPin(path.join(workerRoot,'worker-manifest.json'),16384,true)).contents.toString('utf8'));
 const worker=await verifyWorkerPackage(workerRoot,workerManifest.binary.sha256);
 const lock=await originalPin(path.join(ROOT,'package-lock.json'),16*1024*1024,true);
 const lockData=JSON.parse(lock.contents.toString('utf8'));
 if(lockData.packages?.['node_modules/sharp']?.version!=='0.35.5')throw Error('RESOURCE_EXPORT_SHARP');
 const descriptor={format:1,sourceSha,node:await originalPin(process.execPath,128*1024*1024),image:{entry:api.RESOURCE_IMAGE,sharpVersion:'0.35.5',lockSha256:lock.sha256,file:await originalPin(path.join(ATTACH,api.RESOURCE_IMAGE),1048576)},graph,workerBroker:await originalPin(worker.binaryPath,1048576),nativeBrokers,distributions:api.RESOURCE_DISTRIBUTIONS};
 const bytes=Buffer.from(JSON.stringify(descriptor)+'\n'),sha=crypto.createHash('sha256').update(bytes).digest('hex');api.parseProcessorResourceDescriptor(bytes,sha,sourceSha);
 const directory=path.join(DIST,'processors/phase30-diagnostic');await fs.mkdir(directory,{recursive:true,mode:0o755});
 const file=await fs.open(path.join(directory,'resources.json'),'wx',0o444);try{await file.writeFile(bytes);}finally{await file.close();}
 return Object.freeze({sourceSha,descriptorSha256:sha,approval:'REQUIRES_INDEPENDENT_OPERATOR_APPROVAL'});
}
module.exports={exportResources};
if(require.main===module){if(process.argv.length!==3)throw Error('RESOURCE_EXPORT_ARGUMENTS');exportResources(process.argv[2]).then(result=>console.log(JSON.stringify(result)),()=>{console.error('RESOURCE_EXPORT_REJECTED');process.exitCode=1;});}
