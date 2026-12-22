import type { Pool, PoolClient } from 'pg';
import { AiPurchasedCreditError } from './ai.purchased-credit';

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
export interface AiCreditOrder {
  id:string; ownerId:string; packId:string; amountMinor:bigint; tokens:bigint;
  localAttemptReference:string; providerReference:string|null;
  status:'CREATED'|'PENDING'|'PAID'; createdAt:Date;
}
function orderRow(row:Record<string,unknown>):AiCreditOrder {
  if(!row || row.currency!=='VND' || !['CREATED','PENDING','PAID'].includes(String(row.status))) invalid();
  const date=row.created_at instanceof Date?row.created_at:new Date(String(row.created_at));
  if(!Number.isFinite(date.getTime())) invalid();
  return {id:String(row.id),ownerId:String(row.user_id),packId:String(row.pack_id),
    amountMinor:storedUnits(row.amount_minor),tokens:storedUnits(row.tokens),localAttemptReference:String(row.local_reference),
    providerReference:row.provider_reference===null?null:String(row.provider_reference),status:row.status as AiCreditOrder['status'],createdAt:date};
}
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

  async createOrder(ownerId: string, packId: string, keyHash: string) {
    uuid(ownerId); uuid(packId);
    if (!/^[0-9a-f]{64}$/u.test(keyHash)) invalid();
    return this.transaction(ownerId, async client => {
      const prior = await client.query('SELECT * FROM ai_credit_orders WHERE user_id=$1 AND key_hash=$2',[ownerId,keyHash]);
      if (prior.rows[0]) {
        if (prior.rows[0].pack_id !== packId) conflict();
        return orderRow(prior.rows[0]);
      }
      const pack = await client.query('SELECT * FROM ai_credit_packs WHERE id=$1 AND active=true FOR SHARE',[packId]);
      if (!pack.rows[0]) conflict();
      const result = await client.query(
        `INSERT INTO ai_credit_orders(user_id,pack_id,amount_minor,tokens,currency,key_hash,local_reference,status)
         VALUES($1,$2,$3,$4,'VND',$5,'cdn-mpay-ai-'||gen_random_uuid()::text,'CREATED') RETURNING *`,
        [ownerId,packId,storedUnits(pack.rows[0].amount_minor).toString(),storedUnits(pack.rows[0].tokens).toString(),keyHash]);
      return orderRow(result.rows[0]);
    });
  }
  async getOrder(ownerId: string, orderId: string): Promise<AiCreditOrder | null> {
    uuid(ownerId); uuid(orderId);
    const result=await this.pool.query('SELECT * FROM ai_credit_orders WHERE id=$1 AND user_id=$2',[orderId,ownerId]);
    return result.rows[0]?orderRow(result.rows[0]):null;
  }
  private async lockOrder(client:PoolClient,ownerId:string,orderId:string) {
    const result=await client.query('SELECT * FROM ai_credit_orders WHERE id=$1 AND user_id=$2 FOR UPDATE',[orderId,ownerId]);
    if (!result.rows[0]) conflict();
    return orderRow(result.rows[0]);
  }
  /** Trusted adapter response only; no public binding endpoint. */
  async bindVerifiedLink(ownerId:string,orderId:string,reference:string) {
    uuid(ownerId); uuid(orderId); requestKey(reference);
    return this.transaction(ownerId,async client=>{
      const order=await this.lockOrder(client,ownerId,orderId);
      if (order.providerReference===reference && order.status!=='CREATED') return order;
      if (order.status!=='CREATED' || order.providerReference!==null) conflict();
      const result=await client.query(
        "UPDATE ai_credit_orders SET provider_reference=$3,status='PENDING' WHERE id=$1 AND user_id=$2 RETURNING *",
        [orderId,ownerId,reference]);
      return orderRow(result.rows[0]);
    });
  }
  /** Trusted signed lookup facts only. Purchase, grant and balance are one transaction. */
  async settleVerifiedOrder(input:{ownerId:string;orderId:string;providerReference:string;amountMinor:bigint;settledAt:Date}) {
    const {ownerId,orderId,providerReference,amountMinor,settledAt}=input;
    uuid(ownerId); uuid(orderId); requestKey(providerReference); units(amountMinor);
    if (!(settledAt instanceof Date) || !Number.isFinite(settledAt.getTime())) invalid();
    return this.transaction(ownerId,async(client,current)=>{
      const order=await this.lockOrder(client,ownerId,orderId);
      if (order.providerReference!==providerReference || order.amountMinor!==amountMinor ||
          settledAt.getTime()<order.createdAt.getTime()-60000 || settledAt.getTime()>Date.now()+60000 ||
          !['PENDING','PAID'].includes(order.status)) conflict();
      const prior=await client.query('SELECT * FROM ai_credit_verified_purchases WHERE order_id=$1',[orderId]);
      if(prior.rows[0]){
        if(order.status!=='PAID'||new Date(prior.rows[0].settled_at).getTime()!==settledAt.getTime()) conflict();
        const grant=await client.query('SELECT purchase_id FROM ai_credit_grants WHERE purchase_id=$1 AND user_id=$2',[prior.rows[0].id,ownerId]);
        if(!grant.rows[0]) conflict();
        return current;
      }
      if(order.status!=='PENDING'||current.granted+order.tokens>MAX) conflict();
      const purchase=await client.query(
        `INSERT INTO ai_credit_verified_purchases(order_id,user_id,provider_code,provider_reference,amount_minor,currency,tokens,settled_at)
         VALUES($1,$2,'payos',$3,$4,'VND',$5,$6) RETURNING id`,
         [orderId,ownerId,providerReference,amountMinor.toString(),order.tokens.toString(),settledAt]);
      await client.query('INSERT INTO ai_credit_grants(purchase_id,user_id,tokens) VALUES($1,$2,$3)',[purchase.rows[0].id,ownerId,order.tokens.toString()]);
      await client.query("UPDATE ai_credit_orders SET status='PAID' WHERE id=$1",[orderId]);
      return this.save(client,ownerId,{...current,available:current.available+order.tokens,granted:current.granted+order.tokens});
    });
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

  private async transaction<T>(ownerId: string, work: (client: PoolClient, current: AiCreditBalance) => Promise<T>) {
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
