const {test}=require('node:test');const assert=require('node:assert/strict');
const {validatedTestTarget}=require('./phase30-sql-target.cjs');
const {validatedVpsTestTarget}=require('./phase30-sql-target.cjs');
const remote='postgresql://synthetic:synthetic@ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb';
test('accepts the exact approved TLS TEST identity without emitting credentials',()=>{const r=validatedTestTarget(remote+'?sslmode=require&channel_binding=require');assert.equal(r.direct.hostname,'ep-crimson-grass-azmsfir8.c-3.ap-southeast-1.aws.neon.tech');assert.equal(r.local,false);});
test('rejects query overrides of provider host/database/schema',()=>{for(const q of ['host=other.invalid','dbname=production','database=production','user=another','options=-csearch_path=public'])assert.throws(()=>validatedTestTarget(remote+'?sslmode=require&'+q));});
test('rejects duplicate TLS and channel-binding query keys before pg parsing',()=>{for(const q of ['sslmode=require&sslmode=disable','sslmode=disable&sslmode=require','sslmode=require&channel_binding=require&channel_binding=prefer'])assert.throws(()=>validatedTestTarget(remote+'?'+q));});
test('rejects unapproved endpoint, database, transport, port and TLS modes',()=>{for(const raw of [remote.replace('ep-crimson','other'),remote.replace('/neondb','/production'),remote.replace('postgresql:','https:'),remote.replace('/neondb',':6543/neondb')+'?sslmode=require',remote+'?sslmode=disable',remote+'?sslmode=no-verify',remote+'?sslmode=require#fragment'])assert.throws(()=>validatedTestTarget(raw));});
test('permits only the exact isolated CI database on loopback',()=>{assert.equal(validatedTestTarget('postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci').local,true);assert.throws(()=>validatedTestTarget('postgresql://postgres@localhost:5432/production'));});

const vps='postgresql://synthetic:synthetic@ep-summer-bread-aoiy2u7t-pooler.c-2.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
test('VPS TEST target is explicit and does not expand the original Render/CI guard',()=>{
 assert.throws(()=>validatedTestTarget(vps));
 const r=validatedVpsTestTarget(vps);assert.equal(r.local,false);assert.equal(r.direct.hostname,'ep-summer-bread-aoiy2u7t.c-2.ap-southeast-1.aws.neon.tech');
 assert.equal(validatedVpsTestTarget(vps.replace('-pooler.','.')).original.hostname,r.direct.hostname);
 assert.equal(validatedVpsTestTarget(remote+'?sslmode=require').local,false);
});
test('VPS selection retains exact endpoint, database, TLS and connection-option checks',()=>{
 for(const raw of [vps.replace('aoiy2u7t','another'),vps.replace('c-2.','c-3.'),vps.replace('/neondb','/other'),vps.replace('sslmode=require','sslmode=disable'),vps+'&sslmode=disable',vps+'&host=other',vps+'&options=-csearch_path=public','postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci'])assert.throws(()=>validatedVpsTestTarget(raw));
});
