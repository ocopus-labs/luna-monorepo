import { BadRequestException } from '@nestjs/common';
import { assertStoredValueTenderShape } from 'src/lib/stored-value';
import { roundMoney, tipFromRequest } from 'src/lib/payments';
import type { InstantSaleTender } from 'src/lib/orders/instant-sale';
import type { OfflineContext } from 'src/lib/sync/offline-context';
import { assertManualMethod } from './tender-rules';
import { assertCreditTender } from './return-credit-tender';
import { assertOnAccountTender } from './on-account-tender';

/** Cash handed over that doesn't cover the tender and its tip. */
function cashShort(t: InstantSaleTender): boolean {
  if (t.method !== 'cash') return false;
  if (t.cashReceived === undefined || t.cashReceived === null) return false;
  return (
    roundMoney(t.cashReceived - t.amount - tipFromRequest(t.tipAmount)) < 0
  );
}

/** OFF-06: card terminal or UPI details on the tender. */
function hasOfflineTenderDetails(t: InstantSaleTender): boolean {
  return (
    t.cardLast4 !== undefined ||
    t.approvalCode !== undefined ||
    t.upiReference !== undefined
  );
}

/** The sale was captured offline on a device (not a synced online sale). */
function capturedOffline(offline: OfflineContext | undefined): boolean {
  return !!offline && !offline.online;
}

/**
 * ORD-3: one instant-sale tender before the transaction: a method staff may
 * record (never a gateway or the app), the return-credit, on-account and
 * stored-value shapes, cash handed over covers its amount and tip, and the
 * offline-only card and UPI details ride only an offline sync command.
 */
export function assertInstantSaleTender(
  t: InstantSaleTender,
  offline: OfflineContext | undefined,
): void {
  assertManualMethod(t.method);
  assertCreditTender(t, offline);
  assertOnAccountTender(t, offline);
  assertStoredValueTenderShape(t, offline);
  if (cashShort(t)) {
    throw new BadRequestException('Cash received is less than payment amount');
  }
  if (!capturedOffline(offline) && hasOfflineTenderDetails(t)) {
    throw new BadRequestException(
      'Card terminal and UPI details are recorded only with an offline sale.',
    );
  }
}
