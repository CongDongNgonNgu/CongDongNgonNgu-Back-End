import { describe, expect, it, jest } from '@jest/globals';
import type { Pool } from 'pg';
import { MembershipFinanceService, PostgresMembershipFinanceRepository, UnavailableMembershipFinanceRepository, type MembershipFinanceBucket, type MembershipFinanceQuery } from './membership.finance';

const range: MembershipFinanceQuery = { from: '2026-12-01', to: '2027-01-01', granularity: 'day' };
const bucket: MembershipFinanceBucket = {
  period: '2026-12-01', settledCount: '2', settledMinor: '9007199254740992',
  fulfilledCount: '1', fulfilledMinor: '9007199254740991',
  unfulfilledCount: '1', unfulfilledMinor: '1',
};

describe('MembershipFinanceService', () => {
  it('sums recorded amounts exactly and leaves unknown accounting fields null', async () => {
    const service = new MembershipFinanceService({
      readSettlements: async () => [bucket, { ...bucket, period: '2026-12-02' }],
    });
    const summary = await service.summary(range);
    expect(summary.totals).toMatchObject({
      settledCount: '4', settledMinor: '18014398509481984',
      fulfilledMinor: '18014398509481982', unfulfilledMinor: '2',
    });
    expect(summary).toMatchObject({ scope: 'RECORDED_MEMBERSHIP_SETTLEMENTS_ONLY', expensesMinor: null, refundsMinor: null, netRevenueMinor: null });
  });

  it('distinguishes no recorded settlements from an unavailable finance data source', async () => {
    const empty = new MembershipFinanceService({ readSettlements: async () => [] });
    expect((await empty.summary(range)).totals.settledMinor).toBe('0');
    await expect(new MembershipFinanceService(new UnavailableMembershipFinanceRepository()).summary(range))
      .rejects.toMatchObject({ response: { code: 'FINANCE_REPORT_UNAVAILABLE' } });
  });

  it('rejects malformed and unbounded report ranges without querying persistence', async () => {
    const readSettlements = jest.fn(async () => []);
    const service = new MembershipFinanceService({ readSettlements });
    for (const invalid of [
      { ...range, from: '2026-02-30' }, { ...range, from: range.to },
      { ...range, to: '2028-01-01' }, { ...range, granularity: 'invalid' as 'day' },
    ]) {
      await expect(service.summary(invalid)).rejects.toMatchObject({ response: { code: 'FINANCE_RANGE_INVALID' } });
    }
    expect(readSettlements).not.toHaveBeenCalled();
  });

  it('fails closed on inconsistent aggregates', async () => {
    const service = new MembershipFinanceService({ readSettlements: async () => [{ ...bucket, settledMinor: '0' }] });
    await expect(service.summary(range)).rejects.toMatchObject({ response: { code: 'FINANCE_REPORT_UNAVAILABLE' } });
  });
});

describe('PostgresMembershipFinanceRepository', () => {
  it('aggregates only recorded VND settlements with Vietnam-local bounded dates', async () => {
    const query = jest.fn(async (_sql: string, _params: unknown[]) => ({ rows: [] }));
    const repository = new PostgresMembershipFinanceRepository({ query } as unknown as Pool);
    await repository.readSettlements(range);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('FROM membership_payment_settlements');
    expect(sql).toContain('f.settlement_id = s.id');
    expect(sql).toContain("AT TIME ZONE 'Asia/Ho_Chi_Minh'");
    expect(sql).not.toContain('membership_checkout_orders');
    expect(params).toEqual([range.from, range.to, range.granularity]);
  });
});
