import type { BusinessId, OrderId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import { ON_ACCOUNT_TENDER } from '@ocopus/domain';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import {
  assertOnAccountTenderShape,
  chargeOnAccountTx,
  onAccountOfflineRefused,
  type OnAccountOutcome,
} from 'src/lib/receivables';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import type { PaymentRequestContext, Tx } from './payment-tx.types';
import type { TenderShape } from './tender-rules';

/**
 * RX-31: an `on_account` tender is online only (`ON_ACCOUNT_OFFLINE_NOT_ALLOWED`)
 * and carries no tip, cash handed over or split share. The customer, the
 * limit and the due date are checked in the transaction (`chargeOnAccountTx`).
 */
export function assertOnAccountTender(t: TenderShape, offline?: unknown): void {
  if (t.method !== ON_ACCOUNT_TENDER) return;
  if (offline) throw onAccountOfflineRefused();
  assertOnAccountTenderShape(t);
}

/** RX-31: a valid IANA zone, else UTC (the due date's calendar). */
export function tzOrUtc(tz: string | null | undefined): string {
  return tz && isValidTimeZone(tz) ? tz : 'UTC';
}

/** The locked order as the on-account charge reads it. */
export interface OnAccountOrder {
  currency: string;
  customerId: string | null;
  dueDate?: Date | null;
}

/** One on-account tender, on the locked order. */
export interface OnAccountTender {
  businessId: BusinessId;
  orderId: OrderId;
  method: string;
  amount: number;
  /** The balance left once this payment lands. */
  newBalance: number;
  order: OnAccountOrder;
  context?: PaymentRequestContext;
  offline?: OfflineContext;
}

/** The rest of the bill goes on account, never a part of it. */
function assertWholeBalance(newBalance: number): void {
  // The bill is invoiced by this payment, so its Debtors debit (the books)
  // and the customer's receivable start together.
  if (newBalance > 0.004) {
    throw new BadRequestException({
      code: 'ON_ACCOUNT_TENDER_INVALID',
      message:
        'Put the whole balance on account, or take the rest another way first.',
    });
  }
}

/**
 * RX-31: putting the bill on the customer's account is checked against
 * their credit limit under the customer's row lock (after the order's, the
 * order every money writer takes), in this transaction. Online only. Null
 * for any other tender.
 */
export async function chargeOnAccountTender(
  tx: Tx,
  t: OnAccountTender,
): Promise<OnAccountOutcome | null> {
  if (t.method !== ON_ACCOUNT_TENDER) return null;
  if (t.offline) throw onAccountOfflineRefused();
  assertWholeBalance(t.newBalance);
  const biz = await tx.business.findUnique({
    where: { id: t.businessId },
    select: { timezone: true },
  });
  return chargeOnAccountTx(tx, {
    currency: t.order.currency,
    businessId: t.businessId,
    orderId: t.orderId,
    customerId: t.order.customerId,
    amount: t.amount,
    existingDueDate: t.order.dueDate ?? null,
    timeZone: tzOrUtc(biz?.timezone),
    role: t.context?.actorRole ?? null,
  });
}
