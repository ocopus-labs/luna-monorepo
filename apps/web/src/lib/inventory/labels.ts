import { daysLeftParts } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import {
  COUNT_VARIANCE_REASON_LABELS,
  INVENTORY_KIND_LABELS,
  PURCHASE_ORDER_STATUS_LABELS,
  RECEIVE_REASON_LABELS,
  STOCK_COUNT_STATUS_LABELS,
  STOCK_COUNT_TYPE_LABELS,
  STOCK_MOVEMENT_LABELS,
  STOCK_REASON_LABELS,
  STOCK_STATUS_LABELS,
  TOLERANCE_GROUP_LABELS,
  UNIT_FAMILY_LABELS,
  type ReceiveVerdict,
} from '@ocopus/domain/browser';

/**
 * Words for the inventory ids `@ocopus/domain` defines (i18n-plan §7.4). The
 * domain keeps its English labels (API, docs); the screens look the id up
 * here. Static maps of message functions, never `m[key]`; call the helpers in
 * markup or a `$derived` so they follow a language change. An unknown id
 * falls back to the domain's English, then to the id itself.
 */

type Message = () => string;
type Words = Readonly<Record<string, Message>>;

const look = (map: Words, id: string, english: Readonly<Record<string, string>>) =>
  map[id]?.() ?? english[id] ?? id;

const CATEGORY: Words = {
  raw_materials: m.inv_cat_raw_materials,
  beverages: m.inv_cat_beverages,
  dairy: m.inv_cat_dairy,
  meat: m.inv_cat_meat,
  seafood: m.inv_cat_seafood,
  vegetables: m.inv_cat_vegetables,
  fruits: m.inv_cat_fruits,
  spices: m.inv_cat_spices,
  condiments: m.inv_cat_condiments,
  packaging: m.inv_cat_packaging,
  cleaning: m.inv_cat_cleaning,
  equipment: m.inv_cat_equipment,
  retail: m.inv_cat_retail,
  professional: m.inv_cat_professional,
  consumables: m.inv_cat_consumables,
  garments: m.inv_cat_garments,
  fabric: m.inv_cat_fabric,
  accessories: m.inv_cat_accessories,
  other: m.inv_other,
};
export const categoryWord = (c: string) => CATEGORY[c]?.() ?? c;

const TOLERANCE_GROUP: Words = {
  ...CATEGORY,
  retail: m.inv_tol_retail,
  beverages: m.inv_tol_beverages,
  prep: m.inv_tol_prep,
  count_items: m.inv_tol_count_items,
};
export const toleranceGroupLabel = (g: string) => look(TOLERANCE_GROUP, g, TOLERANCE_GROUP_LABELS);

const KIND: Words = {
  raw: m.inv_kind_raw,
  prep: m.inv_kind_prep,
  retail: m.inv_kind_retail,
  supply: m.inv_kind_supply,
};
const KIND_HELP: Words = {
  raw: m.inv_kind_raw_help,
  prep: m.inv_kind_prep_help,
  retail: m.inv_kind_retail_help,
  supply: m.inv_kind_supply_help,
};
const kindEnglish = (k: string) =>
  (INVENTORY_KIND_LABELS as Record<string, { label: string; help: string } | undefined>)[k];
export const kindWord = (k: string) => KIND[k]?.() ?? kindEnglish(k)?.label ?? k;
export const kindHelp = (k: string) => KIND_HELP[k]?.() ?? kindEnglish(k)?.help ?? '';

const FAMILY: Words = { g: m.inv_family_weight, ml: m.inv_family_volume, pc: m.inv_family_count };
export const unitFamilyLabel = (base: string) => look(FAMILY, base, UNIT_FAMILY_LABELS);

const STATUS: Words = {
  in_stock: m.inv_status_in_stock,
  low_stock: m.inv_status_low,
  out_of_stock: m.inv_status_out,
  count_needed: m.inv_status_count_needed,
};
export const stockStatusWord = (s: string) => look(STATUS, s, STOCK_STATUS_LABELS);

const MOVEMENT: Words = {
  sale: m.inv_move_sale,
  sale_reversal: m.inv_move_sale_reversal,
  waste: m.inv_move_waste,
  receive: m.inv_move_receive,
  add: m.inv_move_add,
  remove: m.inv_move_remove,
  adjust: m.inv_move_adjust,
  count_variance: m.inv_move_count_variance,
  production_in: m.inv_move_production_in,
  production_out: m.inv_move_production_out,
  return_restock: m.inv_move_return_restock,
  transfer_out: m.inv_move_transfer_out,
  transfer_in: m.inv_move_transfer_in,
  purchase_return: m.inv_move_purchase_return,
  revalue: m.inv_move_revalue,
};
export const movementKindLabel = (k: string) => look(MOVEMENT, k, STOCK_MOVEMENT_LABELS);

const STOCK_REASON: Words = {
  expired: m.inv_reason_expired,
  spoiled: m.inv_reason_spoiled,
  spilled: m.inv_reason_spilled,
  burnt_remade: m.inv_reason_burnt_remade,
  over_produced: m.inv_reason_over_produced,
  staff_meal: m.inv_reason_staff_meal,
  tasting: m.inv_reason_tasting,
  count_correction: m.inv_reason_count_correction,
  damaged: m.inv_reason_damaged,
  returned_to_supplier: m.inv_reason_returned_to_supplier,
  found: m.inv_reason_found,
  data_error: m.inv_reason_data_error,
  theft_suspected: m.inv_reason_theft_suspected,
  void_after_prep: m.inv_reason_void_after_prep,
  not_logged_waste: m.inv_reason_not_logged_waste,
  spillage: m.inv_reason_spillage,
  over_portioning: m.inv_reason_over_portioning,
  recipe_wrong: m.inv_reason_recipe_wrong,
  receiving_error: m.inv_reason_receiving_error,
  wrong_unit: m.inv_reason_wrong_unit,
  other: m.inv_other,
};
const RECEIVE_REASON: Words = {
  supplier_short: m.inv_receive_reason_supplier_short,
  damaged: m.inv_receive_reason_damaged,
  rejected_quality: m.inv_receive_reason_rejected_quality,
  not_needed: m.inv_receive_reason_not_needed,
  pack_size: m.inv_receive_reason_pack_size,
  weighed_heavier: m.inv_receive_reason_weighed_heavier,
  supplier_extra: m.inv_receive_reason_supplier_extra,
  other: m.inv_other,
};
/** A stock reason, else a receive reason (the ledger's order). */
export const stockReasonLabel = (code: string) =>
  STOCK_REASON[code]?.() ??
  RECEIVE_REASON[code]?.() ??
  STOCK_REASON_LABELS[code] ??
  RECEIVE_REASON_LABELS[code] ??
  code;
export const receiveReasonWord = (code: string) =>
  look(RECEIVE_REASON, code, RECEIVE_REASON_LABELS);
export const countVarianceReasonLabel = (code: string) =>
  look(STOCK_REASON, code, COUNT_VARIANCE_REASON_LABELS);

const PO_STATUS: Words = {
  draft: m.inv_po_status_draft,
  pending_approval: m.inv_po_status_pending_approval,
  sent: m.inv_po_status_sent,
  partially_received: m.inv_po_status_partially_received,
  received: m.inv_po_status_received,
  cancelled: m.inv_po_status_cancelled,
};
export const poStatusWord = (s: string) => look(PO_STATUS, s, PURCHASE_ORDER_STATUS_LABELS);

const VERDICT: Readonly<Record<ReceiveVerdict, Message>> = {
  within: m.inv_verdict_within,
  short_open: m.inv_verdict_short_open,
  short_closed: m.inv_po_line_closed_short,
  over: m.inv_verdict_over,
};
export const verdictLabel = (v: ReceiveVerdict) => VERDICT[v]?.() ?? v;

const COUNT_STATUS: Words = {
  counting: m.inv_count_status_counting,
  submitted: m.inv_count_status_submitted,
  posted: m.inv_count_status_posted,
  cancelled: m.inv_po_status_cancelled,
};
export const countStatusLabel = (s: string) => look(COUNT_STATUS, s, STOCK_COUNT_STATUS_LABELS);

const COUNT_TYPE: Words = {
  full: m.inv_count_type_full,
  cycle: m.inv_count_type_cycle,
  spot: m.inv_count_type_spot,
};
const COUNT_TYPE_HELP: Words = {
  full: m.inv_count_type_full_help,
  cycle: m.inv_count_type_cycle_help,
  spot: m.inv_count_type_spot_help,
};
const countTypeEnglish = (t: string) =>
  (STOCK_COUNT_TYPE_LABELS as Record<string, { label: string; help: string } | undefined>)[t];
export const countTypeLabel = (t: string) => COUNT_TYPE[t]?.() ?? countTypeEnglish(t)?.label ?? t;
export const countTypeHelp = (t: string) =>
  COUNT_TYPE_HELP[t]?.() ?? countTypeEnglish(t)?.help ?? '';

/**
 * "3 days left", "Under a day left": client-core's days-of-cover figure plus
 * "left", in words. No days figure is "—", as there.
 */
export function daysLeftText(daysLeft: string | null | undefined): string {
  if (!daysLeft) return '—';
  const p = daysLeftParts(daysLeft);
  if (p.kind === 'under') return m.inv_days_left_under();
  if (p.kind === 'days') return m.inv_days_left({ count: p.count, days: p.days });
  return m.inv_days_left_raw({ label: '—' });
}

/**
 * The days-of-cover line under an item's on-hand (CE-8): "13 days", or "Not
 * enough sales yet" while there are too few days of sales to say; null with
 * no recent usage (nothing is shown).
 */
export function coverText(item: {
  coverState?: string | null;
  daysLeft: string | null;
}): string | null {
  if (item.coverState === 'short_history') return m.inv_cover_short_history();
  return item.daysLeft ? daysText(item.daysLeft) : null;
}

/** "3 days", "Under a day", "—": client-core's days-of-cover figure, in words. */
export function daysText(daysLeft: string | null | undefined): string {
  const p = daysLeftParts(daysLeft);
  if (p.kind === 'under') return m.inv_days_under();
  return p.kind === 'days' ? m.inv_days_n({ count: p.count, days: p.days }) : '—';
}
