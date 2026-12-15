import type { Pool, PoolClient } from 'pg';
import { AiPurchasedCreditError } from './ai.purchased-credit';

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
export interface AiCreditBalance {
  available: bigint;
  reserved: bigint;
  consumed: bigint;
  granted: bigint;
}

function invalid(): never { throw new AiPurchasedCreditError('CREDIT_INVALID'); }
function conflict(): never { throw new AiPurchasedCreditError('CREDIT_CONFLICT'); }
function uuid(value: string): void {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) invalid();
}
function requestKey(value: string): void {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/u.test(value)) invalid();
}
function units(value: unknown, zero = false): bigint {
  if (typeof value !== 'bigint' || value < (zero ? 0n : 1n) || value > MAX) invalid();
  return value;
}
function storedUnits(value: unknown, zero = false): bigint {
  if (typeof value !== 'string' || !/^\d{1,16}$/u.test(value)) invalid();
  return units(BigInt(value), zero);
}
function balance(row: Record<string, unknown>): AiCreditBalance {
  const result = {
    available: storedUnits(row.available, true), reserved: storedUnits(row.reserved, true),
    consumed: storedUnits(row.consumed, true), granted: storedUnits(row.granted, true),
  };
  if (result.available + result.reserved + result.consumed !== result.granted) invalid();
  return result;
}

/**
 * Isolated PostgreSQL candidate. Never registered as a live provider.
 * Only the future trusted checkout verifier may persist purchase facts.
 * The grant method accepts an existing purchase ID, not a client token amount.
 */
export class PostgresAiPurchasedCreditRepository {
  constructor(private readonly pool: Pool) {}

  async getBalance(ownerId: string): Promise<AiCreditBalance> {
    uuid(ownerId);
    const result = await this.pool.query(
      'SELECT available, reserved, consumed, granted FROM ai_credit_accounts WHERE user_id = $1::uuid', [ownerId],
    );
    return result.rows[0] ? balance(result.rows[0]) : { available: 0n, reserved: 0n, consumed: 0n, granted: 0n };
  }

  async grantVerifiedPurchase(ownerId: string, purchaseId: string): Promise<AiCreditBalance> {
    uuid(ownerId); uuid(purchaseId);
    return this.transaction(ownerId, async (client, current) => {
      const purchase = await client.query(
        'SELECT tokens FROM ai_credit_verified_purchases WHERE id = $1::uuid AND user_id = $2::uuid FOR SHARE',
        [purchaseId, ownerId],
      );
      if (!purchase.rows[0]) conflict();
      const tokens = storedUnits(purchase.rows[0].tokens);
      const prior = await client.query('SELECT user_id, tokens FROM ai_credit_grants WHERE purchase_id = $1::uuid', [purchaseId]);
      if (prior.rows[0]) {
        if (prior.rows[0].user_id !== ownerId || storedUnits(prior.rows[0].tokens) !== tokens) conflict();
        return current;
      }
      if (current.granted + tokens > MAX) invalid();
      await client.query(
        'INSERT INTO ai_credit_grants (purchase_id, user_id, tokens) VALUES ($1::uuid, $2::uuid, $3::bigint)',
        [purchaseId, ownerId, tokens.toString()],
      );
      return this.save(client, ownerId, { ...current, available: current.available + tokens, granted: current.granted + tokens });
    });
  }

  async reserve(ownerId: string, requestId: string, requested: bigint): Promise<AiCreditBalance> {
    uuid(ownerId); requestKey(requestId); units(requested);
    return this.transaction(ownerId, async (client, current) => {
      const prior = await this.request(client, ownerId, requestId);
      if (prior) {
        if (prior.status !== 'RESERVED' || prior.reserved !== requested) conflict();
        return current;
      }
      if (current.available < requested) throw new AiPurchasedCreditError('CREDIT_INSUFFICIENT');
      await client.query(
        `INSERT INTO ai_credit_requests (user_id, request_id, reserved_tokens, status)
          VALUES ($1::uuid, $2, $3::bigint, 'RESERVED')`, [ownerId, requestId, requested.toString()],
      );
      return this.save(client, ownerId, {
        ...current, available: current.available - requested, reserved: current.reserved + requested,
      });
    });
  }

  async settle(ownerId: string, requestId: string, actual: bigint): Promise<AiCreditBalance> {
    units(actual, true);
    return this.finish(ownerId, requestId, 'SETTLED', actual);
  }

  async release(ownerId: string, requestId: string): Promise<AiCreditBalance> {
    return this.finish(ownerId, requestId, 'RELEASED', 0n);
  }

  private async finish(ownerId: string, requestId: string, status: 'SETTLED' | 'RELEASED', actual: bigint) {
    uuid(ownerId); requestKey(requestId);
    return this.transaction(ownerId, async (client, current) => {
      const prior = await this.request(client, ownerId, requestId);
      if (!prior) conflict();
      if (actual > prior.reserved) invalid();
      if (prior.status === status && prior.actual === actual) return current;
      if (prior.status !== 'RESERVED' || current.reserved < prior.reserved) conflict();
      await client.query(
        `UPDATE ai_credit_requests SET status = $3, actual_tokens = $4::bigint, updated_at = now()
          WHERE user_id = $1::uuid AND request_id = $2`, [ownerId, requestId, status, actual.toString()],
      );
      return this.save(client, ownerId, {
        ...current, available: current.available + prior.reserved - actual,
        reserved: current.reserved - prior.reserved, consumed: current.consumed + actual,
      });
    });
  }

  private async request(client: PoolClient, ownerId: string, requestId: string) {
    const result = await client.query(
      'SELECT reserved_tokens, actual_tokens, status FROM ai_credit_requests WHERE user_id = $1::uuid AND request_id = $2 FOR UPDATE',
      [ownerId, requestId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const reserved = storedUnits(row.reserved_tokens);
    const actual = storedUnits(row.actual_tokens, true);
    if (!['RESERVED', 'SETTLED', 'RELEASED'].includes(row.status) || actual > reserved ||
        (row.status !== 'SETTLED' && actual !== 0n)) invalid();
    return { reserved, actual, status: String(row.status) };
  }

  private async save(client: PoolClient, ownerId: string, next: AiCreditBalance): Promise<AiCreditBalance> {
    for (const value of Object.values(next)) units(value, true);
    if (next.available + next.reserved + next.consumed !== next.granted) invalid();
    const result = await client.query(
      `UPDATE ai_credit_accounts SET available = $2::bigint, reserved = $3::bigint,
        consumed = $4::bigint, granted = $5::bigint, updated_at = now()
        WHERE user_id = $1::uuid RETURNING available, reserved, consumed, granted`,
      [ownerId, next.available.toString(), next.reserved.toString(), next.consumed.toString(), next.granted.toString()],
    );
    if (!result.rows[0]) invalid();
    return balance(result.rows[0]);
  }

  private async transaction(ownerId: string, work: (client: PoolClient, current: AiCreditBalance) => Promise<AiCreditBalance>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO ai_credit_accounts (user_id) VALUES ($1::uuid) ON CONFLICT (user_id) DO NOTHING', [ownerId]);
      const account = await client.query(
        'SELECT available, reserved, consumed, granted FROM ai_credit_accounts WHERE user_id = $1::uuid FOR UPDATE', [ownerId],
      );
      if (!account.rows[0]) invalid();
      const result = await work(client, balance(account.rows[0]));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
}
