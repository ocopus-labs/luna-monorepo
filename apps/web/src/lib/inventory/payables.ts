import {
  PAYABLE_AGEING_BUCKETS,
  VENDOR_PAYMENT_METHODS,
  type PayableAgeingBucket,
  type VendorPaymentMethod,
  type VendorPaymentSource,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { moneyText, type Bucket } from '@ocopus/ui';

/**
 * Words for the payables and vendor payment screens (RX-07). The server
 * decides every amount: what each bill still owes, the allocation, the
 * ageing and the statement's running balance.
 */

const METHOD: Record<VendorPaymentMethod, () => string> = {
  cash: m.inv_pay_method_cash,
  bank_transfer: m.inv_pay_method_bank_transfer,
  upi: m.inv_pay_method_upi,
  cheque: m.inv_pay_method_cheque,
};

export function paymentMethodLabel(v: string): string {
  return (METHOD as Record<string, () => string>)[v]?.() ?? v;
}

export function paymentMethodOptions(): Array<{ value: VendorPaymentMethod; label: string }> {
  return VENDOR_PAYMENT_METHODS.map((v) => ({ value: v, label: METHOD[v]() }));
}

const SOURCE: Record<VendorPaymentSource, () => string> = {
  cash_drawer: m.inv_pay_from_cash_drawer,
  cash_in_hand: m.inv_pay_from_cash_in_hand,
  bank: m.inv_pay_from_bank,
};

export function paymentSourceLabel(v: string): string {
  return (SOURCE as Record<string, () => string>)[v]?.() ?? v;
}

const BUCKET: Record<PayableAgeingBucket, () => string> = {
  not_due: m.inv_pay_bucket_not_due,
  d0_30: m.inv_pay_bucket_0_30,
  d31_60: m.inv_pay_bucket_31_60,
  d61_90: m.inv_pay_bucket_61_90,
  d90_plus: m.inv_pay_bucket_90_plus,
};

export function ageingBucketLabel(b: string): string {
  return (BUCKET as Record<string, () => string>)[b]?.() ?? b;
}

export const AGEING_BUCKETS = PAYABLE_AGEING_BUCKETS;

export const PAYABLE_FILTERS = [
  { id: 'all', label: () => m.inv_pay_filter_all() },
  { id: 'owing', label: () => m.inv_pay_filter_owing() },
  { id: 'overdue', label: () => m.inv_pay_filter_overdue() },
  { id: 'credit', label: () => m.inv_pay_filter_credit() },
] as const;
export type PayableFilterId = (typeof PAYABLE_FILTERS)[number]['id'];

/** Statement row kinds. */
export function statementKindLabel(k: string): string {
  switch (k) {
    case 'opening':
      return m.inv_pay_kind_opening();
    case 'bill':
      return m.inv_pay_kind_bill();
    case 'debit_note':
      return m.inv_pay_kind_debit_note();
    case 'payment':
      return m.inv_pay_kind_payment();
    default:
      return k;
  }
}

/** A money string's sign, without parsing it into a float for arithmetic. */
export function isNegative(v: string | null | undefined): boolean {
  return !!v && v.trim().startsWith('-') && /[1-9]/.test(v);
}

export function isZero(v: string | null | undefined): boolean {
  return !v || !/[1-9]/.test(v);
}

/** `-12.50` → `12.50` (display only). */
export function absMoney(v: string): string {
  return v.trim().startsWith('-') ? v.trim().slice(1) : v.trim();
}

/** Σ money strings in paise, back to a 2-dp string (display only; the server's totals are the truth). */
export function sumPaise(values: Array<string | null | undefined>): string {
  let paise = 0n;
  for (const v of values) {
    const t = (v ?? '').trim();
    if (!t || !/^-?\d*(\.\d*)?$/.test(t)) continue;
    const neg = t.startsWith('-');
    const [i, f = ''] = (neg ? t.slice(1) : t).split('.');
    const p = BigInt(i || '0') * 100n + BigInt((f + '00').slice(0, 2));
    paise += neg ? -p : p;
  }
  const neg = paise < 0n;
  const a = neg ? -paise : paise;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}

/** `-b` for a money string. */
export function negateMoney(v: string): string {
  const t = v.trim();
  return t.startsWith('-') ? t.slice(1) : `-${t}`;
}

/** Whether `a` > `b` for money strings (display checks only). */
export function moneyGt(a: string, b: string): boolean {
  const diff = sumPaise([a, negateMoney(b)]);
  return !isNegative(diff) && !isZero(diff);
}

/**
 * The ageing as one bar (archetypes §3 "Buckets are one bar"): not yet due
 * hatched, then the past-due buckets from warning to destructive. Each
 * bucket carries its compact amount; zero buckets drop out in `BucketBar`.
 * Shared by an outlet's Payables (UI-4c), a supplier's page and HQ ›
 * Purchasing (UI-4a).
 */
export function ageingBuckets(c: {
  ageing: Record<PayableAgeingBucket, string>;
  currency: string;
}): Bucket[] {
  const tone: Record<PayableAgeingBucket, Bucket['tone']> = {
    not_due: 1,
    d0_30: 'warning',
    d31_60: 6,
    d61_90: 'destructive',
    d90_plus: 4,
  };
  return AGEING_BUCKETS.map((b) => {
    const t = moneyText(c.ageing[b], c.currency);
    return {
      id: b,
      label: ageingBucketLabel(b),
      value: Number(c.ageing[b] ?? 0),
      display: t?.short ?? '',
      exact: t?.exact,
      tone: tone[b],
      hatched: b === 'not_due',
    };
  });
}
