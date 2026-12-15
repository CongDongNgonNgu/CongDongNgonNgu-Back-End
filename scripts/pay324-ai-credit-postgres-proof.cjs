'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { PostgresAiPurchasedCreditRepository } = require('../dist/ai/ai.purchased-credit.repository.js');
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PACK = '33333333-3333-4333-8333-333333333333';
const { AiPurchasedCreditCheckout } = require('../dist/ai/ai.purchased-credit.checkout.js');

async function main() {
  const raw = process.env.PAY324_AI_CREDIT_TEST_DATABASE_URL;
  const url = raw && new URL(raw);
  if (process.env.PAY324_AI_CREDIT_TEST_ONLY !== 'isolated-ci' || !url ||
      url.protocol !== 'postgresql:' || url.hostname !== 'localhost' ||
      url.pathname !== '/pay324_ai_credit_ci' || url.username !== 'postgres' ||
      url.password || url.search || url.hash || url.port !== '5432') {
    throw new Error('Refusing to run outside the explicitly isolated test database');
  }
  const pool = new Pool({ connectionString: raw, max: 8 });
  let restarted;
  try {
    const result = await pool.query("SELECT current_database() AS db, current_setting('server_version_num')::int AS version");
    assert.equal(result.rows[0].db, 'pay324_ai_credit_ci');
    assert.ok(result.rows[0].version >= 180000);
    const existing = await pool.query("SELECT to_regclass('public.users') AS users, to_regclass('public.ai_credit_accounts') AS accounts");
    assert.equal(existing.rows[0].users, null, 'Test database must be fresh');
    assert.equal(existing.rows[0].accounts, null);
    // Minimal identity fixture; this dedicated database is never used by the app.
    await pool.query('CREATE TABLE users (id uuid PRIMARY KEY)');
    await pool.query('INSERT INTO users (id) VALUES ($1), ($2)', [OWNER, OTHER]);
    await pool.query("CREATE TABLE membership_payment_attempts (id uuid PRIMARY KEY, provider_code varchar(32) NOT NULL, provider_reference varchar(200))");
    await pool.query("INSERT INTO membership_payment_attempts VALUES (gen_random_uuid(),'payos','membership-link')");
    const schemaClient=await pool.connect();
    try {
      await schemaClient.query('BEGIN');
      for (const file of ['pay324_ai_credit.sql','pay324_ai_credit_orders.sql']) {
        await schemaClient.query(fs.readFileSync(path.join(__dirname,'../database/candidates',file),'utf8'));
      }
      await schemaClient.query('COMMIT');
    } catch(error) { await schemaClient.query('ROLLBACK'); throw error; }
    finally { schemaClient.release(); }
    await pool.query("INSERT INTO ai_credit_packs(id,code,amount_minor,tokens,active) VALUES ($1,'TEST_PACK',10000,1000,true)",[PACK]);
    const repo=new PostgresAiPurchasedCreditRepository(pool);
    const orders=await Promise.all(Array.from({length:4},()=>repo.createOrder(OWNER,PACK,'a'.repeat(64))));
    const order=orders[0];
    assert.ok(orders.every(value=>value.id===order.id&&value.amountMinor===10000n&&value.tokens===1000n));
    assert.equal(await repo.getOrder(OTHER,order.id),null);
    await pool.query("UPDATE ai_credit_packs SET amount_minor=20000,tokens=2000 WHERE id=$1",[PACK]);
    assert.equal((await repo.getOrder(OWNER,order.id)).amountMinor,10000n);
    await assert.rejects(repo.bindVerifiedLink(OWNER,order.id,'membership-link'),{code:'23505'});
    await repo.bindVerifiedLink(OWNER,order.id,'test-link-001');
    await assert.rejects(pool.query("INSERT INTO membership_payment_attempts VALUES (gen_random_uuid(),'payos','test-link-001')"),{code:'23505'});
    const settledAt=new Date();
    const evidence={ownerId:OWNER,orderId:order.id,providerReference:'test-link-001',amountMinor:10000n,settledAt};
    await assert.rejects(repo.settleVerifiedOrder({...evidence,ownerId:OTHER}),{code:'CREDIT_CONFLICT'});
    await assert.rejects(repo.settleVerifiedOrder({...evidence,amountMinor:20000n}),{code:'CREDIT_CONFLICT'});
    let paid=9999n;
    const checkout=new AiPurchasedCreditCheckout(repo,{
      code:'payos',isAvailable:()=>true,
      inspectCheckout:async input=>{
        assert.equal(input.localAttemptReference,order.localAttemptReference);
        assert.equal(input.providerReference,'test-link-001');
        assert.equal(input.amountMinor,10000n);
        return {status:'PAID',amountMinor:10000n,amountPaidMinor:paid,amountRemainingMinor:10000n-paid,settledAt};
      },
    });
    await assert.rejects(checkout.reconcile(OWNER,order.id),{code:'CREDIT_CONFLICT'});
    paid=10000n;
    const grants=await Promise.all(Array.from({length:6},()=>checkout.reconcile(OWNER,order.id)));
    assert.ok(grants.every(value => value.available === 1000n && value.granted === 1000n));
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM ai_credit_grants')).rows[0].n, 1);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM ai_credit_verified_purchases')).rows[0].n, 1);
    assert.equal((await repo.getOrder(OWNER,order.id)).status,'PAID');
    console.log('PAY324_AI_ORDER_BINDING=PASS (synthetic provider; cross-product bound link claim)');
    const attempts = await Promise.allSettled([
      repo.reserve(OWNER, 'request-a', 700n), repo.reserve(OWNER, 'request-b', 700n),
    ]);
    assert.equal(attempts.filter(value => value.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(value => value.status === 'rejected').reason.code, 'CREDIT_INSUFFICIENT');
    const winner = attempts[0].status === 'fulfilled' ? 'request-a' : 'request-b';
    assert.deepEqual(await repo.getBalance(OWNER), { available: 300n, reserved: 700n, consumed: 0n, granted: 1000n });
    await assert.rejects(repo.settle(OWNER, winner, 701n), { code: 'CREDIT_INVALID' });
    // A new pool/repository verifies persisted state across a runtime restart boundary.
    await pool.end();
    restarted = new Pool({ connectionString: raw });
    const recovered = new PostgresAiPurchasedCreditRepository(restarted);
    assert.deepEqual(await recovered.getBalance(OWNER), { available: 300n, reserved: 700n, consumed: 0n, granted: 1000n });
    const finishes = await Promise.all([recovered.settle(OWNER, winner, 200n), recovered.settle(OWNER, winner, 200n)]);
    assert.ok(finishes.every(value => value.available === 800n && value.consumed === 200n && value.reserved === 0n));
    await assert.rejects(recovered.release(OWNER, winner), { code: 'CREDIT_CONFLICT' });
    await recovered.reserve(OWNER, 'request-c', 100n);
    await recovered.release(OWNER, 'request-c');
    await recovered.release(OWNER, 'request-c');
    assert.deepEqual(await recovered.getBalance(OWNER), { available: 800n, reserved: 0n, consumed: 200n, granted: 1000n });
    assert.deepEqual(await recovered.getBalance(OTHER), { available: 0n, reserved: 0n, consumed: 0n, granted: 0n });
    await assert.rejects(restarted.query("UPDATE ai_credit_accounts SET available = -1 WHERE user_id = $1", [OWNER]), { code: '23514' });
    console.log('PAY324_AI_CREDIT_POSTGRES_PROOF=PASS (synthetic fixture; no live provider or app checkout)');
  } finally {
    if (restarted) await restarted.end();
    else if (!pool.ended) await pool.end();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
