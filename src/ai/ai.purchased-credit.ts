/**
 * PAY-005 domain contract, not wired into live checkout or AI runtime.
 * Persistence must serialize per owner, store unique event keys and enforce
 * a verified AI-credit purchase settlement before applying a GRANT.
 * Tokens are service units, not money or contribution/reputation points.
 */
export interface AiPurchasedCreditState {
  ownerId: string;
  available: bigint;
  reserved: bigint;
  consumed: bigint;
  granted: bigint;
  grants: Readonly<Record<string, bigint>>;
  requests: Readonly<Record<string, AiPurchasedCreditRequest>>;
}
export interface AiPurchasedCreditRequest {
  reservedTokens: bigint;
  status: 'RESERVED' | 'SETTLED' | 'RELEASED';
  actualTokens: bigint;
}
export type AiPurchasedCreditEvent =
  | { kind: 'GRANT'; settlementId: string; tokens: bigint }
  | { kind: 'RESERVE'; requestId: string; tokens: bigint }
  | { kind: 'SETTLE'; requestId: string; tokens: bigint }
  | { kind: 'RELEASE'; requestId: string };

const MAX_TOKENS = BigInt(Number.MAX_SAFE_INTEGER);
export class AiPurchasedCreditError extends Error {
  constructor(readonly code: 'CREDIT_INVALID' | 'CREDIT_CONFLICT' | 'CREDIT_INSUFFICIENT') {
    super(code);
    this.name = 'AiPurchasedCreditError';
  }
}

function fail(code: AiPurchasedCreditError['code']): never { throw new AiPurchasedCreditError(code); }
function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/u.test(value) &&
    !['__proto__', 'constructor', 'prototype'].includes(value);
}
function validTokens(value: unknown, allowZero = false): value is bigint {
  return typeof value === 'bigint' && value >= (allowZero ? 0n : 1n) && value <= MAX_TOKENS;
}
function assertState(state: AiPurchasedCreditState): void {
  if (!validId(state.ownerId) || ![state.available, state.reserved, state.consumed, state.granted].every(v => validTokens(v, true)) ||
      state.available + state.reserved + state.consumed !== state.granted) fail('CREDIT_INVALID');
  let granted = 0n;
  let reserved = 0n;
  let consumed = 0n;
  for (const [id, amount] of Object.entries(state.grants)) {
    if (!validId(id) || !validTokens(amount)) fail('CREDIT_INVALID');
    granted += amount;
  }
  for (const [id, req] of Object.entries(state.requests)) {
    if (!validId(id) || !validTokens(req.reservedTokens) || !validTokens(req.actualTokens, true) ||
        req.actualTokens > req.reservedTokens || !['RESERVED', 'SETTLED', 'RELEASED'].includes(req.status) ||
        (req.status !== 'SETTLED' && req.actualTokens !== 0n)) fail('CREDIT_INVALID');
    if (req.status === 'RESERVED') reserved += req.reservedTokens;
    if (req.status === 'SETTLED') consumed += req.actualTokens;
  }
  if (granted !== state.granted || reserved !== state.reserved || consumed !== state.consumed) fail('CREDIT_INVALID');
}
export function emptyAiPurchasedCredit(ownerId: string): AiPurchasedCreditState {
  if (!validId(ownerId)) fail('CREDIT_INVALID');
  return { ownerId, available: 0n, reserved: 0n, consumed: 0n, granted: 0n, grants: {}, requests: {} };
}

/** Pure deterministic reducer. A caller must supply a verified owner-bound event, under a durable transaction. */
export function applyAiPurchasedCredit(
  state: AiPurchasedCreditState, ownerId: string, event: AiPurchasedCreditEvent,
): AiPurchasedCreditState {
  assertState(state);
  if (ownerId !== state.ownerId || !validId(ownerId)) fail('CREDIT_INVALID');
  let next: AiPurchasedCreditState;
  if (event.kind === 'GRANT') {
    if (!validId(event.settlementId) || !validTokens(event.tokens)) fail('CREDIT_INVALID');
    const prior = Object.hasOwn(state.grants, event.settlementId) ? state.grants[event.settlementId] : undefined;
    if (prior !== undefined) {
      if (prior !== event.tokens) fail('CREDIT_CONFLICT');
      return state;
    }
    if (state.granted + event.tokens > MAX_TOKENS) fail('CREDIT_INVALID');
    next = { ...state, available: state.available + event.tokens, granted: state.granted + event.tokens,
      grants: { ...state.grants, [event.settlementId]: event.tokens } };
  } else {
    if (!validId(event.requestId)) fail('CREDIT_INVALID');
    const prior = Object.hasOwn(state.requests, event.requestId) ? state.requests[event.requestId] : undefined;
    if (event.kind === 'RESERVE') {
      if (!validTokens(event.tokens)) fail('CREDIT_INVALID');
      if (prior) {
        if (prior.reservedTokens !== event.tokens || prior.status !== 'RESERVED') fail('CREDIT_CONFLICT');
        return state;
      }
      if (event.tokens > state.available) fail('CREDIT_INSUFFICIENT');
      next = { ...state, available: state.available - event.tokens, reserved: state.reserved + event.tokens,
        requests: { ...state.requests, [event.requestId]: { reservedTokens: event.tokens, status: 'RESERVED', actualTokens: 0n } } };
    } else {
      if (!prior) fail('CREDIT_CONFLICT');
      if (event.kind === 'SETTLE') {
        if (!validTokens(event.tokens, true) || event.tokens > prior.reservedTokens) fail('CREDIT_INVALID');
        if (prior.status === 'SETTLED' && prior.actualTokens === event.tokens) return state;
        if (prior.status !== 'RESERVED') fail('CREDIT_CONFLICT');
        next = { ...state, available: state.available + prior.reservedTokens - event.tokens,
          reserved: state.reserved - prior.reservedTokens, consumed: state.consumed + event.tokens,
          requests: { ...state.requests, [event.requestId]: { ...prior, status: 'SETTLED', actualTokens: event.tokens } } };
      } else if (event.kind === 'RELEASE') {
        if (prior.status === 'RELEASED') return state;
        if (prior.status !== 'RESERVED') fail('CREDIT_CONFLICT');
        next = { ...state, available: state.available + prior.reservedTokens, reserved: state.reserved - prior.reservedTokens,
          requests: { ...state.requests, [event.requestId]: { ...prior, status: 'RELEASED' } } };
      } else fail('CREDIT_INVALID');
    }
  }
  assertState(next);
  return next;
}
