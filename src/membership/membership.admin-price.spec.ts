import { describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { MembershipAdminPriceService, PostgresMembershipAdminPriceRepository, UnavailableMembershipAdminPriceRepository, type PublishPriceCommand } from './membership.admin-price';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const PLAN = '22222222-2222-4222-8222-222222222222';
const PRICE = '33333333-3333-4333-8333-333333333333';
const input = { planVersionId: PLAN, months: 3 as const, amountMinor: '250000' };
const row = { id: PRICE, plan_version_id: PLAN, price_code: 'ADMIN_TEST', status: 'ACTIVE',
  amount_minor: '250000', currency: 'VND', period_unit: 'MONTH', period_count: 3 };

describe('MembershipAdminPriceService', () => {
  it('requires explicit bounded VND price, approved term and idempotency key', async () => {
    const publish = jest.fn(async (_command: PublishPriceCommand) => { throw new Error('must not call'); });
    const service = new MembershipAdminPriceService({ publish, list: async () => [] });
    for (const invalid of [
      { ...input, amountMinor: '0' }, { ...input, amountMinor: '100.50' },
      { ...input, amountMinor: '9007199254740992' }, { ...input, months: 2 as 3 },
    ]) await expect(service.publish(ACTOR, 'price-test-key', invalid))
      .rejects.toMatchObject({ response: { code: 'MEMBERSHIP_PRICE_INVALID' } });
    await expect(service.publish(ACTOR, undefined, input)).rejects.toMatchObject({ response: { code: 'MEMBERSHIP_PRICE_INVALID' } });
    expect(publish).not.toHaveBeenCalled();
  });

  it('fails closed without persistent price management', async () => {
    const service = new MembershipAdminPriceService(new UnavailableMembershipAdminPriceRepository());
    await expect(service.publish(ACTOR, 'price-test-key', input)).rejects.toMatchObject({ response: { code: 'MEMBERSHIP_PRICE_UNAVAILABLE' } });
  });
});

describe('PostgresMembershipAdminPriceRepository', () => {
  it('retires old price and inserts a new immutable record and audit atomically', async () => {
    const query = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM membership_plan_versions')) return { rows: [{ id: PLAN }] };
      if (sql.includes('price_code = $2')) return { rows: [] };
      if (sql.includes('SELECT * FROM membership_plan_prices')) return { rows: [{ ...row, amount_minor: '200000' }] };
      if (sql.includes('INSERT INTO membership_plan_prices')) return { rows: [row] };
      return { rows: [] };
    });
    const repository = new PostgresMembershipAdminPriceRepository({
      connect: async () => ({ query, release: () => undefined }),
    } as unknown as Pool);
    await expect(repository.publish({ ...input, actorId: ACTOR, priceCode: 'ADMIN_TEST', now: new Date() }))
      .resolves.toMatchObject({ created: true, price: { amountMinor: '250000' } });
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe('BEGIN');
    expect(statements.some(sql => sql.includes("UPDATE membership_plan_prices SET status = 'RETIRED'"))).toBe(true);
    expect(statements.some(sql => sql.includes('INSERT INTO admin_audit_log'))).toBe(true);
    expect(statements.some(sql => sql.includes('UPDATE membership_checkout_orders'))).toBe(false);
    expect(statements.at(-1)).toBe('COMMIT');
  });

  it('replays an already published price without writing again', async () => {
    const query = jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('FROM membership_plan_versions')) return { rows: [{ id: PLAN }] };
      if (sql.includes('price_code = $2')) return { rows: [row] };
      return { rows: [] };
    });
    const repository = new PostgresMembershipAdminPriceRepository({
      connect: async () => ({ query, release: () => undefined }),
    } as unknown as Pool);
    const command = { ...input, actorId: ACTOR, priceCode: 'ADMIN_TEST', now: new Date() };
    await expect(repository.publish(command)).resolves.toMatchObject({ created: false });
    await expect(repository.publish({ ...command, amountMinor: '260000' }))
      .rejects.toMatchObject({ response: { code: 'MEMBERSHIP_PRICE_IDEMPOTENCY_CONFLICT' } });
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO'))).toBe(false);
  });
});
