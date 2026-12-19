import { BadRequestException, Inject, Injectable, ServiceUnavailableException, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';

export const MEMBERSHIP_FINANCE_REPOSITORY = 'MEMBERSHIP_FINANCE_REPOSITORY';
export type FinanceGranularity = 'day' | 'month' | 'year';
export interface MembershipFinanceQuery {
  from: string;
  to: string;
  granularity: FinanceGranularity;
}

export interface MembershipFinanceBucket {
  period: string;
  settledCount: string;
  settledMinor: string;
  fulfilledCount: string;
  fulfilledMinor: string;
  unfulfilledCount: string;
  unfulfilledMinor: string;
}

export interface MembershipFinanceRepository {
  readSettlements(query: MembershipFinanceQuery): Promise<MembershipFinanceBucket[]>;
}

const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const DAY_MS = 86_400_000;

function parseDate(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return NaN;
  const t = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value ? t : NaN;
}

export function assertFinanceQuery(query: MembershipFinanceQuery): void {
  const start = parseDate(query.from);
  const end = parseDate(query.to);
  const span = (end - start) / DAY_MS;
  const bounded = query.granularity === 'day' ? 366 : 3660;
  if (!['day', 'month', 'year'].includes(query.granularity) ||
      !Number.isFinite(span) || span <= 0 || span > bounded ||
      query.from < '2000-01-01' || query.to > '2100-01-01') {
    throw new BadRequestException({ code: 'FINANCE_RANGE_INVALID', message: 'Invalid finance report range.' });
  }
}

const FIELDS = ['settledCount', 'settledMinor', 'fulfilledCount', 'fulfilledMinor', 'unfulfilledCount', 'unfulfilledMinor'] as const;

export class PostgresMembershipFinanceRepository implements MembershipFinanceRepository, OnModuleDestroy {
  constructor(private readonly pool: Pool) {}

  async readSettlements(query: MembershipFinanceQuery): Promise<MembershipFinanceBucket[]> {
    assertFinanceQuery(query);
    const result = await this.pool.query(
      `SELECT to_char(date_trunc($3::text, s.settled_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD') AS period,
              COUNT(*)::text AS settled_count,
              COALESCE(SUM(s.amount_minor), 0)::text AS settled_minor,
              COUNT(*) FILTER (WHERE f.status = 'FULFILLED')::text AS fulfilled_count,
              COALESCE(SUM(s.amount_minor) FILTER (WHERE f.status = 'FULFILLED'), 0)::text AS fulfilled_minor,
              COUNT(*) FILTER (WHERE f.status IS DISTINCT FROM 'FULFILLED')::text AS unfulfilled_count,
              COALESCE(SUM(s.amount_minor) FILTER (WHERE f.status IS DISTINCT FROM 'FULFILLED'), 0)::text AS unfulfilled_minor
         FROM membership_payment_settlements s
         LEFT JOIN membership_payment_fulfillments f ON f.settlement_id = s.id
        WHERE s.currency = 'VND'::membership_payment_currency
          AND s.settled_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
          AND s.settled_at < ($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        GROUP BY 1 ORDER BY 1`,
      [query.from, query.to, query.granularity],
    );
    return result.rows.map((row) => ({
      period: String(row.period),
      settledCount: String(row.settled_count),
      settledMinor: String(row.settled_minor),
      fulfilledCount: String(row.fulfilled_count),
      fulfilledMinor: String(row.fulfilled_minor),
      unfulfilledCount: String(row.unfulfilled_count),
      unfulfilledMinor: String(row.unfulfilled_minor),
    }));
  }

  async onModuleDestroy(): Promise<void> { await this.pool.end(); }
}

export class UnavailableMembershipFinanceRepository implements MembershipFinanceRepository {
  async readSettlements(_query: MembershipFinanceQuery): Promise<MembershipFinanceBucket[]> {
    throw new Error('Persistent finance facts are unavailable');
  }
}

@Injectable()
export class MembershipFinanceService {
  constructor(@Inject(MEMBERSHIP_FINANCE_REPOSITORY) private readonly repository: MembershipFinanceRepository) {}

  async summary(query: MembershipFinanceQuery) {
    assertFinanceQuery(query);
    try {
      const buckets = await this.repository.readSettlements(query);
      const totals = Object.fromEntries(FIELDS.map((field) => [field, '0'])) as Record<typeof FIELDS[number], string>;
      for (const bucket of buckets) {
        if (!Number.isFinite(parseDate(bucket.period))) throw new Error('Invalid period');
        for (const field of FIELDS) {
          if (!/^\d+$/u.test(bucket[field])) throw new Error('Invalid settlement aggregate');
          totals[field] = (BigInt(totals[field]) + BigInt(bucket[field])).toString();
        }
        if (BigInt(bucket.fulfilledMinor) + BigInt(bucket.unfulfilledMinor) !== BigInt(bucket.settledMinor) ||
            BigInt(bucket.fulfilledCount) + BigInt(bucket.unfulfilledCount) !== BigInt(bucket.settledCount)) {
          throw new Error('Inconsistent settlement aggregate');
        }
      }
      return {
        scope: 'RECORDED_MEMBERSHIP_SETTLEMENTS_ONLY',
        currency: 'VND',
        timeZone: TIME_ZONE,
        fromInclusive: query.from,
        toExclusive: query.to,
        granularity: query.granularity,
        totals,
        buckets,
        // Not yet measured by this domain; never equate gross receipts with net revenue.
        expensesMinor: null,
        refundsMinor: null,
        netRevenueMinor: null,
      };
    } catch {
      throw new ServiceUnavailableException({ code: 'FINANCE_REPORT_UNAVAILABLE', message: 'Finance report is unavailable.' });
    }
  }
}
