import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  MembershipPaymentProviderError,
  type CreateMembershipCheckoutInput,
  type CreatedMembershipCheckout,
  type MembershipPaymentCapabilities,
  type MembershipPaymentProvider,
  type InspectMembershipCheckoutInput,
  type MembershipProviderInspection,
} from './membership.payment-provider';
import {
  isSafeMinorAmount,
  MEMBERSHIP_PAYMENT_CURRENCY,
} from './membership.payment.types';

const PAYOS_CREATE_PATH = '/v2/payment-requests';
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_TEXT = 512;

export interface PayOsPaymentProviderConfig {
  apiUrl?: string;
  clientId?: string;
  apiKey?: string;
  checksumKey?: string;
  qrEnabled: boolean;
  timeoutMs?: number;
  fetcher?: PayOsPaymentFetcher;
  lookupFetcher?: PayOsLookupFetcher;
}

export interface PayOsPaymentRequestInit {
  method: 'POST';
  redirect: 'error';
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

export interface PayOsPaymentHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type PayOsPaymentFetcher = (
  url: string,
  init: PayOsPaymentRequestInit,
) => Promise<PayOsPaymentHttpResponse>;

export type PayOsLookupFetcher = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal; redirect: 'error' },
) => Promise<PayOsPaymentHttpResponse>;

export interface PayOsCreatePaymentPayload {
  orderCode: number;
  amount: number;
  description: string;
  cancelUrl: string;
  returnUrl: string;
  expiredAt: number;
  signature: string;
}

export class PayOsMembershipPaymentProvider implements MembershipPaymentProvider {
  readonly code = 'payos';
  private readonly fetcher: PayOsPaymentFetcher;
  private readonly timeoutMs: number;

  constructor(private readonly config: PayOsPaymentProviderConfig) {
    this.fetcher = config.fetcher ?? defaultPayOsFetcher;
    this.timeoutMs = Number.isInteger(config.timeoutMs) && config.timeoutMs! > 0
      ? config.timeoutMs!
      : DEFAULT_TIMEOUT_MS;
  }

  isAvailable(): boolean {
    return this.getCapabilities().available;
  }

  getCapabilities(): MembershipPaymentCapabilities {
    const available = this.isConfigured();
    return {
      available,
      qrAvailable: available,
      provider: available ? this.code : null,
    };
  }

  async createCheckout(input: CreateMembershipCheckoutInput): Promise<CreatedMembershipCheckout> {
    if (!this.isConfigured()) throw new MembershipPaymentProviderError('UNAVAILABLE', false);
    assertCheckoutInput(input);

    const orderCode = derivePayOsOrderCode(input.localAttemptReference);
    const payload = buildPayOsCreatePaymentPayload(input, this.config.checksumKey!, orderCode);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(`${new URL(this.config.apiUrl!).origin}${PAYOS_CREATE_PATH}`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          'x-client-id': this.config.clientId!,
          'x-api-key': this.config.apiKey!,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) throw new MembershipPaymentProviderError('REJECTED', true);
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        if (controller.signal.aborted) throw new MembershipPaymentProviderError('TIMEOUT', true);
        throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
      }
      return parsePayOsCheckoutResponse(body, input, orderCode, this.config.checksumKey!);
    } catch (error) {
      if (error instanceof MembershipPaymentProviderError) throw error;
      if (controller.signal.aborted) throw new MembershipPaymentProviderError('TIMEOUT', true);
      throw new MembershipPaymentProviderError('UNAVAILABLE', true);
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Read-only provider comparison. Never creates a payment or grants entitlement. */
  async inspectCheckout(input: InspectMembershipCheckoutInput): Promise<MembershipProviderInspection> {
    if (!this.isConfigured()) throw new MembershipPaymentProviderError('UNAVAILABLE', false);
    if (!/^cdn-mpay-[a-z0-9-]{1,120}$/iu.test(input.localAttemptReference) ||
        !isSafeMinorAmount(input.amountMinor) || input.currency !== MEMBERSHIP_PAYMENT_CURRENCY) {
      throw new MembershipPaymentProviderError('INVALID_REQUEST', false);
    }
    const orderCode = derivePayOsOrderCode(input.localAttemptReference);
    // Use only the persisted reference, or the same deterministic code sent at creation.
    const reference = input.providerReference === null ? String(orderCode) : boundedReference(input.providerReference);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const fetcher = this.config.lookupFetcher ?? ((url, init) => globalThis.fetch(url, init));
      const response = await fetcher(`${new URL(this.config.apiUrl!).origin}${PAYOS_CREATE_PATH}/${encodeURIComponent(reference)}`, {
        method: 'GET', redirect: 'error', signal: controller.signal,
        headers: { 'x-client-id': this.config.clientId!, 'x-api-key': this.config.apiKey! },
      });
      if (!response.ok) throw new MembershipPaymentProviderError('REJECTED', true);
      const root = asRecord(await response.json());
      if (root.code !== '00' || ('success' in root && root.success !== true)) {
        throw new MembershipPaymentProviderError('REJECTED', false);
      }
      const data = asRecord(root.data);
      verifyPayOsResponseSignature(data, root.signature, this.config.checksumKey!, true);
      const identity = boundedReference(data.id);
      const amountMinor = parseResponseAmount(data.amount);
      const amountPaidMinor = parseNonNegativeAmount(data.amountPaid);
      const amountRemainingMinor = parseNonNegativeAmount(data.amountRemaining);
      const status = data.status;
      if (data.orderCode !== orderCode ||
          (input.providerReference !== null && identity !== input.providerReference) ||
          amountMinor !== input.amountMinor ||
          (data.currency !== undefined && data.currency !== MEMBERSHIP_PAYMENT_CURRENCY) ||
          amountRemainingMinor !== (amountPaidMinor >= amountMinor ? 0n : amountMinor - amountPaidMinor) ||
          (status !== 'PENDING' && status !== 'PROCESSING' && status !== 'PAID' &&
           status !== 'CANCELLED' && status !== 'EXPIRED') ||
          (status === 'PAID' && amountPaidMinor < amountMinor)) {
        throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
      }
      const settledAt = status === 'PAID' && amountPaidMinor === amountMinor
        ? exactTransferTime(data.transactions, amountMinor)
        : undefined;
      return { status, amountMinor, amountPaidMinor, amountRemainingMinor, ...(settledAt ? { settledAt } : {}) };
    } catch (error) {
      if (error instanceof MembershipPaymentProviderError) throw error;
      if (controller.signal.aborted) throw new MembershipPaymentProviderError('TIMEOUT', true);
      throw new MembershipPaymentProviderError('UNAVAILABLE', true);
    } finally {
      clearTimeout(timeout);
    }
  }

  private isConfigured(): boolean {
    return this.config.qrEnabled === true
      && typeof this.config.apiUrl === 'string'
      && isPayOsApiUrl(this.config.apiUrl)
      && nonEmpty(this.config.clientId)
      && nonEmpty(this.config.apiKey)
      && nonEmpty(this.config.checksumKey);
  }
}

export function buildPayOsCreatePaymentPayload(
  input: CreateMembershipCheckoutInput,
  checksumKey: string,
  orderCode: number,
): PayOsCreatePaymentPayload {
  const amount = Number(input.amountMinor);
  const expiredAt = Math.floor(input.expiresAt.getTime() / 1000);
  const signature = createPayOsPaymentSignature({
    amount,
    cancelUrl: input.cancelUrl,
    description: input.description,
    orderCode,
    returnUrl: input.returnUrl,
  }, checksumKey);
  return {
    orderCode,
    amount,
    description: input.description,
    cancelUrl: input.cancelUrl,
    returnUrl: input.returnUrl,
    expiredAt,
    signature,
  };
}

export function createPayOsPaymentSignature(
  input: Omit<PayOsCreatePaymentPayload, 'signature' | 'expiredAt'>,
  checksumKey: string,
): string {
  const canonical = [
    `amount=${input.amount}`,
    `cancelUrl=${input.cancelUrl}`,
    `description=${input.description}`,
    `orderCode=${input.orderCode}`,
    `returnUrl=${input.returnUrl}`,
  ].join('&');
  return createHmac('sha256', checksumKey).update(canonical, 'utf8').digest('hex');
}

function parsePayOsCheckoutResponse(
  value: unknown,
  input: CreateMembershipCheckoutInput,
  expectedOrderCode: number,
  checksumKey: string,
): CreatedMembershipCheckout {
  const root = asRecord(value);
  // The PayOS create-link response documents code/desc/data/signature, not success.
  // Retain support for the legacy envelope and reject an explicit non-true flag.
  if (root.code !== '00' || ('success' in root && root.success !== true)) {
    throw new MembershipPaymentProviderError('REJECTED', false);
  }
  const data = asRecord(root.data);
  verifyPayOsResponseSignature(data, root.signature, checksumKey);
  if (data.orderCode !== expectedOrderCode || data.status !== 'PENDING') {
    throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  }
  const providerReference = boundedReference(data.paymentLinkId);
  const checkoutUrl = boundedHttpsUrl(data.checkoutUrl);
  const amountMinor = parseResponseAmount(data.amount);
  const currency = data.currency;
  if (amountMinor !== input.amountMinor || currency !== MEMBERSHIP_PAYMENT_CURRENCY) {
    throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  }
  return { providerReference, checkoutUrl, amountMinor, currency };
}

/** PayOS payment-requests signatures use sorted keys; transaction arrays retain their order. */
function verifyPayOsResponseSignature(
  data: Record<string, unknown>,
  signature: unknown,
  checksumKey: string,
  allowTransactions = false,
): void {
  const invalid = () => new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  if (typeof signature !== 'string' || !/^[0-9a-f]{64}$/iu.test(signature)) throw invalid();
  const keys = Object.keys(data).sort();
  if (keys.length === 0 || keys.length > 64) throw invalid();
  const canonical = keys.map((key) => {
    const value = data[key];
    if (!/^[A-Za-z][A-Za-z0-9]*$/u.test(key)) throw invalid();
    if (value === null || value === undefined || value === 'null' || value === 'undefined') return `${key}=`;
    if (allowTransactions && key === 'transactions' && Array.isArray(value)) {
      if (value.length > 1000) throw invalid();
      const sorted = value.map((entry: unknown) => {
        const item = asRecord(entry);
        const itemKeys = Object.keys(item).sort();
        if (itemKeys.length > 64) throw invalid();
        return Object.fromEntries(itemKeys.map((name) => {
          const field = item[name];
          if (!/^[A-Za-z][A-Za-z0-9]*$/u.test(name) ||
              (field !== null && typeof field !== 'string' && typeof field !== 'number' && typeof field !== 'boolean') ||
              (typeof field === 'number' && !Number.isFinite(field)) ||
              (typeof field === 'string' && field.length > 8192)) throw invalid();
          return [name, field];
        }));
      });
      return `${key}=${JSON.stringify(sorted)}`;
    }
    if (
      (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') ||
      (typeof value === 'number' && !Number.isFinite(value)) ||
      (typeof value === 'string' && value.length > 8192)
    ) throw invalid();
    return `${key}=${String(value)}`;
  }).join('&');
  const expected = createHmac('sha256', checksumKey).update(canonical, 'utf8').digest();
  const actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalid();
}

function assertCheckoutInput(input: CreateMembershipCheckoutInput): void {
  if (
    typeof input.localAttemptReference !== 'string' ||
    !/^cdn-mpay-[a-z0-9-]{1,120}$/iu.test(input.localAttemptReference) ||
    !isSafeMinorAmount(input.amountMinor) ||
    input.currency !== MEMBERSHIP_PAYMENT_CURRENCY ||
    !boundedText(input.description) ||
    !Number.isFinite(input.expiresAt.getTime()) ||
    !isSafeRedirectUrl(input.returnUrl) ||
    !isSafeRedirectUrl(input.cancelUrl)
  ) {
    throw new MembershipPaymentProviderError('INVALID_REQUEST', false);
  }
}

function derivePayOsOrderCode(localAttemptReference: string): number {
  const digest = createHash('sha256').update(localAttemptReference, 'utf8').digest('hex');
  const value = BigInt(`0x${digest.slice(0, 12)}`) % 900_000_000_000n + 100_000_000_000n;
  return Number(value);
}

// Refuse to infer a settlement time from the lookup time or a partial transfer.
function exactTransferTime(value: unknown, expectedAmount: bigint): Date | undefined {
  if (!Array.isArray(value) || value.length !== 1) return undefined;
  const transaction = asRecord(value[0]);
  if (typeof transaction.amount !== 'number' || !Number.isSafeInteger(transaction.amount) ||
      BigInt(transaction.amount) !== expectedAmount ||
      typeof transaction.reference !== 'string' || !transaction.reference.trim() ||
      typeof transaction.transactionDateTime !== 'string') return undefined;
  const timestamp = transaction.transactionDateTime;
  // PayOS local timestamps are interpreted explicitly in Vietnam time.
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(timestamp)
    ? timestamp.replace(' ', 'T') + '+07:00'
    : timestamp;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(iso)) return undefined;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function parseNonNegativeAmount(value: unknown): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
}

function parseResponseAmount(value: unknown): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === 'string' && /^\d{1,16}$/u.test(value)) return BigInt(value);
  throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
}

function boundedReference(value: unknown): string {
  if (!boundedText(value) || !/^[a-z0-9][a-z0-9._:-]{0,199}$/iu.test(value as string)) {
    throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  }
  return value as string;
}

function boundedHttpsUrl(value: unknown): string {
  if (!boundedText(value)) throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  let url: URL;
  try {
    url = new URL(value as string);
  } catch {
    throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  }
  // Match the trusted checkout hosts used by the EduAI PayOS adapter.
  if (
    url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
    (url.hostname !== 'pay.payos.vn' && url.hostname !== 'next.pay.payos.vn')
  ) {
    throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  }
  return url.toString();
}

function isSafeRedirectUrl(value: unknown): boolean {
  if (!boundedText(value)) return false;
  try {
    const url = new URL(value as string);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

function isPayOsApiUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && url.hostname.toLowerCase() === 'api-merchant.payos.vn'
      && !url.port
      && url.pathname === '/'
      && !url.username
      && !url.password
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

function boundedText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MembershipPaymentProviderError('MALFORMED_RESPONSE', false);
  }
  return value as Record<string, unknown>;
}

const defaultPayOsFetcher: PayOsPaymentFetcher = (url, init) => globalThis.fetch(url, init);
