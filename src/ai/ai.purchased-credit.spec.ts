import { describe, expect, it } from '@jest/globals';
import { applyAiPurchasedCredit, emptyAiPurchasedCredit } from './ai.purchased-credit';
const OWNER = 'user-1';
const grant = { kind: 'GRANT' as const, settlementId: 'settlement-1', tokens: 1000n };
const reserve = { kind: 'RESERVE' as const, requestId: 'request-1', tokens: 300n };
describe('purchased AI credit domain contract', () => {
  it('credits a settlement exactly once, rejects a conflicting replay and isolates owners', () => {
    const state = applyAiPurchasedCredit(emptyAiPurchasedCredit(OWNER), OWNER, grant);
    expect(state.available).toBe(1000n);
    expect(applyAiPurchasedCredit(state, OWNER, grant)).toBe(state);
    expect(() => applyAiPurchasedCredit(state, OWNER, { ...grant, tokens: 1001n })).toThrow('CREDIT_CONFLICT');
    expect(() => applyAiPurchasedCredit(state, 'user-2', grant)).toThrow('CREDIT_INVALID');
  });
  it('reserves maximum request cost and charges only actual used tokens once', () => {
    const credited = applyAiPurchasedCredit(emptyAiPurchasedCredit(OWNER), OWNER, grant);
    const pending = applyAiPurchasedCredit(credited, OWNER, reserve);
    expect(pending).toMatchObject({ available: 700n, reserved: 300n, consumed: 0n });
    expect(applyAiPurchasedCredit(pending, OWNER, reserve)).toBe(pending);
    const event = { kind: 'SETTLE' as const, requestId: reserve.requestId, tokens: 120n };
    const settled = applyAiPurchasedCredit(pending, OWNER, event);
    expect(settled).toMatchObject({ available: 880n, reserved: 0n, consumed: 120n, granted: 1000n });
    expect(applyAiPurchasedCredit(settled, OWNER, event)).toBe(settled);
    expect(() => applyAiPurchasedCredit(settled, OWNER, { kind: 'RELEASE', requestId: reserve.requestId })).toThrow('CREDIT_CONFLICT');
    expect(credited.available).toBe(1000n);
  });
  it('releases a failed request once and prevents spending beyond balance or reservation', () => {
    const credited = applyAiPurchasedCredit(emptyAiPurchasedCredit(OWNER), OWNER, grant);
    const pending = applyAiPurchasedCredit(credited, OWNER, reserve);
    expect(() => applyAiPurchasedCredit(pending, OWNER, { kind: 'RESERVE', requestId: 'request-2', tokens: 701n })).toThrow('CREDIT_INSUFFICIENT');
    expect(() => applyAiPurchasedCredit(pending, OWNER, { kind: 'SETTLE', requestId: reserve.requestId, tokens: 301n })).toThrow('CREDIT_INVALID');
    const event = { kind: 'RELEASE' as const, requestId: reserve.requestId };
    const released = applyAiPurchasedCredit(pending, OWNER, event);
    expect(released).toMatchObject({ available: 1000n, reserved: 0n, consumed: 0n });
    expect(applyAiPurchasedCredit(released, OWNER, event)).toBe(released);
    expect(() => applyAiPurchasedCredit(released, OWNER, reserve)).toThrow('CREDIT_CONFLICT');
  });
  it('rejects invalid quantities and inconsistent snapshots', () => {
    const empty = emptyAiPurchasedCredit(OWNER);
    for (const tokens of [0n, -1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
      expect(() => applyAiPurchasedCredit(empty, OWNER, { ...grant, tokens })).toThrow('CREDIT_INVALID');
    }
    expect(() => applyAiPurchasedCredit({ ...empty, granted: 1n, available: 1n }, OWNER, grant)).toThrow('CREDIT_INVALID');
    expect(() => applyAiPurchasedCredit(empty, OWNER, { ...grant, settlementId: 'constructor' })).toThrow('CREDIT_INVALID');
  });
});
