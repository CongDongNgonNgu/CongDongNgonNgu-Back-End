import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';
import { isValidPaymentIdentifier, MAX_SAFE_MINOR_UNITS } from './membership.payment.types';

export const MEMBERSHIP_ADMIN_PRICE_REPOSITORY = 'MEMBERSHIP_ADMIN_PRICE_REPOSITORY';
export type MembershipPriceMonths = 1 | 3 | 6 | 12;
export interface PublishPriceInput {
  planVersionId: string;
  months: MembershipPriceMonths;
  amountMinor: string;
}
export interface PublishPriceCommand extends PublishPriceInput {
  actorId: string;
  priceCode: string;
  now: Date;
}
export interface AdminPriceRecord {
  id: string;
  planVersionId: string;
  code: string;
  status: 'ACTIVE' | 'RETIRED';
  amountMinor: string;
  currency: 'VND';
  periodUnit: 'MONTH' | 'YEAR';
  periodCount: number;
}
export interface MembershipAdminPriceRepository {
  publish(command: PublishPriceCommand): Promise<{ price: AdminPriceRecord; created: boolean }>;
  list(planVersionId: string, limit: number, offset: number): Promise<AdminPriceRecord[]>;
}

function priceRow(row: Record<string, unknown>): AdminPriceRecord {
  const amountMinor = String(row.amount_minor);
  if (!/^\d{1,16}$/u.test(amountMinor) || BigInt(amountMinor) <= 0n || BigInt(amountMinor) > MAX_SAFE_MINOR_UNITS ||
      row.currency !== 'VND' || (row.status !== 'ACTIVE' && row.status !== 'RETIRED') ||
      (row.period_unit !== 'MONTH' && row.period_unit !== 'YEAR')) throw new Error('Invalid stored price');
  return {
    id: String(row.id), planVersionId: String(row.plan_version_id), code: String(row.price_code),
    status: row.status, amountMinor, currency: 'VND', periodUnit: row.period_unit,
    periodCount: Number(row.period_count),
  };
}

export class PostgresMembershipAdminPriceRepository implements MembershipAdminPriceRepository, OnModuleDestroy {
  constructor(private readonly pool: Pool) {}

  async list(planVersionId: string, limit: number, offset: number): Promise<AdminPriceRecord[]> {
    const result = await this.pool.query(
      `SELECT * FROM membership_plan_prices WHERE plan_version_id = $1::uuid
        ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [planVersionId, limit, offset],
    );
    return result.rows.map(priceRow);
  }

  async publish(command: PublishPriceCommand): Promise<{ price: AdminPriceRecord; created: boolean }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize price changes per plan; existing orders keep their immutable snapshot.
      const plan = await client.query(
        `SELECT v.id FROM membership_plan_versions v JOIN membership_products p ON p.id = v.product_id
          WHERE v.id = $1::uuid AND v.status = 'ACTIVE' AND p.status = 'ACTIVE' AND p.product_code <> 'FREE'
          FOR UPDATE OF v FOR SHARE OF p`, [command.planVersionId],
      );
      const prior = await client.query(
        `SELECT * FROM membership_plan_prices WHERE plan_version_id = $1::uuid AND price_code = $2 FOR UPDATE`,
        [command.planVersionId, command.priceCode],
      );
      if (prior.rows[0]) {
        const price = priceRow(prior.rows[0]);
        if (price.periodUnit !== 'MONTH' || price.periodCount !== command.months || price.amountMinor !== command.amountMinor) {
          throw new ConflictException({ code: 'MEMBERSHIP_PRICE_IDEMPOTENCY_CONFLICT', message: 'Idempotency key was reused with different price facts.' });
        }
        await client.query('COMMIT');
        return { price, created: false };
      }
      if (!plan.rows[0]) throw new NotFoundException({ code: 'MEMBERSHIP_PRICE_PLAN_UNAVAILABLE', message: 'Active paid plan not found.' });
      const old = await client.query(
        `SELECT * FROM membership_plan_prices
          WHERE plan_version_id = $1::uuid AND status = 'ACTIVE'
            AND ((period_unit = 'MONTH' AND period_count = $2) OR
                 (period_unit = 'YEAR' AND period_count * 12 = $2))
          FOR UPDATE`, [command.planVersionId, command.months],
      );
      await client.query(
        `UPDATE membership_plan_prices SET status = 'RETIRED'
          WHERE plan_version_id = $1::uuid AND status = 'ACTIVE'
            AND ((period_unit = 'MONTH' AND period_count = $2) OR
                 (period_unit = 'YEAR' AND period_count * 12 = $2))`,
        [command.planVersionId, command.months],
      );
      const inserted = await client.query(
        `INSERT INTO membership_plan_prices (plan_version_id, price_code, status, amount_minor,
          currency, period_unit, period_count, available_from, created_at)
         VALUES ($1::uuid, $2, 'ACTIVE', $3::bigint, 'VND', 'MONTH', $4, $5, $5)
         RETURNING *`, [command.planVersionId, command.priceCode, command.amountMinor, command.months, command.now],
      );
      if (!inserted.rows[0]) throw new Error('Price insert failed');
      const price = priceRow(inserted.rows[0]);
      await client.query(
        `INSERT INTO admin_audit_log (actor_user_id, action, target_type, target_id, reason, correlation_id,
           before_state, after_state, metadata, created_at)
         VALUES ($1, 'MEMBERSHIP_PRICE_PUBLISH', 'MEMBERSHIP_PLAN_VERSION', $2,
           'Administrator published an explicit membership price', $3, $4::jsonb, $5::jsonb, $6::jsonb, $7)`,
        [command.actorId, command.planVersionId, randomUUID(),
          JSON.stringify({ retiredPrices: old.rows.map(priceRow) }), JSON.stringify(price),
          JSON.stringify({ months: command.months }), command.now],
      );
      await client.query('COMMIT');
      return { price, created: true };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async onModuleDestroy() { await this.pool.end(); }
}

export class UnavailableMembershipAdminPriceRepository implements MembershipAdminPriceRepository {
  async publish(_command: PublishPriceCommand): Promise<{ price: AdminPriceRecord; created: boolean }> {
    throw new Error('Price persistence unavailable');
  }
  async list(_planVersionId: string, _limit: number, _offset: number): Promise<AdminPriceRecord[]> {
    throw new Error('Price persistence unavailable');
  }
}

@Injectable()
export class MembershipAdminPriceService {
  constructor(@Inject(MEMBERSHIP_ADMIN_PRICE_REPOSITORY) private readonly repository: MembershipAdminPriceRepository) {}
  async publish(actorId: string, key: string | undefined, input: PublishPriceInput) {
    if (!isValidPaymentIdentifier(actorId) || !isValidPaymentIdentifier(input?.planVersionId) ||
        !key || !/^[\x21-\x7E]{8,128}$/u.test(key) ||
        ![1, 3, 6, 12].includes(input.months) ||
        typeof input.amountMinor !== 'string' || !/^[1-9]\d{0,15}$/u.test(input.amountMinor) ||
        BigInt(input.amountMinor) > MAX_SAFE_MINOR_UNITS) {
      throw new BadRequestException({ code: 'MEMBERSHIP_PRICE_INVALID', message: 'Explicit VND price, valid term and idempotency key required.' });
    }
    const priceCode = 'ADMIN_' + createHash('sha256').update(`${actorId}\n${input.planVersionId}\n${key}`).digest('hex').slice(0, 48).toUpperCase();
    try { return await this.repository.publish({ ...input, actorId, priceCode, now: new Date() }); }
    catch (error) {
      if (error instanceof ConflictException || error instanceof NotFoundException) throw error;
      throw new ServiceUnavailableException({ code: 'MEMBERSHIP_PRICE_UNAVAILABLE', message: 'Price could not be published safely.' });
    }
  }
  async list(planVersionId: string, limit = 20, offset = 0) {
    if (!isValidPaymentIdentifier(planVersionId) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
        !Number.isSafeInteger(offset) || offset < 0 || offset > 10000) {
      throw new BadRequestException({ code: 'MEMBERSHIP_PRICE_QUERY_INVALID', message: 'Invalid price list query.' });
    }
    try {
      const rows = await this.repository.list(planVersionId, limit + 1, offset);
      return { items: rows.slice(0, limit), nextOffset: rows.length > limit && offset + limit <= 10000 ? offset + limit : null };
    } catch {
      throw new ServiceUnavailableException({ code: 'MEMBERSHIP_PRICE_UNAVAILABLE', message: 'Price list is unavailable.' });
    }
  }
}
