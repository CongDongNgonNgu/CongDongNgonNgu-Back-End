import { describe, expect, it } from '@jest/globals';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { InMemoryMembershipRepository } from './membership.repository';
import { MembershipAuthorizationService } from './membership.service';
import {
  InMemoryMembershipPaymentRepository,
  type MembershipPaymentCatalogEntry,
} from './membership.payment.repository';
import {
  MembershipPaymentProviderError,
  type MembershipPaymentProvider,
} from './membership.payment-provider';
import { MembershipPaymentService } from './membership.payment.service';
import type { MembershipEntitlementDefinition, MembershipPlanVersion } from './membership.types';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const PLAN_ID = '33333333-3333-4333-8333-333333333333';
const PRICE_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-10-01T12:00:00.000Z');

const plan: MembershipPlanVersion = {
  id: PLAN_ID,
  productCode: 'COMMUNITY_MEMBER',
  version: 1,
  status: 'ACTIVE',
  displayName: 'Community Member',
  description: 'Membership plan',
  createdAt: new Date('2026-09-01T00:00:00.000Z'),
  activatedAt: new Date('2026-09-01T00:00:00.000Z'),
  retiredAt: null,
};

const catalog: MembershipPaymentCatalogEntry = {
  planVersionId: PLAN_ID,
  productCode: 'COMMUNITY_MEMBER',
  productStatus: 'ACTIVE',
  planVersion: 1,
  planStatus: 'ACTIVE',
  planDisplayName: plan.displayName,
  price: {
    id: PRICE_ID,
    planVersionId: PLAN_ID,
    code: 'MONTHLY',
    status: 'ACTIVE',
    amountMinor: 125000n,
    currency: 'VND',
    periodUnit: 'MONTH',
    periodCount: 1,
    availableFrom: new Date('2026-09-01T00:00:00.000Z'),
    availableUntil: null,
    createdAt: new Date('2026-09-01T00:00:00.000Z'),
  },
};

class TestPaymentProvider implements MembershipPaymentProvider {
  readonly code = 'test-provider';
  calls = 0;
  shouldFail = false;
  amountMinorOverride: bigint | undefined;

  isAvailable(): boolean {
    return true;
  }

  getCapabilities() {
    return { available: true, qrAvailable: true, provider: this.code };
  }

  async createCheckout(input: Parameters<MembershipPaymentProvider['createCheckout']>[0]) {
    this.calls += 1;
    if (this.shouldFail) throw new MembershipPaymentProviderError('UNAVAILABLE', true);
    return {
      providerReference: `provider-${input.localAttemptReference}`,
      checkoutUrl: 'https://pay.example/checkout/test',
      ...(this.amountMinorOverride !== undefined ? { amountMinor: this.amountMinorOverride } : {}),
    };
  }
}

function createService(
  provider: MembershipPaymentProvider = new TestPaymentProvider(),
  paymentRepository = new InMemoryMembershipPaymentRepository({ catalog: [catalog] }),
  membershipRepository = new InMemoryMembershipRepository(),
) {
  return new MembershipPaymentService(
    paymentRepository,
    provider,
    new MembershipAuthorizationService(membershipRepository),
    () => new Date(NOW),
  );
}

describe('MembershipPaymentService', () => {
  it('returns a safe server catalog with Free benefits and plan entitlement benefits', async () => {
    const entitlement: MembershipEntitlementDefinition = {
      id: '77777777-7777-4777-8777-777777777777',
      planVersionId: PLAN_ID,
      featureKey: 'practice.advanced',
      limit: null,
      limitUnit: null,
      parameters: { internalOnly: true },
    };
    const invalidAiEntitlement: MembershipEntitlementDefinition = {
      id: '88888888-8888-4888-8888-888888888888',
      planVersionId: PLAN_ID,
      featureKey: 'ai.practice',
      limit: null,
      limitUnit: null,
      parameters: {},
    };
    const service = createService(
      new TestPaymentProvider(),
      new InMemoryMembershipPaymentRepository({ catalog: [catalog] }),
      new InMemoryMembershipRepository({ plans: [plan], entitlements: [entitlement, invalidAiEntitlement] }),
    );

    const result = await service.getCatalog();

    expect(result.free).toMatchObject({ productCode: 'FREE', displayName: 'Free' });
    expect(result.free.benefits).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'community', label: 'Cộng đồng công khai' }),
    ]));
    expect(result.plans).toHaveLength(1);
    expect(result.plans[0]).toMatchObject({
      planVersionId: PLAN_ID,
      productCode: 'COMMUNITY_MEMBER',
      benefits: [{ code: 'advanced-practice', label: 'Luyện tập nâng cao', detail: null }],
      price: {
        id: PRICE_ID,
        amountMinor: '125000',
        currency: 'VND',
        periodUnit: 'MONTH',
        periodCount: 1,
      },
    });
    expect(result.plans[0].benefits).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ai-practice' }),
    ]));
    expect(result.payment).toEqual({ available: true, qrAvailable: true, provider: 'test-provider' });
    expect(JSON.stringify(result)).not.toMatch(/internalOnly|apiKey|checksum|webhook|userId/iu);
  });

  it('derives amount and plan snapshot from the server catalog, never the client', async () => {
    const service = createService();

    const result = await service.createOrder(USER_ID, 'client-key-001', {
      planVersionId: PLAN_ID,
      priceId: PRICE_ID,
    });

    expect(result.order).toMatchObject({
      product: { code: 'COMMUNITY_MEMBER', planVersion: 1 },
      price: {
        amountMinor: '125000',
        currency: 'VND',
      },
      status: 'PENDING_PAYMENT',
    });
    expect((result.order as unknown as { amountMinor?: unknown }).amountMinor).toBeUndefined();
  });

  it('converges exact checkout replay and rejects conflicting idempotency reuse', async () => {
    const service = createService();
    const first = await service.createOrder(USER_ID, 'client-key-002', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const replay = await service.createOrder(USER_ID, 'client-key-002', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    expect(replay.order.id).toBe(first.order.id);
    expect(replay.created).toBe(false);
    await expect(service.createOrder(USER_ID, 'client-key-002', {
      planVersionId: '55555555-5555-4555-8555-555555555555',
      priceId: PRICE_ID,
    })).rejects.toBeInstanceOf(ConflictException);
  });

  it('scopes the same client idempotency key to the authenticated owner', async () => {
    const service = createService();
    const first = await service.createOrder(USER_ID, 'client-key-003', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const second = await service.createOrder(OTHER_USER_ID, 'client-key-003', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    expect(second.order.id).not.toBe(first.order.id);
  });

  it('lists only owned order summaries, newest first, with bounded pagination', async () => {
    const service = createService();
    const a = await service.createOrder(USER_ID, 'history-key-001', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const b = await service.createOrder(USER_ID, 'history-key-002', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    await service.createOrder(OTHER_USER_ID, 'history-key-003', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const first = await service.listOrders(USER_ID, 1, 0);
    const next = await service.listOrders(USER_ID, 1, first.nextOffset!);
    expect(first.nextOffset).toBe(1);
    expect(next.nextOffset).toBeNull();
    expect([first.items[0].id, next.items[0].id]).toEqual([a.order.id, b.order.id].sort().reverse());
    expect(first.items[0]).not.toHaveProperty('attempt');
    expect(JSON.stringify(first)).not.toMatch(/userId|requestHash|idempotencyKeyHash|providerReference/iu);
    await expect(service.listOrders(USER_ID, 51)).rejects.toMatchObject({ response: { code: 'PAYMENT_HISTORY_PAGE_INVALID' } });
  });

  it('creates one open payment attempt under double-click and replays it without a second provider call', async () => {
    const provider = new TestPaymentProvider();
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'client-key-004', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    const attempts = await Promise.all([
      service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-001'),
      service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-001'),
    ]);

    expect(new Set(attempts.map((item) => item.id)).size).toBe(1);
    expect(attempts[0].status).toBe('PENDING');
    expect(provider.calls).toBe(1);
  });

  it('does not create a second attempt for a different key while the first attempt is open', async () => {
    const provider = new TestPaymentProvider();
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'client-key-005', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    const first = await service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-002');
    const second = await service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-003');

    expect(second.id).toBe(first.id);
    expect(provider.calls).toBe(1);
  });

  it('records a provider failure and permits a new attempt only after the failed attempt is terminal', async () => {
    const provider = new TestPaymentProvider();
    provider.shouldFail = true;
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'client-key-009', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    await expect(service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-006')).rejects.toMatchObject({
      response: { code: 'PAYMENT_PROVIDER_UNAVAILABLE' },
    });
    provider.shouldFail = false;
    const retry = await service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-007');

    expect(retry.status).toBe('PENDING');
    expect(provider.calls).toBe(2);
    await expect(service.getAttempt(USER_ID, retry.id)).resolves.toMatchObject({ status: 'PENDING' });
  });

  it('does not create another PayOS link when an earlier provider response was lost', async () => {
    const provider = Object.assign(new TestPaymentProvider(), { code: 'payos', shouldFail: true });
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'uncertain-order-key', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    await expect(service.createPaymentAttempt(USER_ID, order.id, 'uncertain-attempt-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    provider.shouldFail = false;
    await expect(service.createPaymentAttempt(USER_ID, order.id, 'uncertain-attempt-2'))
      .rejects.toMatchObject({ response: { code: 'PAYMENT_RECONCILIATION_REQUIRED' } });
    expect(provider.calls).toBe(1);
  });

  it('serializes PayOS checkout across different orders for one owner but not other users', async () => {
    const provider = Object.assign(new TestPaymentProvider(), { code: 'payos' });
    const service = createService(provider);
    const a = await service.createOrder(USER_ID, 'cross-order-001', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const b = await service.createOrder(USER_ID, 'cross-order-002', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const other = await service.createOrder(OTHER_USER_ID, 'cross-order-003', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const attempts = await Promise.allSettled([
      service.createPaymentAttempt(USER_ID, a.order.id, 'cross-attempt-001'),
      service.createPaymentAttempt(USER_ID, b.order.id, 'cross-attempt-002'),
    ]);
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const failure = attempts.find(result => result.status === 'rejected');
    expect(failure).toMatchObject({ reason: { response: { code: 'PAYMENT_RECONCILIATION_REQUIRED' } } });
    expect(provider.calls).toBe(1);
    await expect(service.createPaymentAttempt(OTHER_USER_ID, other.order.id, 'cross-attempt-003')).resolves.toMatchObject({ status: 'PENDING' });
    expect(provider.calls).toBe(2);
  });

  it('does not automatically create another PayOS link after local expiry', async () => {
    let now = new Date(NOW);
    const provider = Object.assign(new TestPaymentProvider(), { code: 'payos' });
    const service = new MembershipPaymentService(
      new InMemoryMembershipPaymentRepository({ catalog: [catalog] }),
      provider,
      new MembershipAuthorizationService(new InMemoryMembershipRepository()),
      () => new Date(now),
    );
    const { order } = await service.createOrder(USER_ID, 'payos-expired-order', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    await service.createPaymentAttempt(USER_ID, order.id, 'payos-expired-attempt-1');
    now = new Date(NOW.getTime() + 15 * 60 * 1000);
    await expect(service.createPaymentAttempt(USER_ID, order.id, 'payos-expired-attempt-2'))
      .rejects.toMatchObject({ response: { code: 'PAYMENT_RECONCILIATION_REQUIRED' } });
    expect(provider.calls).toBe(1);
  });

  it('rejects an amount mismatch returned by the provider adapter without exposing provider details', async () => {
    const provider = new TestPaymentProvider();
    provider.amountMinorOverride = 1n;
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'client-key-010', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    await expect(service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-008')).rejects.toMatchObject({
      response: { code: 'PAYMENT_PROVIDER_RESPONSE_INVALID' },
    });
    await expect(service.getOrder(USER_ID, order.id)).resolves.toMatchObject({
      attempt: { status: 'FAILED' },
    });
  });

  it('expires an open attempt at the exact server boundary before creating a retry', async () => {
    let now = new Date(NOW);
    const provider = new TestPaymentProvider();
    const service = new MembershipPaymentService(
      new InMemoryMembershipPaymentRepository({ catalog: [catalog] }),
      provider,
      new MembershipAuthorizationService(new InMemoryMembershipRepository()),
      () => new Date(now),
    );
    const { order } = await service.createOrder(USER_ID, 'client-key-011', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const first = await service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-009');

    now = new Date(NOW.getTime() + 15 * 60 * 1000);
    const retry = await service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-010');

    expect(retry.id).not.toBe(first.id);
    expect(provider.calls).toBe(2);
    await expect(service.getAttempt(USER_ID, first.id)).resolves.toMatchObject({ status: 'EXPIRED' });
  });

  it('reports a provider-paid local-pending discrepancy without changing local payment state', async () => {
    const provider = Object.assign(new TestPaymentProvider(), {
      inspectCheckout: async () => ({
        status: 'PAID' as const, amountMinor: 125000n, amountPaidMinor: 125000n, amountRemainingMinor: 0n,
      }),
    });
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'inspect-order-key', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const attempt = await service.createPaymentAttempt(USER_ID, order.id, 'inspect-attempt-key');
    await expect(service.inspectPaymentAttempt(USER_ID, attempt.id)).resolves.toMatchObject({
      localStatus: 'PENDING', providerStatus: 'PAID', needsReview: true, readOnly: true,
    });
    await expect(service.getAttempt(USER_ID, attempt.id)).resolves.toMatchObject({ status: 'PENDING' });
    await expect(service.inspectPaymentAttempt(OTHER_USER_ID, attempt.id))
      .rejects.toMatchObject({ response: { code: 'PAYMENT_ATTEMPT_NOT_FOUND' } });
  });

  it('constructs stable recovery evidence only from an exact bound provider-paid transfer', async () => {
    let amountPaidMinor = 125000n;
    const provider = Object.assign(new TestPaymentProvider(), {
      code: 'payos',
      inspectCheckout: async () => ({
        status: 'PAID' as const, amountMinor: 125000n, amountPaidMinor, amountRemainingMinor: 0n,
        settledAt: new Date(NOW),
      }),
    });
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'recover-order-key', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const attempt = await service.createPaymentAttempt(USER_ID, order.id, 'recover-attempt-key');
    const evidence = await service.prepareRecoveryEvidence(USER_ID, attempt.id, OTHER_USER_ID);
    expect(evidence).toMatchObject({
      providerCode: 'payos', eventType: 'PAYMENT_SUCCEEDED', orderReference: order.id,
      amountMinor: 125000n, occurredAt: NOW, sanitizedFact: { source: 'SIGNED_PROVIDER_LOOKUP', adminId: OTHER_USER_ID },
    });
    expect((await service.prepareRecoveryEvidence(USER_ID, attempt.id, USER_ID)).payloadHash).toBe(evidence.payloadHash);
    amountPaidMinor = 125001n;
    await expect(service.prepareRecoveryEvidence(USER_ID, attempt.id, OTHER_USER_ID))
      .rejects.toMatchObject({ response: { code: 'PAYMENT_RECOVERY_REVIEW_REQUIRED' } });
    expect((await service.getAttempt(USER_ID, attempt.id)).status).toBe('PENDING');
  });

  it('releases only a verified terminal unpaid link and permits another attempt', async () => {
    let paid = 1n;
    const provider = Object.assign(new TestPaymentProvider(), {
      code: 'payos',
      inspectCheckout: async () => ({
        status: 'EXPIRED' as const, amountMinor: 125000n,
        amountPaidMinor: paid, amountRemainingMinor: 125000n - paid,
      }),
    });
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'release-order-key', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const attempt = await service.createPaymentAttempt(USER_ID, order.id, 'release-attempt-key');
    await expect(service.releaseUnpaidPaymentAttempt(USER_ID, attempt.id, OTHER_USER_ID))
      .rejects.toMatchObject({ response: { code: 'PAYMENT_RECOVERY_REVIEW_REQUIRED' } });
    paid = 0n;
    await expect(service.releaseUnpaidPaymentAttempt(USER_ID, attempt.id, OTHER_USER_ID))
      .resolves.toMatchObject({ status: 'CANCELLED', checkoutUrl: null });
    await expect(service.releaseUnpaidPaymentAttempt(USER_ID, attempt.id, OTHER_USER_ID))
      .resolves.toMatchObject({ status: 'CANCELLED' });
    const next = await service.createPaymentAttempt(USER_ID, order.id, 'release-attempt-next');
    expect(next.id).not.toBe(attempt.id);
    expect(provider.calls).toBe(2);
  });

  it('keeps order and attempt reads owner-scoped and rejects a key reused for another order', async () => {
    const service = createService();
    const first = await service.createOrder(USER_ID, 'client-key-012', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const second = await service.createOrder(USER_ID, 'client-key-013', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    const attempt = await service.createPaymentAttempt(USER_ID, first.order.id, 'attempt-key-011');

    await expect(service.getOrder(OTHER_USER_ID, first.order.id)).rejects.toMatchObject({
      response: { code: 'PAYMENT_ORDER_NOT_FOUND' },
    });
    await expect(service.getAttempt(OTHER_USER_ID, attempt.id)).rejects.toMatchObject({
      response: { code: 'PAYMENT_ATTEMPT_NOT_FOUND' },
    });
    await expect(service.createPaymentAttempt(USER_ID, second.order.id, 'attempt-key-011'))
      .rejects.toMatchObject({ response: { code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED' } });
  });

  it('fails safely when the provider is disabled and never grants entitlement', async () => {
    const provider: MembershipPaymentProvider = {
      code: 'disabled',
      isAvailable: () => false,
      getCapabilities: () => ({ available: false, qrAvailable: false, provider: null }),
      createCheckout: async () => {
        throw new MembershipPaymentProviderError('DISABLED', false);
      },
    };
    const service = createService(provider);
    const { order } = await service.createOrder(USER_ID, 'client-key-006', { planVersionId: PLAN_ID, priceId: PRICE_ID });

    await expect(service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-004'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.getOrder(USER_ID, order.id)).resolves.toMatchObject({
      status: 'PENDING_PAYMENT',
      attempt: { status: 'FAILED' },
    });
  });

  it('rejects a second paid membership purchase while current membership is active', async () => {
    const membership = new InMemoryMembershipRepository({
      plans: [plan],
      subscriptions: [{
        id: '66666666-6666-4666-8666-666666666666',
        userId: USER_ID,
        planVersionId: PLAN_ID,
        status: 'ACTIVE',
        source: 'ADMIN_GRANT',
        startsAt: new Date('2026-09-01T00:00:00.000Z'),
        endsAt: new Date('2026-11-01T00:00:00.000Z'),
        cancelledAt: null,
        revokedAt: null,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      }],
    });
    const service = new MembershipPaymentService(
      new InMemoryMembershipPaymentRepository({ catalog: [catalog] }),
      new TestPaymentProvider(),
      new MembershipAuthorizationService(membership),
      () => new Date(NOW),
    );

    await expect(service.createOrder(USER_ID, 'client-key-007', { planVersionId: PLAN_ID, priceId: PRICE_ID }))
      .rejects.toMatchObject({ response: { code: 'MEMBERSHIP_CHANGE_NOT_SUPPORTED' } });
  });

  it('allows a new order only for renewal of the same active purchased plan', async () => {
    const membership = new InMemoryMembershipRepository({
      plans: [plan],
      subscriptions: [{
        id: '66666666-6666-4666-8666-666666666666',
        userId: USER_ID,
        planVersionId: PLAN_ID,
        status: 'ACTIVE',
        source: 'PURCHASE',
        startsAt: new Date('2026-09-01T00:00:00.000Z'),
        endsAt: new Date('2026-11-01T00:00:00.000Z'),
        cancelledAt: null,
        revokedAt: null,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T00:00:00.000Z'),
      }],
    });
    const service = createService(new TestPaymentProvider(),
      new InMemoryMembershipPaymentRepository({ catalog: [catalog] }), membership);
    await expect(service.createOrder(USER_ID, 'renew-order-key-001', { planVersionId: PLAN_ID, priceId: PRICE_ID }))
      .resolves.toMatchObject({ order: { status: 'PENDING_PAYMENT' } });
    await expect(service.createOrder(USER_ID, 'renew-order-key-002', {
      planVersionId: '55555555-5555-4555-8555-555555555555', priceId: PRICE_ID,
    })).rejects.toMatchObject({ response: { code: 'MEMBERSHIP_CHANGE_NOT_SUPPORTED' } });
  });

  it('does not consume contribution credit or create a membership row', async () => {
    const paymentRepository = new InMemoryMembershipPaymentRepository({ catalog: [catalog] });
    const service = new MembershipPaymentService(
      paymentRepository,
      new TestPaymentProvider(),
      new MembershipAuthorizationService(new InMemoryMembershipRepository()),
      () => new Date(NOW),
    );
    const { order } = await service.createOrder(USER_ID, 'client-key-008', { planVersionId: PLAN_ID, priceId: PRICE_ID });
    await service.createPaymentAttempt(USER_ID, order.id, 'attempt-key-005');

    expect(paymentRepository.snapshot().orders).toHaveLength(1);
    expect(paymentRepository.snapshot().attempts).toHaveLength(1);
    expect(paymentRepository.snapshot().subscriptions).toHaveLength(0);
  });
});
