import type { CatalogItem, Estimate, EstimateLineInput } from '@ocopus/client-core';

/**
 * RX-70: the estimate editor's state, kept apart from the markup so it can
 * be tested. A draft line never carries a price for a catalog item (the
 * server prices it from the catalog); a typed line carries its own price
 * and GST rate. Discounts are a percentage or an amount.
 */

export type DiscountKind = 'percentage' | 'fixed';

export interface DraftLine {
  key: string;
  kind: 'catalog' | 'manual';
  menuItemId?: string;
  variantId?: string;
  /** What the editor shows (the catalog name, or what was typed). */
  name: string;
  quantity: number;
  /** Typed lines only: the unit price as typed. */
  unitPrice: string;
  /** Typed lines only: GST percent as a string ("18"). */
  taxRate: string;
  /** Typed lines only: HSN/SAC. */
  taxCode: string;
  discountKind: DiscountKind;
  /** '' = no discount. */
  discountValue: string;
}

let seq = 0;
const nextKey = () => `l${++seq}`;

export function catalogLine(
  item: { id: string; name: string },
  variant?: { id: string; label: string },
): DraftLine {
  return {
    key: nextKey(),
    kind: 'catalog',
    menuItemId: item.id,
    ...(variant && { variantId: variant.id }),
    name: variant ? `${item.name} · ${variant.label}` : item.name,
    quantity: 1,
    unitPrice: '',
    taxRate: '',
    taxCode: '',
    discountKind: 'percentage',
    discountValue: '',
  };
}

export function manualLine(defaultRate: number): DraftLine {
  return {
    key: nextKey(),
    kind: 'manual',
    name: '',
    quantity: 1,
    unitPrice: '',
    taxRate: String(defaultRate),
    taxCode: '',
    discountKind: 'percentage',
    discountValue: '',
  };
}

const num = (s: string): number | null => {
  const t = s.trim().replace(/,/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

function discountOf(l: Pick<DraftLine, 'discountKind' | 'discountValue'>) {
  const v = num(l.discountValue);
  return v && v > 0 ? { type: l.discountKind, value: v } : undefined;
}

function catalogInput(l: DraftLine): EstimateLineInput | null {
  if (!l.menuItemId) return null;
  const discount = discountOf(l);
  return {
    kind: 'catalog',
    menuItemId: l.menuItemId,
    ...(l.variantId && { variantId: l.variantId }),
    quantity: l.quantity,
    ...(discount && { discount }),
  };
}

const HSN = /^\d{4,8}$/;

/** A typed price that is a number and not negative, else null. */
function validPrice(s: string): number | null {
  const n = num(s);
  return n !== null && n >= 0 ? n : null;
}

function manualInput(l: DraftLine): EstimateLineInput | null {
  const unitPrice = validPrice(l.unitPrice);
  const name = l.name.trim();
  if (!name || unitPrice === null) return null;
  const discount = discountOf(l);
  const taxCode = l.taxCode.trim();
  return {
    kind: 'manual',
    name,
    quantity: l.quantity,
    unitPrice,
    taxRate: num(l.taxRate) ?? 0,
    ...(HSN.test(taxCode) && { taxCode }),
    ...(discount && { discount }),
  };
}

/** The line as the API takes it; null while a typed line is incomplete. */
export function lineInput(l: DraftLine): EstimateLineInput | null {
  return l.kind === 'catalog' ? catalogInput(l) : manualInput(l);
}

/** Every line ready to price, or null while one is incomplete. */
export function linesInput(lines: readonly DraftLine[]): EstimateLineInput[] | null {
  const out: EstimateLineInput[] = [];
  for (const l of lines) {
    const input = lineInput(l);
    if (!input) return null;
    out.push(input);
  }
  return out;
}

/** The bill discount, or undefined. */
export function billDiscount(kind: DiscountKind, value: string) {
  return discountOf({ discountKind: kind, discountValue: value });
}

type PickOption = { value: string; label: string; hint?: string };

function variantOptions(item: CatalogItem): PickOption[] {
  return item.variants
    .filter((v) => v.isAvailable)
    .map((v) => ({
      value: `${item.id}|${v.id}`,
      label: `${item.name} · ${item.variantAxes
        .map((a) => v.values[a.key])
        .filter(Boolean)
        .join(' / ')}`,
      ...(v.sku && { hint: v.sku }),
    }));
}

/** An item's variants as picker options (`itemId|variantId`), or the item itself. */
export function itemOptions(items: readonly CatalogItem[]): PickOption[] {
  return items
    .filter((item) => item.isAvailable)
    .flatMap((item) =>
      item.variants.length > 0
        ? variantOptions(item)
        : [{ value: `${item.id}|`, label: item.name, ...(item.sku && { hint: item.sku }) }],
    );
}

/** The editor's lines from a saved estimate. */
export function draftFrom(e: Estimate): DraftLine[] {
  return e.lines.map((l) => ({
    key: nextKey(),
    kind: l.kind,
    ...(l.menuItemId && { menuItemId: l.menuItemId }),
    ...(l.variantId && { variantId: l.variantId }),
    name: l.name,
    quantity: l.quantity,
    unitPrice: l.kind === 'manual' ? l.unitPrice : '',
    taxRate: l.kind === 'manual' ? String(l.taxRate) : '',
    taxCode: l.taxCode ?? '',
    discountKind: l.discount?.type ?? 'percentage',
    discountValue: l.discount ? String(l.discount.value) : '',
  }));
}
