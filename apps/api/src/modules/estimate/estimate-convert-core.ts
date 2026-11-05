// RX-70: the pure parts of converting an estimate to an order: which quote
// errors mean "no longer sold", the bill discount the order takes, each
// line then and now, and the refusals before any order is made.
import { BadRequestException, ConflictException } from '@nestjs/common';
import { priceChange } from '@ocopus/domain';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import type { QuoteOrderResult } from 'src/modules/order';
import type {
  ConvertEstimateDto,
  EstimateConvertLineDto,
  EstimateLineDto,
  EstimateTotalsDto,
} from './dto/estimate.dto';
import type { StoredEstimateLine } from './estimate-pricing';
import {
  pricingOf,
  type Amount,
  type EstimateRow,
  type LineIndex,
} from './estimate-present';

/** A catalog line the catalog no longer sells (gone, unavailable, variant gone). */
const UNSELLABLE = new Set([
  'item_not_found',
  'item_unavailable',
  'variant_unknown',
  'variant_unavailable',
  'variant_required',
  'combo_component_unavailable',
]);

interface ItemInvalid {
  code?: string;
  details?: { reason?: string; lineIndex?: number };
}

function itemInvalidOf(error: unknown): ItemInvalid['details'] | null {
  if (!(error instanceof BadRequestException)) return null;
  const body = error.getResponse() as ItemInvalid;
  return body?.code === 'ORDER_ITEM_INVALID' ? (body.details ?? {}) : null;
}

const isUnsellable = (reason: string | undefined): boolean =>
  !!reason && UNSELLABLE.has(reason);

/** The line a quote refused because the catalog no longer sells it, else null. */
export function unsellableIndex(error: unknown): LineIndex | null {
  const details = itemInvalidOf(error);
  if (!isUnsellable(details?.reason)) return null;
  return details?.lineIndex ?? null;
}

export type BillDiscount = { type: 'percentage' | 'fixed'; value: number };

const netOf = (l: EstimateLineDto): Amount =>
  Number(l.amount) - Number(l.discountAmount);

const sumNet = (lines: readonly EstimateLineDto[]): Amount =>
  lines.reduce((s, l) => s + netOf(l), 0);

/** A fixed amount pro-rated to the catalog lines' share of the estimate. */
function catalogShare(value: Amount, lines: readonly EstimateLineDto[]) {
  const all = sumNet(lines);
  const catalog = sumNet(lines.filter((l) => l.kind === 'catalog'));
  if (!(all > 0) || catalog >= all) return value;
  return roundMoney((value * catalog) / all);
}

/**
 * The bill discount the order takes. A percentage stays as it is. A fixed
 * amount is the estimate's: when typed lines are left off, the order gets
 * the catalog lines' share of it (by their value on the estimate), never
 * the whole amount on fewer goods.
 */
export function orderDiscount(
  row: Pick<EstimateRow, 'discount' | 'pricing'>,
): BillDiscount | null {
  const d = row.discount as BillDiscount | null;
  if (d?.type !== 'fixed') return d;
  const value = catalogShare(d.value, pricingOf(row).lines);
  return value > 0 ? { type: 'fixed', value } : null;
}

/** The catalog lines that can still be sold, quoted today. */
export interface TodayQuote {
  /** Index into the estimate's lines → the quote's line. */
  priced: Map<number, QuoteOrderResult['lines'][number]>;
  unavailable: Set<number>;
  result: QuoteOrderResult | null;
  /** The estimate line index of each quoted item, in order. */
  order: number[];
}

/** One estimate line then and now (typed lines and lines no longer sold have no "now"). */
export function convertLineOf(
  before: EstimateLineDto,
  stored: StoredEstimateLine,
  today: TodayQuote,
): EstimateConvertLineDto {
  const base = {
    lineIndex: before.lineIndex,
    name: before.name,
    quantity: before.quantity,
    before: before.amount,
    beforeUnit: before.unitPrice,
  };
  const q =
    stored.kind === 'manual' ? null : today.priced.get(before.lineIndex);
  if (!q) {
    const change = stored.kind === 'manual' ? 'manual' : 'unavailable';
    return { ...base, change, now: null, nowUnit: null };
  }
  const nowUnit = roundMoney(q.basePrice + q.modifierUnitPrice);
  return {
    ...base,
    change: priceChange(before.unitPrice, nowUnit),
    now: roundMoney(q.totalPrice).toFixed(2),
    nowUnit: nowUnit.toFixed(2),
  };
}

/** The lines going on the order, at today's prices (for the order's totals). */
export function todayLinesOf(
  lines: readonly EstimateConvertLineDto[],
  priced: readonly EstimateLineDto[],
): EstimateLineDto[] {
  return lines
    .filter((l) => l.now !== null)
    .map((l) => ({
      ...priced[l.lineIndex],
      amount: l.now,
      unitPrice: l.nowUnit,
    }));
}

/** Anything priced differently from the estimate. */
export function convertChanged(
  lines: readonly EstimateConvertLineDto[],
  today: EstimateTotalsDto | null,
  before: EstimateTotalsDto,
): boolean {
  if (lines.some((l) => l.change !== 'same')) return true;
  return today?.total !== before.total;
}

/** The parts of a conversion preview the refusals read. */
export interface ConvertCheck {
  stored: readonly StoredEstimateLine[];
  today: TodayQuote;
  totals: EstimateTotalsDto | null;
}

function assertTypedLinesLeftOff(p: ConvertCheck, dto: ConvertEstimateDto) {
  const typed = p.stored.some((l) => l.kind === 'manual');
  if (!typed || dto.dropManualLines) return;
  throw new ConflictException({
    code: 'ESTIMATE_MANUAL_LINES',
    message:
      'Typed lines aren’t on the catalog, so they can’t go on the order. Leave them off, or add them to the catalog first.',
  });
}

function assertSomethingToConvert(p: ConvertCheck): EstimateTotalsDto {
  const nothing = !p.today.result || p.today.order.length === 0;
  if (nothing || !p.totals) {
    throw new ConflictException({
      code: 'ESTIMATE_NOTHING_TO_CONVERT',
      message: 'None of these items can be sold today.',
    });
  }
  return p.totals;
}

function assertConfirmedTotal(totals: EstimateTotalsDto, expected: Amount) {
  if (Math.round(expected * 100) === Math.round(Number(totals.total) * 100)) {
    return;
  }
  throw new ConflictException({
    code: 'ESTIMATE_REPRICED',
    message:
      'Prices changed since you checked. Look at the new total and confirm again.',
    details: { total: totals.total },
  });
}

/**
 * Refused before any order is made: typed lines not left off, nothing left
 * to sell, a total other than the one confirmed. Returns today's totals.
 */
export function assertConvertible(
  p: ConvertCheck,
  dto: ConvertEstimateDto,
): EstimateTotalsDto {
  assertTypedLinesLeftOff(p, dto);
  const totals = assertSomethingToConvert(p);
  assertConfirmedTotal(totals, dto.expectedTotal);
  return totals;
}

/** The order's lines: today's server price, the estimate's quantities and discounts. */
export function orderItemsOf(p: ConvertCheck, dto: ConvertEstimateDto) {
  return p.today.order.map((i) => {
    const s = p.stored[i];
    const q = p.today.priced.get(i);
    return {
      menuItemId: q.menuItemId,
      name: q.name,
      quantity: s.quantity,
      // Today's price, as the server just priced it: `createOrder` checks it
      // against the catalog again inside its own pricing.
      basePrice: q.basePrice,
      ...(s.variantId && { variantId: s.variantId }),
      ...(s.discount && { discount: s.discount }),
      ...(dto.stockOverride && { stockOverride: true }),
    };
  });
}
