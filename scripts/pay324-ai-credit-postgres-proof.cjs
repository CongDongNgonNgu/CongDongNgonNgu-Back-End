'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { PostgresAiPurchasedCreditRepository } = require('../dist/ai/ai.purchased-credit.repository.js');
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PURCHASE = '33333333-3333-4333-8333-333333333333';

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
    await pool.query(fs.readFileSync(path.join(__dirname, '../database/candidates/pay324_ai_credit.sql'), 'utf8'));
    await pool.query(
      "INSERT INTO ai_credit_verified_purchases (id,user_id,provider_code,provider_reference,amount_minor,currency,tokens,settled_at) VALUES ($1,$2,'payos','test-link-001',10000,'VND',1000,now())",
      [PURCHASE, OWNER],
    );
    const repo = new PostgresAiPurchasedCreditRepository(pool);
    await assert.rejects(repo.grantVerifiedPurchase(OTHER, PURCHASE), { code: 'CREDIT_CONFLICT' });
    const grants = await Promise.all(Array.from({ length: 6 }, () => repo.grantVerifiedPurchase(OWNER, PURCHASE)));
    assert.ok(grants.every(value => value.available === 1000n && value.granted === 1000n));
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM ai_credit_grants')).rows[0].n, 1);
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
