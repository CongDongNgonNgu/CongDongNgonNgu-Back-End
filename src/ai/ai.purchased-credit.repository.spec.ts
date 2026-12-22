import { describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { PostgresAiPurchasedCreditRepository } from './ai.purchased-credit.repository';

const OWNER = '11111111-1111-4111-8111-111111111111';
const PURCHASE = '22222222-2222-4222-8222-222222222222';

function fixture(purchase = true) {
  let account = { available: '0', reserved: '0', consumed: '0', granted: '0' };
  let grant: Record<string, unknown> | undefined;
  const requests = new Map<string, Record<string, unknown>>();
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM ai_credit_accounts')) return { rows: [account] };
    if (sql.includes('FROM ai_credit_verified_purchases')) return { rows: purchase ? [{ tokens: '1000' }] : [] };
    if (sql.includes('FROM ai_credit_grants')) return { rows: grant ? [grant] : [] };
    if (sql.includes('INSERT INTO ai_credit_grants')) grant = { user_id: params[1], tokens: params[2] };
    if (sql.includes('FROM ai_credit_requests')) {
      const row = requests.get(String(params[1]));
      return { rows: row ? [row] : [] };
    }
    if (sql.includes('INSERT INTO ai_credit_requests')) requests.set(String(params[1]), { status: 'RESERVED', reserved_tokens: params[2], actual_tokens: '0' });
    if (sql.includes('UPDATE ai_credit_requests')) requests.set(String(params[1]), { ...requests.get(String(params[1])), status: params[2], actual_tokens: params[3] });
    if (sql.includes('UPDATE ai_credit_accounts')) {
      account = { available: String(params[1]), reserved: String(params[2]), consumed: String(params[3]), granted: String(params[4]) };
      return { rows: [account] };
    }
    return { rows: [] };
  });
  const release = jest.fn();
  const repository = new PostgresAiPurchasedCreditRepository({ query, connect: async () => ({ query, release }) } as unknown as Pool);
  return { repository, query, release };
}

describe('Postgres purchased AI credit candidate', () => {
  it('locks the owner row and grants only stored owner-bound purchase facts once', async () => {
    const { repository, query } = fixture();
    expect(await repository.grantVerifiedPurchase(OWNER, PURCHASE)).toMatchObject({ available: 1000n });
    expect(await repository.grantVerifiedPurchase(OWNER, PURCHASE)).toMatchObject({ available: 1000n });
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO ai_credit_grants'))).toHaveLength(1);
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe('BEGIN');
    expect(statements.findIndex(sql => sql.includes('ai_credit_accounts WHERE user_id = $1::uuid FOR UPDATE')))
      .toBeLessThan(statements.findIndex(sql => sql.includes('INSERT INTO ai_credit_grants')));
    expect(query.mock.calls.find(([sql]) => sql.includes('FROM ai_credit_verified_purchases'))?.[1]).toEqual([PURCHASE, OWNER]);
  });

  it('rolls back an unverified purchase without granting any credit', async () => {
    const { repository, query, release } = fixture(false);
    await expect(repository.grantVerifiedPurchase(OWNER, PURCHASE)).rejects.toMatchObject({ code: 'CREDIT_CONFLICT' });
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO ai_credit_grants'))).toBe(false);
    expect(query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('persists reserve, settle and release with replay safety and exact amounts', async () => {
    const { repository } = fixture();
    await repository.grantVerifiedPurchase(OWNER, PURCHASE);
    await repository.reserve(OWNER, 'request-1', 300n);
    await repository.reserve(OWNER, 'request-1', 300n);
    await expect(repository.reserve(OWNER, 'request-2', 701n)).rejects.toMatchObject({ code: 'CREDIT_INSUFFICIENT' });
    await expect(repository.settle(OWNER, 'request-1', 301n)).rejects.toMatchObject({ code: 'CREDIT_INVALID' });
    expect(await repository.settle(OWNER, 'request-1', 120n)).toMatchObject({ available: 880n, reserved: 0n, consumed: 120n });
    expect(await repository.settle(OWNER, 'request-1', 120n)).toMatchObject({ consumed: 120n });
    await expect(repository.release(OWNER, 'request-1')).rejects.toMatchObject({ code: 'CREDIT_CONFLICT' });
    await repository.reserve(OWNER, 'request-2', 100n);
    expect(await repository.release(OWNER, 'request-2')).toMatchObject({ available: 880n, reserved: 0n, consumed: 120n });
    expect(await repository.release(OWNER, 'request-2')).toMatchObject({ available: 880n });
  });
});
