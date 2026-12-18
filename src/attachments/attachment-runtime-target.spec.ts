import {validateAttachmentRuntimeTarget} from './attachment-runtime-target';

const database='postgresql://synthetic:synthetic@ep-summer-bread-aoiy2u7t-pooler.c-2.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
const identity=()=>({NODE_ENV:'test',PORT:'4321',PHASE30_TEST_RUNTIME:'vps',PHASE30_TEST_ARTIFACT_SHA:'a'.repeat(40),INVOCATION_ID:'b'.repeat(32)});
describe('closed attachment runtime target mapping',()=>{
 it('accepts the owner-approved database only for the explicit isolated TEST identity',()=>{
  expect(validateAttachmentRuntimeTarget(database,identity()).local).toBe(false);
 });
 it.each([
  {},{NODE_ENV:'production'},{NODE_ENV:'test',RENDER_SERVICE_ID:'srv-dahnerh594qs73fp3420'},
 ])('keeps ordinary and Render startup outside the VPS target: %j',env=>{
  expect(()=>validateAttachmentRuntimeTarget(database,env)).toThrow();
 });
 it.each([{NODE_ENV:'production'},{PORT:'3201'},{PHASE30_TEST_RUNTIME:undefined},{INVOCATION_ID:undefined},{PHASE30_TEST_ARTIFACT_SHA:'wrong'},{RENDER_GIT_BRANCH:'dev'}])('rejects mixed or incomplete isolated identity %j',patch=>{
  expect(()=>validateAttachmentRuntimeTarget(database,{...identity(),...patch})).toThrow();
 });
});
