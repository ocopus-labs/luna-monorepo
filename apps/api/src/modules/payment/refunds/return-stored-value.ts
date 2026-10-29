import type { BusinessId, OrderId } from '@ocopus/domain';
import {
  GIFT_VOUCHER_TENDER,
  STORE_CREDIT_TENDER,
  isStoredValueTender,
} from '@ocopus/domain';
import { lockVoucher, lockWallet, walletOwnerOf } from 'src/lib/stored-value';
import type { Tx } from './refund.types';

/** The plan steps the pre-lock reads (method and the payment it refunds). */
export interface StoredValueStep {
  method: string;
  payment: { id: string; method: string };
}

/** One return's stored-value locks, keyed by its business and order. */
export interface ReturnLockInput {
  businessId: BusinessId;
  orderId: OrderId;
  plan: ReadonlyArray<StoredValueStep>;
}

/** customer id → the currency to open its wallet in (a new credit lands). */
type WalletOwners = Map<string, string | null>;

/**
 * The bill's customer, when money payments are settled to the wallet: their
 * wallet may not exist yet, so it is opened in the order's currency.
 */
async function newWalletOwners(
  tx: Tx,
  input: ReturnLockInput,
  walletSteps: StoredValueStep[],
): Promise<WalletOwners> {
  const customers: WalletOwners = new Map();
  if (!walletSteps.some((p) => p.payment.method !== STORE_CREDIT_TENDER)) {
    return customers;
  }
  const o = await tx.order.findFirst({
    where: { id: input.orderId, businessId: input.businessId },
    select: { customerId: true, currency: true },
  });
  if (o?.customerId) {
    customers.set(
      await walletOwnerOf(tx, input.businessId, o.customerId),
      o.currency,
    );
  }
  return customers;
}

/**
 * The wallets and vouchers the stored-value payments were spent from: the
 * wallets added to `customers` (a refund lands on the customer a merged
 * spender was merged into), the vouchers returned.
 */
async function spentFrom(
  tx: Tx,
  businessId: BusinessId,
  paymentIds: string[],
  customers: WalletOwners,
): Promise<Set<string>> {
  const vouchers = new Set<string>();
  if (!paymentIds.length) return vouchers;
  const walletSpends = await tx.walletEntry.findMany({
    where: { businessId, paymentId: { in: paymentIds }, kind: 'spend' },
    select: { customerId: true, currency: true },
  });
  const voucherSpends = await tx.giftVoucherEntry.findMany({
    where: { businessId, paymentId: { in: paymentIds }, kind: 'redeem' },
    select: { voucherId: true },
  });
  for (const w of walletSpends) {
    const owner = await walletOwnerOf(tx, businessId, w.customerId);
    if (!customers.has(owner)) customers.set(owner, w.currency);
  }
  for (const v of voucherSpends) vouchers.add(v.voucherId);
  return vouchers;
}

/**
 * RX-48: a return's wallet and voucher locks, taken before its first
 * refund (a cash refund locks the drawer; a top-up or a voucher sale
 * locks the wallet or voucher, then the drawer), in a fixed order.
 */
export async function preLockReturnStoredValueTx(
  tx: Tx,
  input: ReturnLockInput,
): Promise<void> {
  const { businessId, plan } = input;
  const walletSteps = plan.filter((p) => p.method === STORE_CREDIT_TENDER);
  const voucherSteps = plan.filter((p) => p.method === GIFT_VOUCHER_TENDER);
  if (!walletSteps.length && !voucherSteps.length) return;
  const paymentIds = [...walletSteps, ...voucherSteps]
    .filter((p) => isStoredValueTender(p.payment.method))
    .map((p) => p.payment.id);
  const customers = await newWalletOwners(tx, input, walletSteps);
  const vouchers = await spentFrom(tx, businessId, paymentIds, customers);
  for (const customerId of [...customers.keys()].sort()) {
    const openIn = customers.get(customerId);
    await lockWallet(tx, {
      businessId,
      customerId,
      currency: openIn ?? '',
      open: !!openIn,
    });
  }
  for (const id of [...vouchers].sort()) {
    await lockVoucher(tx, businessId, { id });
  }
}
