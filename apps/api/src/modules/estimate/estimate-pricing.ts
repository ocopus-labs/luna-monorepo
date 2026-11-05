// RX-70: an estimate's lines through the till's own pricing. The catalog
// lines are priced by `OrderService.quoteOrder` from the catalog (any price
// the client sent is never read), the hand-typed lines ride along as
// `extraLines` and the shared engine (`priceOrder`) prices the whole bill:
// line discounts, schemes, the bill discount, GST. Pure mapping only: the
// service does the reads.
import { BadRequestException } from '@nestjs/common';
import {
  appliedLineDiscount,
  ESTIMATE_MANUAL_NAME_MAX,
  ESTIMATE_MANUAL_TAX_RATES,
  normalizeLineDiscount,
  type EstimateLineKind,
} from '@ocopus/domain';
import { scrubContactDetails } from 'src/lib/common/utils';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import type {
  OrderItemDto,
  QuoteExtraLine,
  QuoteLine,
  QuoteOrderDto,
  QuoteOrderResult,
} from 'src/modules/order';
import type {
  EstimateDiscountDto,
  EstimateLineDiscountDto,
  EstimateLineDto,
  EstimateLineInputDto,
  EstimateTotalsDto,
} from './dto/estimate.dto';
import type {
  Amount,
  CustomerKey,
  LineIndex,
  MessageText,
  TaxRatePercent,
} from './estimate-present';

/** A line as stored in `estimates.lines` (the request, validated). */
export interface StoredEstimateLine {
  kind: EstimateLineKind;
  menuItemId?: string;
  variantId?: string;
  name?: string;
  quantity: number;
  unitPrice?: number;
  taxRate?: number;
  taxCode?: string;
  discount?: { type: 'percentage' | 'fixed'; value: number };
}

/** `estimates.pricing`: the priced lines and totals at the last save. */
export interface StoredEstimatePricing {
  lines: EstimateLineDto[];
  totals: EstimateTotalsDto;
}

export const lineInvalid = (lineIndex: LineIndex, message: MessageText) =>
  new BadRequestException({
    code: 'ESTIMATE_LINE_INVALID',
    message,
    details: { lineIndex },
  });

const estimateInvalid = (message: MessageText) =>
  new BadRequestException({ code: 'ESTIMATE_INVALID', message });

const money = (v: Amount | null | undefined): string =>
  roundMoney(Number(v) || 0).toFixed(2);

function discountOf(
  d: EstimateLineDiscountDto | null | undefined,
): StoredEstimateLine['discount'] {
  const n = normalizeLineDiscount(d);
  return n ? { type: n.type, value: n.value } : undefined;
}

function catalogLine(
  l: EstimateLineInputDto,
  i: LineIndex,
): StoredEstimateLine {
  if (!l.menuItemId) throw lineInvalid(i, 'Pick an item from the catalog.');
  if (l.unitPrice !== undefined || l.taxRate !== undefined) {
    // A catalog line's price and tax come from the catalog, never the client.
    throw lineInvalid(i, 'A catalog line takes its price from the catalog.');
  }
  return {
    kind: 'catalog',
    menuItemId: l.menuItemId,
    ...(l.variantId && { variantId: l.variantId }),
    quantity: l.quantity,
    ...(discountOf(l.discount) && { discount: discountOf(l.discount) }),
  };
}

/** A typed line's description: no contact details (it is printed and kept). */
function manualName(l: EstimateLineInputDto, i: LineIndex): string {
  const name = l.name
    ? scrubContactDetails(l.name, ESTIMATE_MANUAL_NAME_MAX).trim()
    : '';
  if (!name) throw lineInvalid(i, 'Say what the line is.');
  return name;
}

/** A typed line's price: given, and not on a catalog item. */
function manualPrice(l: EstimateLineInputDto, i: LineIndex): number {
  if (l.unitPrice === undefined || l.unitPrice === null) {
    throw lineInvalid(i, 'Give the line a price.');
  }
  if (l.menuItemId || l.variantId) {
    throw lineInvalid(i, 'A typed line is not a catalog item.');
  }
  return roundMoney(l.unitPrice);
}

/** A GST slab, never an arbitrary percent on a document that shows GST. */
function manualRate(l: EstimateLineInputDto, i: LineIndex): number {
  const rate = l.taxRate ?? 0;
  if (!(ESTIMATE_MANUAL_TAX_RATES as readonly number[]).includes(rate)) {
    throw lineInvalid(i, 'Pick one of the GST rates.');
  }
  return rate;
}

/** At most 100 % of the line, or at most its amount. */
function manualDiscount(
  l: EstimateLineInputDto,
  i: LineIndex,
  gross: Amount,
): StoredEstimateLine['discount'] {
  const d = discountOf(l.discount);
  const over =
    d?.type === 'percentage' ? d.value > 100 : !!d && d.value > gross;
  if (over) throw lineInvalid(i, 'A line discount is at most the line.');
  return d;
}

function manualLine(l: EstimateLineInputDto, i: LineIndex): StoredEstimateLine {
  const name = manualName(l, i);
  const unitPrice = manualPrice(l, i);
  const taxRate = manualRate(l, i);
  const d = manualDiscount(l, i, roundMoney(unitPrice * l.quantity));
  return {
    kind: 'manual',
    name,
    quantity: l.quantity,
    unitPrice,
    taxRate,
    ...(l.taxCode && { taxCode: l.taxCode }),
    ...(d && { discount: d }),
  };
}

/** The request lines, checked and normalised into what is stored. */
export function normalizeLines(
  lines: readonly EstimateLineInputDto[] | null | undefined,
): StoredEstimateLine[] {
  if (!lines || lines.length === 0) {
    throw estimateInvalid('Add at least one line.');
  }
  return lines.map((l, i) =>
    l.kind === 'manual' ? manualLine(l, i) : catalogLine(l, i),
  );
}

/** The bill discount as stored, or null. */
export function normalizeDiscount(
  d: EstimateDiscountDto | null | undefined,
): { type: 'percentage' | 'fixed'; value: number } | null {
  if (!d || !(d.value > 0)) return null;
  if (d.type === 'percentage' && d.value > 100) {
    throw estimateInvalid('A discount is at most 100%.');
  }
  return { type: d.type, value: roundMoney(d.value) };
}

/** The quote request: the catalog lines (no prices) and the typed lines. */
export interface EstimateQuote {
  dto: QuoteOrderDto;
  extra: QuoteExtraLine[];
  /** For each stored line: its index among the catalog items, or `manual-<i>`. */
  slots: Array<
    { kind: 'catalog'; at: number } | { kind: 'manual'; id: string }
  >;
}

const extraId = (i: number) => `manual-${i}`;

/**
 * The till's quote request for these lines. A catalog line carries no
 * `basePrice`: the server prices it from the catalog (`priceSubmittedLines`
 * checks a submitted price only when one is given), so nothing priced here
 * ever comes from the client. Estimates quote as a counter sale: no service
 * charge, no delivery, no coupon, no points.
 */
export function quoteRequest(
  lines: readonly StoredEstimateLine[],
  discount: { type: 'percentage' | 'fixed'; value: number } | null,
  customerId: CustomerKey | null,
): EstimateQuote {
  const items: OrderItemDto[] = [];
  const extra: QuoteExtraLine[] = [];
  const slots: EstimateQuote['slots'] = [];
  lines.forEach((l, i) => {
    if (l.kind === 'manual') {
      const totalPrice = roundMoney((l.unitPrice ?? 0) * l.quantity);
      const lineDiscount = appliedLineDiscount(totalPrice, l.discount);
      extra.push({
        id: extraId(i),
        name: l.name ?? '',
        quantity: l.quantity,
        totalPrice,
        ...(lineDiscount && { lineDiscount }),
        taxRate: l.taxRate ?? 0,
        ...(l.taxCode && { taxCode: l.taxCode }),
      });
      slots.push({ kind: 'manual', id: extraId(i) });
      return;
    }
    slots.push({ kind: 'catalog', at: items.length });
    items.push({
      menuItemId: l.menuItemId ?? '',
      name: '',
      quantity: l.quantity,
      ...(l.variantId && { variantId: l.variantId }),
      ...(l.discount && { discount: l.discount }),
    } as OrderItemDto);
  });
  return {
    dto: {
      orderType: 'counter',
      items,
      ...(customerId && { customerId }),
      ...(discount && { discount }),
    },
    extra,
    slots,
  };
}

type Pricing = QuoteOrderResult['pricing'];

function chargedRates(pricing: Pricing): Map<string, number> {
  return new Map(
    (pricing.taxBreakdown?.items ?? []).map((i) => [i.itemId, i.taxRate]),
  );
}

function catalogDto(
  stored: StoredEstimateLine,
  q: QuoteLine,
  lineIndex: LineIndex,
): EstimateLineDto {
  const off = (q.lineDiscountAmount ?? 0) + (q.promotionAmount ?? 0);
  return {
    lineIndex,
    kind: 'catalog',
    menuItemId: q.menuItemId,
    variantId: q.variantId ?? null,
    name: q.name,
    quantity: q.quantity,
    unitPrice: money(q.basePrice + q.modifierUnitPrice),
    amount: money(q.totalPrice),
    discountAmount: money(off),
    promotionName: q.promotionName ?? null,
    taxRate: q.taxRate,
    taxCode: null,
    discount: stored.discount ?? null,
  };
}

function manualDto(
  stored: StoredEstimateLine,
  extra: QuoteExtraLine,
  rate: TaxRatePercent | undefined,
  lineIndex: LineIndex,
): EstimateLineDto {
  return {
    lineIndex,
    kind: 'manual',
    menuItemId: null,
    variantId: null,
    name: extra.name,
    quantity: extra.quantity,
    unitPrice: money(stored.unitPrice),
    amount: money(extra.totalPrice),
    discountAmount: money(extra.lineDiscount?.amount),
    promotionName: null,
    taxRate: rate ?? extra.taxRate,
    taxCode: extra.taxCode ?? null,
    discount: stored.discount ?? null,
  };
}

function sumOf(values: readonly string[]): number {
  return roundMoney(values.reduce((s, v) => s + Number(v), 0));
}

/** The totals as the engine priced them (strings to the paisa). */
export function totalsOf(
  pricing: Pricing,
  lines: readonly EstimateLineDto[],
): EstimateTotalsDto {
  const breakdown = pricing.taxBreakdown;
  return {
    gross: money(sumOf(lines.map((l) => l.amount))),
    lineDiscounts: money(sumOf(lines.map((l) => l.discountAmount))),
    billDiscount: money(pricing.discountAmount),
    net: money(pricing.subtotal - pricing.discountAmount),
    tax: money(pricing.taxAmount),
    total: money(pricing.total),
    pricesIncludeTax: pricing.taxContext?.pricesIncludeTax === true,
    taxRegime: breakdown?.regime ?? null,
    taxHeads: Object.fromEntries(
      Object.entries(breakdown?.componentTotals ?? {}).map(([k, v]) => [
        k,
        money(v),
      ]),
    ),
    taxRates: (breakdown?.rateSummary ?? []).map((r) => ({
      rate: r.rate,
      taxableValue: money(r.taxableValue),
      tax: money(r.total),
    })),
  };
}

/** The quote mapped back onto the estimate's lines, in their order. */
export function pricedEstimate(
  lines: readonly StoredEstimateLine[],
  quote: EstimateQuote,
  result: QuoteOrderResult,
): StoredEstimatePricing {
  const rates = chargedRates(result.pricing);
  const extraById = new Map(quote.extra.map((e) => [e.id, e]));
  const priced = quote.slots.map((slot, i) =>
    slot.kind === 'catalog'
      ? catalogDto(lines[i], result.lines[slot.at], i)
      : manualDto(lines[i], extraById.get(slot.id), rates.get(slot.id), i),
  );
  return { lines: priced, totals: totalsOf(result.pricing, priced) };
}
