'use strict';
const {test} = require('node:test'),assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {holdOriginalRead}=require('./original-read-barrier.cjs');
async function observe(install) {
  const port=new PassThrough(),events=[],output=[];
  const barrier=install(port);
  port.on('data',chunk=>{events.push('data');output.push(Buffer.from(chunk));});
  port.once('end',()=>events.push('end'));port.once('close',()=>events.push('close'));
  port.end(Buffer.from('original JPEG bytes'));
  port.resume(); // ChildProcess flush/observer consumption resumes the original readable.
  await new Promise(resolve=>setImmediate(resolve));
  const before=[...events];barrier.release();
  await new Promise(resolve=>setImmediate(resolve));
  return {before,events,bytes:Buffer.concat(output).toString(),pendingBytes:barrier.pendingBytes};
}
test('original pending read delivers data before original EOF and close',async()=>{
  const r=await observe(holdOriginalRead);
  assert.deepEqual(r.before,[]);
  assert.deepEqual(r.events,['data','end','close']);
  assert.equal(r.bytes,'original JPEG bytes');assert.ok(r.pendingBytes>0);
});
