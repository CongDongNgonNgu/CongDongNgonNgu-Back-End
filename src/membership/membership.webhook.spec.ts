import { describe, expect, it } from '@jest/globals';
import { createHmac } from 'node:crypto';
import { PayOsMembershipWebhookVerifier, MembershipWebhookValidationError } from './membership.webhook';

const SECRET = 'webhook-test-secret';

function makePayload(dataOverrides: Record<string, unknown> = {}): Record<string, unknown> {
  const data: Record<string, unknown> = {
    orderCode: '123456789',
    amount: 125000,
    description: 'cdn-mpay-test-reference',
    reference: 'bank-ref-1',
    transactionDateTime: '2026-10-01T12:00:00+07:00',
    currency: 'VND',
    paymentLinkId: 'payment-link-1',
    code: '00',
    desc: 'OK',
    ...dataOverrides,
  };
  const canonical = Object.keys(data)
    .sort((left, right) => left.localeCompare(right))
    .map((key) => `${key}=${data[key] ?? ''}`)
    .join('&');
  return {
    code: data.code === '00' ? '00' : '01',
    desc: data.code === '00' ? 'OK' : 'Failed',
    success: data.code === '00',
    data,
    signature: createHmac('sha256', SECRET).update(canonical, 'utf8').digest('hex'),
  };
}

describe('PayOsMembershipWebhookVerifier', () => {
  it('verifies the sorted HMAC data contract and emits bounded canonical facts', () => {
    const result = new PayOsMembershipWebhookVerifier(SECRET).verify(makePayload());

    expect(result).toMatchObject({
      providerCode: 'payos',
      eventType: 'PAYMENT_SUCCEEDED',
      providerReference: 'payment-link-1',
      amountMinor: 125000n,
      currency: 'VND',
    });
    expect(result.payloadHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.sanitizedFact).not.toHaveProperty('signature');
  });

  it('rejects missing/altered signatures and invalid monetary facts', () => {
    const verifier = new PayOsMembershipWebhookVerifier(SECRET);
    const missing = makePayload();
    delete missing.signature;
    expect(() => verifier.verify(missing)).toThrow(MembershipWebhookValidationError);

    const altered = makePayload();
    altered.signature = '0'.repeat(64);
    expect(() => verifier.verify(altered)).toThrow('Webhook signature is invalid');

    expect(() => verifier.verify(makePayload({ amount: '0' }))).toThrow('Webhook event is invalid');
  });

  it('requires a signed payment status before accepting an envelope', () => {
    const verifier = new PayOsMembershipWebhookVerifier(SECRET);
    const payload = makePayload({ code: undefined });
    expect(() => verifier.verify({ ...payload, code: '00', success: true }))
      .toThrow(MembershipWebhookValidationError);
    expect(() => verifier.verify(makePayload({ code: '' })))
      .toThrow(MembershipWebhookValidationError);
  });

  it('rejects contradictory unsigned envelope fields without changing signed facts', () => {
    const verifier = new PayOsMembershipWebhookVerifier(SECRET);
    const failed = makePayload({ code: '01' });
    expect(() => verifier.verify({ ...failed, code: '00', success: true }))
      .toThrow(MembershipWebhookValidationError);
    const paid = makePayload();
    expect(() => verifier.verify({ ...paid, code: '01', success: false }))
      .toThrow(MembershipWebhookValidationError);
    expect(() => verifier.verify({ ...paid, success: false }))
      .toThrow(MembershipWebhookValidationError);
    expect(verifier.verify(paid).sanitizedFact.providerStatusCode).toBe('00');
    expect(verifier.verify(failed).sanitizedFact.providerStatusCode).toBe('01');
  });

  it('classifies an explicitly failed provider event without treating it as settlement', () => {
    const result = new PayOsMembershipWebhookVerifier(SECRET).verify(makePayload({ code: '01' }));
    expect(result.eventType).toBe('PAYMENT_FAILED');
  });
});
