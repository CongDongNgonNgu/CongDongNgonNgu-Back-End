'use strict';
// Parse private configuration after safe Node startup; never execute an env file.
const fs=require('node:fs'),path=require('node:path');
const {parseEnv}=require('node:util');
const {validatedVpsTestTarget}=require('../phase30-sql-target.cjs');
const ALLOWED=new Set([
  'NODE_ENV','PORT','PUBLIC_APP_URL','CORS_ALLOWED_ORIGINS','DATABASE_URL',
  'JWT_ACCESS_SECRET','JWT_REFRESH_SECRET','AUTH_PERSISTENCE',
  'AUTH_ACCESS_TTL_SECONDS','AUTH_REFRESH_TTL_SECONDS',
  'STORAGE_PROVIDER','STORAGE_API_URL','STORAGE_BUCKET',
  'STORAGE_ACCESS_KEY_ID','STORAGE_SECRET_ACCESS_KEY',
  'ATTACHMENTS_ENABLED','ATTACHMENTS_IMAGE_ENABLED',
  'ATTACHMENTS_VIDEO_ENABLED','ATTACHMENTS_TEXT_ENABLED',
]);
function demand(value){if(!value)throw Error('PRIVATE_TEST_CONFIG_REJECTED');}
function selectValues(input){
  demand(input&&typeof input==='object'&&!Array.isArray(input));
  const selected=Object.create(null);
  for(const [key,value] of Object.entries(input)){
    // Read the shared .env as data. Forward no unrelated integration/startup keys.
    if(!ALLOWED.has(key))continue;
    demand(typeof value==='string'&&!value.includes('\0'));
    selected[key]=value;
  }
  // Fixed TEST projection in memory; never edit the source .env or shared secrets.
  selected.NODE_ENV='test';selected.PORT='4321';
  selected.PUBLIC_APP_URL='https://congdongngonngu.vn';
  selected.CORS_ALLOWED_ORIGINS=selected.PUBLIC_APP_URL;
  validatedVpsTestTarget(selected.DATABASE_URL);
  return selected;
}
function readPrivate(file){
  demand(typeof process.getuid==='function');
  const target=path.resolve(file);
  demand(fs.realpathSync(target)===target);
  const fd=fs.openSync(target,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const s=fs.fstatSync(fd);
    demand(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o777)===0o600&&s.nlink===1&&s.size>0&&s.size<=65536);
    const buffer=Buffer.alloc(65537),bytes=fs.readSync(fd,buffer,0,buffer.length,0);
    demand(bytes===s.size&&bytes<=65536);
    const after=fs.fstatSync(fd);
    demand(after.size===s.size&&after.mtimeMs===s.mtimeMs&&after.ctimeMs===s.ctimeMs&&after.nlink===1);
    return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytes));
  }finally{fs.closeSync(fd);}
}
function validateFile(file,stage,sha){
  demand(/^[a-f0-9]{40}$/.test(sha)&&fs.realpathSync(stage)===stage);
  demand(fs.readFileSync(path.join(stage,'.source-sha'),'utf8').trim()===sha);
  const values=selectValues(parseEnv(readPrivate(file)));
  const {validateEnvironment}=require(path.join(stage,'dist/config/env.validation.js'));
  const v=validateEnvironment(values);
  const {isCanonicalAttachmentR2Target}=require(path.join(stage,'dist/attachments/storage/canonical-r2-target.js'));
  demand(v.PUBLIC_APP_URL==='https://congdongngonngu.vn');
  demand(v.CORS_ALLOWED_ORIGINS.length===1&&v.CORS_ALLOWED_ORIGINS[0]===v.PUBLIC_APP_URL);
  demand(v.STORAGE_PROVIDER==='r2'&&isCanonicalAttachmentR2Target(new URL(v.STORAGE_API_URL),v.STORAGE_BUCKET));
  demand(v.ATTACHMENTS.enabled&&(v.ATTACHMENTS.image||v.ATTACHMENTS.video||v.ATTACHMENTS.text));
  const databaseTarget=new URL(values.DATABASE_URL).hostname.startsWith('ep-summer-bread-aoiy2u7t')?'VPS_EXISTING_TEST':'RENDER_TEST';
  return {values,formats:v.ATTACHMENTS,identityStore:v.AUTH_PERSISTENCE,databaseTarget};
}
module.exports={selectValues,validateFile};
if(require.main===module)(async()=>{
    const [mode,file,rawStage,sha,...extra]=process.argv.slice(2);
    demand(!extra.length&&['check','gate','run'].includes(mode)&&process.versions.node==='24.18.1');
    const stage=path.resolve(rawStage);
    const result=validateFile(file,stage,sha);
    if(mode==='check'){
      console.log(JSON.stringify({privateTestConfig:'VALID',formats:result.formats,identityStore:result.identityStore,databaseTarget:result.databaseTarget}));
    }else{
      const invocation=process.env.INVOCATION_ID;
      if(mode==='run')demand(typeof invocation==='string'&&/^[a-f0-9]{32}$/.test(invocation));
      for(const key of Object.keys(process.env))delete process.env[key];
      Object.assign(process.env,result.values,{
        PATH:'/usr/bin:/bin',LANG:'C',HOME:'/nonexistent',
        TMPDIR:path.join(stage,'tmp'),TMP:path.join(stage,'tmp'),TEMP:path.join(stage,'tmp'),
        PHASE30_TEST_RUNTIME:'vps',PHASE30_TEST_ARTIFACT_SHA:sha,
      });
      if(mode==='run')process.env.INVOCATION_ID=invocation;
      process.chdir(stage);
      // Nest's default dotenv loader must have no file to merge into this env.
      demand(!fs.readdirSync(stage).some(name=>name.toLowerCase().startsWith('.env')));
      // Gate the very same in-memory connection used by the application. A later
      // edit of the shared .env cannot switch databases between gate and startup.
      await require(path.join(stage,'scripts/deploy/check-migrations.cjs')).checkMigrations();
      if(mode==='run'){
        // Derived only after the original private config and migration gate pass.
        // Neither the shared file nor inherited env can choose this deadline.
        process.env.AUTH_ACCESS_TTL_SECONDS=String(Math.min(Number(result.values.AUTH_ACCESS_TTL_SECONDS??900),600));
        process.env.PHASE30_TEST_SESSION_DEADLINE_MS=String(Date.now()+600000);
        require(path.join(stage,'dist/main.js'));
      }
    }
})().catch(()=>{
    console.error('PRIVATE_TEST_CONFIG=REJECTED');
    process.exitCode=1;
});
