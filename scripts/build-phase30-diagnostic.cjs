'use strict';
// Explicit final TEST build. Reuse the reviewed packagers; no runtime downloads.
async function buildDiagnostic(sourceSha) {
 if(typeof sourceSha!=='string'||!(/^[a-f0-9]{40}$/).test(sourceSha)||process.platform!=='linux'||process.arch!=='x64'||process.execArgv.length!==0||['NODE_OPTIONS','NODE_PATH','LD_PRELOAD','LD_LIBRARY_PATH'].some(k=>Object.hasOwn(process.env,k)))throw Error('DIAGNOSTIC_BUILD_INPUT');
 const {buildProcessors}=require('./build-phase30-processors.cjs');
 const {packageBroker}=require('./package-phase30-native-broker.cjs');
 const {packageWorker}=require('./package-phase30-worker-custodian.cjs');
 const {exportResources}=require('./export-phase30-diagnostic-resources.cjs');
 // This initial compile clears dist. Everything below must survive into deployment.
 await buildProcessors(['--download']);
 for(const kind of ['TIME_VERSION','FFMPEG_VERSION','FFPROBE_VERSION','SOURCE_PROBE','SOURCE_DECODE','NORMALIZE_VIDEO','NORMALIZE_AUDIO','OUTPUT_PROBE','OUTPUT_DECODE','THUMBNAIL','THUMBNAIL_DECODE'])await packageBroker({kind});
 await packageWorker();
 return exportResources(sourceSha);
}
module.exports={buildDiagnostic};
if(require.main===module){
 const args=process.argv.slice(2);
 Promise.resolve().then(()=>{if(args.length!==1)throw Error('DIAGNOSTIC_BUILD_ARGUMENTS');return buildDiagnostic(args[0]);}).then(result=>console.log(JSON.stringify({kind:'DIAGNOSTIC_BUILD',...result})),()=>{console.error('DIAGNOSTIC_BUILD_FAILED');process.exitCode=1;});
}
