import type { MembershipPaymentProvider } from '../membership/membership.payment-provider';
import { AiPurchasedCreditError } from './ai.purchased-credit';
import type { PostgresAiPurchasedCreditRepository } from './ai.purchased-credit.repository';

/** Internal candidate only; not registered or publicly exposed. */
export class AiPurchasedCreditCheckout {
  constructor(private readonly repository:PostgresAiPurchasedCreditRepository,
    private readonly provider:MembershipPaymentProvider) {}
  async reconcile(ownerId:string,orderId:string) {
    const order=await this.repository.getOrder(ownerId,orderId);
    if(!order||!order.providerReference||!['PENDING','PAID'].includes(order.status)||
        this.provider.code!=='payos'||!this.provider.isAvailable()||!this.provider.inspectCheckout) {
      throw new AiPurchasedCreditError('CREDIT_CONFLICT');
    }
    const inspection=await this.provider.inspectCheckout({localAttemptReference:order.localAttemptReference,
      providerReference:order.providerReference,amountMinor:order.amountMinor,currency:'VND'});
    if(inspection.status!=='PAID'||inspection.amountMinor!==order.amountMinor||
        inspection.amountPaidMinor!==order.amountMinor||inspection.amountRemainingMinor!==0n||
        !(inspection.settledAt instanceof Date)||!Number.isFinite(inspection.settledAt.getTime())) {
      throw new AiPurchasedCreditError('CREDIT_CONFLICT');
    }
    return this.repository.settleVerifiedOrder({ownerId,orderId,providerReference:order.providerReference,
      amountMinor:order.amountMinor,settledAt:inspection.settledAt});
  }
}
