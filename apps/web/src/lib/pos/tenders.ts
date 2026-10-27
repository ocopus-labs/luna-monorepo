import { type ManualTender } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { IconName, TenderOption } from '@ocopus/ui';

/** What the tender tiles can choose: a manual tender, or a split across them. */
export type TenderChoice = ManualTender | 'split';

const ICONS: Record<ManualTender, IconName> = {
  cash: 'cash',
  upi: 'qr',
  card: 'card',
  wallet: 'payments',
};

/**
 * A tender's words in the UI language. English matches client-core's
 * `TENDER_LABELS`; printed bills keep those (decision D1).
 */
const TENDER_WORDS: Readonly<Record<ManualTender, () => string>> = {
  cash: m.pos_tender_cash,
  card: m.pos_tender_card,
  upi: m.pos_tender_upi,
  wallet: m.pos_tender_wallet,
};

/** Tender tiles for the business's tenders (POS-FR-35), plus Split when there are two or more. */
export function tenderOptions(tenders: readonly ManualTender[]): TenderOption[] {
  return [
    ...tenders.map((t) => ({ value: t, label: TENDER_WORDS[t](), icon: ICONS[t] })),
    ...(tenders.length > 0
      ? [{ value: 'split', label: m.pos_tender_split(), icon: 'split' as const }]
      : []),
  ];
}

export function tenderLabel(t: TenderChoice | string): string {
  if (t === 'aggregator') return m.pos_tender_paid_to_app();
  if (t === 'split') return m.pos_tender_split();
  // ORD-5: a payment made with, or a refund given as, return credit.
  if (t === 'return_credit' || t === 'exchange_credit') return m.pos_tender_return_credit();
  // RX-31: put on the customer's account.
  if (t === 'on_account') return m.pos_tender_on_account();
  // RX-48: paid from (or refunded to) store credit or a gift voucher.
  if (t === 'store_credit') return m.pos_tender_store_credit();
  if (t === 'gift_voucher') return m.pos_tender_gift_voucher();
  // QA-F1 (RCP-2): every stored method has words; none shows as its code.
  if (t === 'net_banking') return m.finance_method_net_banking();
  if (t === 'razorpay' || t === 'stripe') return m.pos_tender_online();
  if (t === 'other') return m.finance_method_other();
  if (t === 'original') return m.pos_tender_original();
  return TENDER_WORDS[t as ManualTender]?.() ?? t;
}
