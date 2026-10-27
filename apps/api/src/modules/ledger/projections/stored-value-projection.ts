import { formatVoucherNumber } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { templateAccount, type AccountRef } from '../chart-of-accounts';
import { buildLines, dec, paisa, type DesiredEntry } from '../journal-math';

/**
 * RX-48: stored value in the books. A voucher or a wallet top-up is not a
 * sale and carries no output tax (CBIC Circular 243/37/2024-GST: vouchers are
 * actionable claims, Schedule III entry 6; ss.12(4)/13(4) omitted from 1 Oct
 * 2025). The money is a liability until it is spent; the goods it pays for
 * are taxed on their own invoice then.
 *
 *   top-up          Dr Cash / Card / UPI           Cr Customer wallets
 *   slip → wallet   Dr Return credit (customers)   Cr Customer wallets
 *   voucher sale    Dr Cash / Card / UPI           Cr Gift vouchers outstanding
 *   void, paid back Dr Gift vouchers outstanding   Cr Cash / Card / UPI
 *   void, forfeited Dr Gift vouchers outstanding   Cr Unclaimed gift vouchers
 *   expired         Dr Gift vouchers outstanding   Cr Unclaimed gift vouchers
 *
 * A spend, a refund back and a return to the wallet post with the order they
 * belong to (`paymentMethodAccount` / `refundMethodAccount`). A replacement
 * voucher (a lost code) posts nothing: the liability simply moves from one
 * code to the other. No party: the wallet's sub-ledger is its statement
 * (`wallet_entries`), which a customer merge moves whole.
 */

/** The money head stored value is paid for in (`STORED_VALUE_FUNDING_METHODS`). */
export function fundingMethodAccount(method: string | null): AccountRef {
  switch (method) {
    case 'cash':
      return templateAccount('cash');
    case 'card':
      return templateAccount('card_clearing');
    case 'upi':
      return templateAccount('upi_clearing');
    default:
      return templateAccount('other_clearing');
  }
}

export interface WalletEntrySnapshot {
  id: string;
  kind: string;
  amount: unknown;
  method: string | null;
  currency: string;
  createdAt: Date;
}

export function projectWalletEntry(
  e: WalletEntrySnapshot | null,
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  if (!e) return [];
  if (e.kind !== 'top_up' && e.kind !== 'slip_transfer') return [];
  if (e.currency && e.currency !== ctx.currency) {
    throw new Error(
      `LEDGER_CURRENCY_MISMATCH: wallet entry ${e.id} is ${e.currency}, the business books in ${ctx.currency}`,
    );
  }
  const amount = paisa(dec(e.amount));
  if (!amount.gt(0)) return [];
  const from =
    e.kind === 'top_up'
      ? fundingMethodAccount(e.method)
      : templateAccount('return_credit_liability');
  return [
    {
      sourceType: 'wallet_entry',
      sourceId: e.id,
      currency: e.currency,
      documentDate: formatDateOnlyInTz(e.createdAt, ctx.timeZone),
      narration:
        e.kind === 'top_up'
          ? 'Store credit top-up'
          : 'Exchange credit moved to store credit',
      lines: buildLines([
        { account: from, amount },
        {
          account: templateAccount('wallet_liability'),
          amount: amount.negated(),
        },
      ]),
    },
  ];
}

export interface GiftVoucherSnapshot {
  id: string;
  number: number;
  currency: string;
  faceValue: unknown;
  status: string;
  method: string | null;
  replacedFromId: string | null;
  issuedAt: Date;
  voidSettlement: string | null;
  closedAmount: unknown;
  closedAt: Date | null;
}

export function projectGiftVoucher(
  v: GiftVoucherSnapshot | null,
  ctx: { currency: string; timeZone: string },
): DesiredEntry[] {
  if (!v) return [];
  if (v.currency && v.currency !== ctx.currency) {
    throw new Error(
      `LEDGER_CURRENCY_MISMATCH: gift voucher ${v.id} is ${v.currency}, the business books in ${ctx.currency}`,
    );
  }
  const label = formatVoucherNumber(v.number);
  const liability = templateAccount('gift_voucher_liability');
  const out: DesiredEntry[] = [];
  const face = paisa(dec(v.faceValue));
  // Sold for money (a replacement carries another voucher's balance).
  if (!v.replacedFromId && v.method && face.gt(0)) {
    out.push({
      sourceType: 'gift_voucher',
      sourceId: v.id,
      currency: v.currency,
      documentDate: formatDateOnlyInTz(v.issuedAt, ctx.timeZone),
      narration: `Gift voucher ${label} sold`,
      lines: buildLines([
        { account: fundingMethodAccount(v.method), amount: face },
        { account: liability, amount: face.negated() },
      ]),
    });
  }
  const closed = paisa(dec(v.closedAmount ?? 0));
  if (
    (v.status === 'voided' || v.status === 'expired') &&
    closed.gt(0) &&
    v.closedAt
  ) {
    const to =
      v.status === 'voided' &&
      v.voidSettlement &&
      v.voidSettlement !== 'forfeit'
        ? fundingMethodAccount(v.voidSettlement)
        : templateAccount('voucher_breakage');
    out.push({
      sourceType: 'gift_voucher',
      sourceId: `${v.id}:${v.status}`,
      currency: v.currency,
      documentDate: formatDateOnlyInTz(v.closedAt, ctx.timeZone),
      narration:
        v.status === 'expired'
          ? `Gift voucher ${label} expired unused`
          : v.voidSettlement === 'forfeit'
            ? `Gift voucher ${label} cancelled, balance forfeited`
            : `Gift voucher ${label} cancelled, balance paid back`,
      lines: buildLines([
        { account: liability, amount: closed },
        { account: to, amount: closed.negated() },
      ]),
    });
  }
  return out;
}
