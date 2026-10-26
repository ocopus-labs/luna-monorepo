import { UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PurchaseReturnSource } from '@ocopus/domain';
import {
  dec,
  roundMoney,
  roundPrice,
  roundQty,
  ZERO,
  type Decimal,
} from 'src/lib/inventory';

/**
 * Purchase returns / debit notes (RX-06, retail-erp-plan §6 lane A): the pure
 * arithmetic. No I/O; every amount is a `Prisma.Decimal` computed here from
 * the bill lines and items the service read under lock. Client totals are
 * never read.
 *
 * **What a bill line can still return** (checked under the line's lock):
 * - from stock: the quantity the bill matched to what was received, less
 *   what returns already took from stock (`matchedQty − returnedStockQty`);
 * - damaged: pieces the receipt recorded as damaged (never stocked) that the
 *   bill still charged for, i.e. the bill's quantity beyond what it matched,
 *   capped by the receipt line's damaged quantity, each less what returns
 *   already took (`min(qty − matchedQty − returnedDamagedQty,
 *   damagedQty − receipt returnedDamagedQty)`).
 *
 * **Debit note value and tax** (as on the bill): a line returning `q` of a
 * bill line of `qty` takes `q × the bill price` (half-up to the paisa) and
 * each of the bill line's heads × `q ÷ qty` (CGST + SGST or IGST, whichever
 * the bill charged). The return that empties the line takes exactly what is
 * left of its taxable value and heads, so a line returned in parts sums to
 * the bill line to the paisa. Input tax is reversed (ITC reversal) on lines
 * whose ITC the bill claimed; a blocked line reverses none.
 *
 * **Cost basis (stock leaves at what it entered at).** A stock line's goods
 * leave at `q (base) × the receipt line's landed cost per base unit` plus the
 * bill's revaluation share for them: the bill moved `bill price − GRN price`
 * per unit into stock for the goods still on hand when it posted
 * (`revaluedAmount`); a return takes back `q × that difference`, at most what
 * is left of the line's revaluation, and the return that empties the matched
 * quantity takes exactly the rest. The goods returned are on hand, so the
 * units the bill revalued are taken back first. What the debit note is worth
 * beyond (or short of) the stock value goes to the purchase price variance
 * account: e.g. the freight share of returned goods (a cost not recovered,
 * negative), or the price part the bill charged on goods already sold
 * (positive). Damaged lines leave nothing in stock (they never entered it):
 * their whole value reverses the variance account, where the bill's
 * quantity variance for them went.
 *
 * A stock return without a bill leaves at the moving average (`q × avg`;
 * the return that empties the item takes its whole value) and carries no
 * GST (no tax invoice was billed, so no input tax to reverse).
 *
 * **Floors.** Never more out of stock than is on hand (422), never more value
 * than the stock holds; when the return empties the item it takes the
 * item's whole value. What a floor moves goes to the variance account, and a
 * floor that takes less than asked takes that much less of the bill's
 * revaluation back (`revaluationReversed` is what actually left stock). An
 * item that doesn't track stock (never stocked at receipt) moves nothing.
 */

/** A posted bill's line as read under lock, with what returns already took. */
export interface BillLineSource {
  billLineId: string;
  receiptLineId: string;
  inventoryItemId: string;
  description: string;
  hsnCode: string | null;
  unit: string | null;
  /** Billed quantity, purchase unit. */
  qty: Decimal;
  /** Of qty, what the receipt had received (entered stock). */
  matchedQty: Decimal;
  /** Base units per purchase unit (the receipt line's). */
  factor: Decimal;
  unitPrice: Decimal;
  grnUnitCost: Decimal;
  /** The receipt line's landed cost per base unit (what stock learned). */
  landedUnitCostBase: Decimal;
  taxable: Decimal;
  gstRate: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  itcEligible: boolean;
  /** The bill's revaluation of this line on posting (signed). */
  revalued: Decimal;
  returnedStockQty: Decimal;
  returnedDamagedQty: Decimal;
  returnedTaxable: Decimal;
  returnedCgst: Decimal;
  returnedSgst: Decimal;
  returnedIgst: Decimal;
  returnedRevalued: Decimal;
  /** The receipt line's damaged quantity and what returns already took. */
  receiptDamagedQty: Decimal;
  receiptReturnedDamagedQty: Decimal;
}

/** An item as locked for the return. */
export interface ReturnItemOnHand {
  stockBase: Decimal;
  avgCostBase: Decimal;
  trackStock: boolean;
}

/** An item for a return without a bill. */
export interface StockItemSource extends ReturnItemOnHand {
  inventoryItemId: string;
  name: string;
  /** The display unit quantities are entered in, and base units per one. */
  unit: string;
  factor: Decimal;
}

export interface ReturnLineInput {
  billLineId?: string;
  source?: PurchaseReturnSource;
  inventoryItemId?: string;
  /** Purchase unit (bill) or the item's display unit (no bill). */
  quantity: number;
}

export interface ComputedReturnLine {
  index: number;
  source: PurchaseReturnSource;
  billLineId: string | null;
  receiptLineId: string | null;
  inventoryItemId: string;
  description: string;
  hsnCode: string | null;
  unit: string | null;
  qty: Decimal;
  qtyBase: Decimal;
  unitPrice: Decimal;
  taxable: Decimal;
  gstRate: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  itcReversed: boolean;
  stockValue: Decimal;
  revaluationReversed: Decimal;
  varianceAccount: Decimal;
}

export interface ReturnTotals {
  taxable: Decimal;
  cgst: Decimal;
  sgst: Decimal;
  igst: Decimal;
  total: Decimal;
  itcCgst: Decimal;
  itcSgst: Decimal;
  itcIgst: Decimal;
  stockValue: Decimal;
  revaluationReversed: Decimal;
  varianceAccount: Decimal;
}

export interface ComputedReturn {
  lines: ComputedReturnLine[];
  totals: ReturnTotals;
}

/** The most one debit note may hold (the 14,2 money columns). */
const MAX_RETURN_VALUE = '999999999999.99';

export const returnLineInvalid = (
  index: number,
  reason: string,
  message: string,
) =>
  new UnprocessableEntityException({
    code: 'PURCHASE_RETURN_LINE_INVALID',
    message,
    details: { index, reason },
  });

const qtyExceeded = (
  index: number,
  source: PurchaseReturnSource,
  returnable: Decimal,
  what: string,
) =>
  new UnprocessableEntityException({
    code: 'PURCHASE_RETURN_QTY_EXCEEDED',
    message: returnable.gt(0)
      ? `Only ${trim(returnable)} of ${what} can still go back${source === 'damaged' ? ' as damaged' : ''}.`
      : `Nothing of ${what} is left to send back${source === 'damaged' ? ' as damaged' : ''}.`,
    details: { index, source, returnable: returnable.toFixed(3) },
  });

const stockShort = (inventoryItemId: string, onHand: Decimal) =>
  new UnprocessableEntityException({
    code: 'STOCK_WOULD_GO_NEGATIVE',
    message:
      'There is less on hand than that to send back. Count it first if the shelf has more.',
    details: { inventoryItemId, onHandBase: onHand.toFixed(3) },
  });

const trim = (d: Decimal) => d.toFixed(3).replace(/\.?0+$/, '') || '0';

const minDec = (a: Decimal, b: Decimal) => (a.lt(b) ? a : b);
const maxDec = (a: Decimal, b: Decimal) => (a.gt(b) ? a : b);

/** What a bill line can still return, by source. */
export function returnableOf(l: BillLineSource): {
  stock: Decimal;
  damaged: Decimal;
} {
  const stock = maxDec(l.matchedQty.sub(l.returnedStockQty), ZERO);
  const charged = l.qty.sub(l.matchedQty).sub(l.returnedDamagedQty);
  const recorded = l.receiptDamagedQty.sub(l.receiptReturnedDamagedQty);
  return { stock, damaged: maxDec(minDec(charged, recorded), ZERO) };
}

/** Running pools of on-hand quantity and value per item. */
class StockPools {
  private readonly qty = new Map<string, Decimal>();
  private readonly value = new Map<string, Decimal>();
  constructor(private readonly items: ReadonlyMap<string, ReturnItemOnHand>) {
    for (const [id, it] of items) {
      this.qty.set(id, it.stockBase);
      this.value.set(
        id,
        it.stockBase.gt(0) ? it.stockBase.mul(it.avgCostBase) : ZERO,
      );
    }
  }

  tracked(id: string): boolean {
    return !!this.items.get(id)?.trackStock;
  }

  avg(id: string): Decimal {
    return this.items.get(id)?.avgCostBase ?? ZERO;
  }

  /**
   * Take `qtyBase` out at `wanted` (₹), floored: never more than on hand
   * (throws), never more value than held, the whole value when it empties.
   */
  take(id: string, qtyBase: Decimal, wanted: Decimal): Decimal {
    const held = this.qty.get(id) ?? ZERO;
    if (qtyBase.gt(held)) throw stockShort(id, held);
    const value = this.value.get(id) ?? ZERO;
    let out: Decimal;
    if (qtyBase.eq(held)) {
      out = roundMoney(value);
    } else {
      const cap = value.toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
      out = maxDec(minDec(wanted, cap), ZERO);
    }
    const left = held.sub(qtyBase);
    this.qty.set(id, left);
    this.value.set(id, left.isZero() ? ZERO : maxDec(value.sub(out), ZERO));
    return out;
  }
}

function emptyTotals(): ReturnTotals {
  return {
    taxable: ZERO,
    cgst: ZERO,
    sgst: ZERO,
    igst: ZERO,
    total: ZERO,
    itcCgst: ZERO,
    itcSgst: ZERO,
    itcIgst: ZERO,
    stockValue: ZERO,
    revaluationReversed: ZERO,
    varianceAccount: ZERO,
  };
}

function totalsOf(lines: readonly ComputedReturnLine[]): ReturnTotals {
  const t = emptyTotals();
  for (const l of lines) {
    t.taxable = t.taxable.add(l.taxable);
    t.cgst = t.cgst.add(l.cgst);
    t.sgst = t.sgst.add(l.sgst);
    t.igst = t.igst.add(l.igst);
    t.stockValue = t.stockValue.add(l.stockValue);
    t.revaluationReversed = t.revaluationReversed.add(l.revaluationReversed);
    t.varianceAccount = t.varianceAccount.add(l.varianceAccount);
    if (l.itcReversed) {
      t.itcCgst = t.itcCgst.add(l.cgst);
      t.itcSgst = t.itcSgst.add(l.sgst);
      t.itcIgst = t.itcIgst.add(l.igst);
    }
  }
  t.total = t.taxable.add(t.cgst).add(t.sgst).add(t.igst);
  if (t.total.gt(MAX_RETURN_VALUE)) {
    throw returnLineInvalid(
      0,
      'too_large',
      'This return is too large for one debit note. Split it.',
    );
  }
  if (lines.length === 0) {
    throw returnLineInvalid(0, 'nothing', 'This return sends nothing back.');
  }
  if (t.taxable.lte(0)) {
    throw returnLineInvalid(
      0,
      'zero_value',
      'These goods carry no value, so there is nothing to put on a debit note.',
    );
  }
  return t;
}

function qtyOf(index: number, quantity: number, what: string): Decimal {
  const q = roundQty(dec(Number.isFinite(quantity) ? quantity : 0));
  if (q.lte(0)) {
    throw returnLineInvalid(
      index,
      'nothing',
      `Enter how many ${what} go back.`,
    );
  }
  return q;
}

/**
 * Compute a return against one posted bill. `lines` are that bill's lines
 * (goods only) as locked now; `items` the items they stock, locked.
 */
export function computeBillReturn(
  inputs: readonly ReturnLineInput[],
  lines: ReadonlyMap<string, BillLineSource>,
  items: ReadonlyMap<string, ReturnItemOnHand>,
): ComputedReturn {
  const pools = new StockPools(items);
  // Running "already returned" per bill line, so two inputs of one line
  // (stock and damaged) see each other.
  const running = new Map<string, BillLineSource>();
  const seen = new Set<string>();
  const out: ComputedReturnLine[] = [];
  inputs.forEach((input, index) => {
    if (!input.billLineId) {
      throw returnLineInvalid(index, 'source', 'Pick the bill line to return.');
    }
    const base = lines.get(input.billLineId);
    if (!base) {
      throw returnLineInvalid(
        index,
        'unknown',
        'A line returns goods that are not on this bill. Reload and pick it again.',
      );
    }
    const source: PurchaseReturnSource =
      input.source === 'damaged' ? 'damaged' : 'stock';
    const key = `${base.billLineId}:${source}`;
    if (seen.has(key)) {
      throw returnLineInvalid(
        index,
        'duplicate',
        `${base.description} is on this return twice. Enter it once with the total.`,
      );
    }
    seen.add(key);
    const l = running.get(base.billLineId) ?? base;
    const q = qtyOf(index, input.quantity, base.description);
    const returnable = returnableOf(l);
    const cap = source === 'damaged' ? returnable.damaged : returnable.stock;
    if (q.gt(cap)) throw qtyExceeded(index, source, cap, base.description);

    // Value and heads in proportion; the return that empties the line takes
    // exactly what is left of it.
    const after = l.returnedStockQty.add(l.returnedDamagedQty).add(q);
    const empties = after.eq(l.qty);
    const share = (whole: Decimal, done: Decimal, calc: Decimal) =>
      empties
        ? whole.sub(done)
        : maxDec(minDec(roundMoney(calc), whole.sub(done)), ZERO);
    const taxable = share(l.taxable, l.returnedTaxable, q.mul(l.unitPrice));
    const cgst = share(l.cgst, l.returnedCgst, l.cgst.mul(q).div(l.qty));
    const sgst = share(l.sgst, l.returnedSgst, l.sgst.mul(q).div(l.qty));
    const igst = share(l.igst, l.returnedIgst, l.igst.mul(q).div(l.qty));
    const qtyBase = roundQty(q.mul(l.factor));

    let stockValue = ZERO;
    let revaluationReversed = ZERO;
    if (source === 'stock') {
      const left = l.revalued.sub(l.returnedRevalued);
      const emptiesMatched = l.returnedStockQty.add(q).eq(l.matchedQty);
      if (!l.revalued.isZero()) {
        const perUnit = roundMoney(q.mul(l.unitPrice.sub(l.grnUnitCost)));
        if (emptiesMatched) revaluationReversed = left;
        else if (l.revalued.gt(0))
          revaluationReversed = maxDec(minDec(perUnit, left), ZERO);
        else revaluationReversed = minDec(maxDec(perUnit, left), ZERO);
      }
      if (pools.tracked(l.inventoryItemId)) {
        const wanted = roundMoney(qtyBase.mul(l.landedUnitCostBase)).add(
          revaluationReversed,
        );
        stockValue = pools.take(l.inventoryItemId, qtyBase, wanted);
        // A floor that took less out of stock than asked took less of the
        // bill's revaluation back: record what actually left (the rest of
        // the line's revaluation stays open for a later return).
        const short = wanted.sub(stockValue);
        if (short.gt(0) && revaluationReversed.gt(0)) {
          revaluationReversed = maxDec(revaluationReversed.sub(short), ZERO);
        }
      }
    }
    out.push({
      index,
      source,
      billLineId: l.billLineId,
      receiptLineId: l.receiptLineId,
      inventoryItemId: l.inventoryItemId,
      description: l.description,
      hsnCode: l.hsnCode,
      unit: l.unit,
      qty: q,
      qtyBase,
      unitPrice: l.unitPrice,
      taxable,
      gstRate: l.gstRate,
      cgst,
      sgst,
      igst,
      itcReversed: l.itcEligible,
      stockValue,
      revaluationReversed,
      varianceAccount: taxable.sub(stockValue),
    });
    running.set(l.billLineId, {
      ...l,
      returnedStockQty:
        source === 'stock' ? l.returnedStockQty.add(q) : l.returnedStockQty,
      returnedDamagedQty:
        source === 'damaged'
          ? l.returnedDamagedQty.add(q)
          : l.returnedDamagedQty,
      receiptReturnedDamagedQty:
        source === 'damaged'
          ? l.receiptReturnedDamagedQty.add(q)
          : l.receiptReturnedDamagedQty,
      returnedTaxable: l.returnedTaxable.add(taxable),
      returnedCgst: l.returnedCgst.add(cgst),
      returnedSgst: l.returnedSgst.add(sgst),
      returnedIgst: l.returnedIgst.add(igst),
      returnedRevalued: l.returnedRevalued.add(revaluationReversed),
    });
  });
  // Two bill lines of one receipt line share its damaged pieces.
  const damagedByReceiptLine = new Map<string, Decimal>();
  for (const l of out) {
    if (l.source !== 'damaged' || !l.receiptLineId) continue;
    const sum = (damagedByReceiptLine.get(l.receiptLineId) ?? ZERO).add(l.qty);
    damagedByReceiptLine.set(l.receiptLineId, sum);
    const src = lines.get(l.billLineId ?? '');
    if (src) {
      const recorded = src.receiptDamagedQty.sub(src.receiptReturnedDamagedQty);
      if (sum.gt(recorded)) {
        throw qtyExceeded(
          l.index,
          'damaged',
          maxDec(recorded.sub(sum.sub(l.qty)), ZERO),
          l.description,
        );
      }
    }
  }
  return { lines: out, totals: totalsOf(out) };
}

/**
 * Compute a return from stock without a bill: each item at its moving
 * average (the return that empties it takes its whole value), no GST.
 */
export function computeStockReturn(
  inputs: readonly ReturnLineInput[],
  items: ReadonlyMap<string, StockItemSource>,
): ComputedReturn {
  const pools = new StockPools(items);
  const seen = new Set<string>();
  const out: ComputedReturnLine[] = inputs.map((input, index) => {
    const it = input.inventoryItemId
      ? items.get(input.inventoryItemId)
      : undefined;
    if (!it) {
      throw returnLineInvalid(
        index,
        'unknown',
        'A line returns an item that is not on this business. Reload and pick it again.',
      );
    }
    if (seen.has(it.inventoryItemId)) {
      throw returnLineInvalid(
        index,
        'duplicate',
        `${it.name} is on this return twice. Enter it once with the total.`,
      );
    }
    seen.add(it.inventoryItemId);
    if (!it.trackStock) {
      throw returnLineInvalid(
        index,
        'untracked',
        `${it.name} doesn't track stock, so it can't be sent back from stock.`,
      );
    }
    const q = qtyOf(index, input.quantity, it.name);
    const qtyBase = roundQty(q.mul(it.factor));
    const wanted = roundMoney(qtyBase.mul(pools.avg(it.inventoryItemId)));
    const value = pools.take(it.inventoryItemId, qtyBase, wanted);
    return {
      index,
      source: 'stock' as const,
      billLineId: null,
      receiptLineId: null,
      inventoryItemId: it.inventoryItemId,
      description: it.name,
      hsnCode: null,
      unit: it.unit,
      qty: q,
      qtyBase,
      unitPrice: roundPrice(value.div(q)),
      taxable: value,
      gstRate: ZERO,
      cgst: ZERO,
      sgst: ZERO,
      igst: ZERO,
      itcReversed: false,
      stockValue: value,
      revaluationReversed: ZERO,
      varianceAccount: ZERO,
    };
  });
  return { lines: out, totals: totalsOf(out) };
}
