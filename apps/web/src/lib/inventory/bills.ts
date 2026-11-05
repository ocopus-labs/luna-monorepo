import {
  ITC_USER_BLOCK_REASONS,
  PURCHASE_GST_RATES,
  type ItcBlockReason,
  type PurchaseBillMatchStatus,
  type PurchaseBillStatus,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { BadgeTone } from '@ocopus/ui';

/**
 * Words for the purchase bill screens (RX-05). Never colour alone: every
 * tone sits beside its word. The server decides status, match and ITC.
 */

export const BILL_STATUS_TONE: Record<PurchaseBillStatus, BadgeTone> = {
  held: 'warning',
  posted: 'success',
  cancelled: 'outline',
};

export function billStatusLabel(s: PurchaseBillStatus): string {
  return s === 'held'
    ? m.inv_bill_status_held()
    : s === 'posted'
      ? m.inv_bill_status_posted()
      : m.inv_bill_status_cancelled();
}

export const MATCH_TONE: Record<PurchaseBillMatchStatus, BadgeTone> = {
  matched: 'success',
  qty_over: 'warning',
  price_over: 'warning',
  price_under: 'info',
  qty_and_price: 'warning',
};

export function matchLabel(s: PurchaseBillMatchStatus): string {
  switch (s) {
    case 'matched':
      return m.inv_bill_match_matched();
    case 'qty_over':
      return m.inv_bill_match_qty_over();
    case 'price_over':
      return m.inv_bill_match_price_over();
    case 'price_under':
      return m.inv_bill_match_price_under();
    default:
      return m.inv_bill_match_qty_and_price();
  }
}

const ITC_REASON: Record<ItcBlockReason, () => string> = {
  s17_5_motor_vehicle: m.inv_bill_itc_motor_vehicle,
  s17_5_food_beverage: m.inv_bill_itc_food_beverage,
  s17_5_health_beauty: m.inv_bill_itc_health_beauty,
  s17_5_club_travel: m.inv_bill_itc_club_travel,
  s17_5_works_contract: m.inv_bill_itc_works_contract,
  s17_5_construction: m.inv_bill_itc_construction,
  s17_5_composition: m.inv_bill_itc_composition,
  s17_5_csr: m.inv_bill_itc_csr,
  s17_5_personal_use: m.inv_bill_itc_personal_use,
  s17_5_lost_gift_sample: m.inv_bill_itc_lost_gift_sample,
  s17_5_tax_on_demand: m.inv_bill_itc_tax_on_demand,
  other: m.inv_bill_itc_other,
  no_supplier_gstin: m.inv_bill_itc_no_supplier_gstin,
  time_barred: m.inv_bill_itc_time_barred,
  not_on_gst: m.inv_bill_itc_not_on_gst,
  no_itc_scheme: m.inv_bill_itc_no_itc_scheme,
};

export const itcReasonLabel = (r: ItcBlockReason) => ITC_REASON[r]();

/** The choices a person has when a line's input tax can't be claimed. */
export const itcReasonOptions = () =>
  ITC_USER_BLOCK_REASONS.map((r) => ({ value: r, label: ITC_REASON[r]() }));

/** GST rate choices; '' = the PO line's rate (charges: the bill's highest). */
export const billGstOptions = () => [
  { value: '', label: m.inv_bill_gst_default() },
  ...PURCHASE_GST_RATES.map((r) => ({ value: String(r), label: `${r} %` })),
];

export const BILL_TABS = [
  { id: '', label: m.common_all },
  { id: 'held', label: m.inv_bill_status_held },
  { id: 'posted', label: m.inv_bill_status_posted },
  { id: 'cancelled', label: m.inv_bill_status_cancelled },
] as const;
