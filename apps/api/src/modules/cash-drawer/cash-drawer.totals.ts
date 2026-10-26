import type { CashTransaction } from './interfaces/cash-drawer.interface';
import type {
  DrawerMovementDto,
  DrawerTotalsDto,
  DrawerUserDto,
} from './dto/cash-drawer-response.dto';

/**
 * The drawer's reconciliation, in one place (BE-FIN-01): used by `current`,
 * close and session detail, so the expected amount a manager sees while the
 * drawer is open is exactly what close records.
 *
 * All arithmetic is in minor units (paise) and converted back once, so a
 * run of 100.10 + 200.20 sales can't drift by a float epsilon.
 */

export interface DrawerSessionLike {
  openingAmount: unknown;
  cashIn: unknown;
  cashOut: unknown;
}

export const toMinor = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};

export const fromMinor = (minor: number): number => minor / 100;

const entries = (value: unknown): CashTransaction[] =>
  Array.isArray(value)
    ? (value as CashTransaction[]).filter(
        (e) => e !== null && typeof e === 'object',
      )
    : [];

export function drawerTotals(session: DrawerSessionLike): DrawerTotalsDto {
  const cashIn = entries(session.cashIn);
  const cashOut = entries(session.cashOut);

  let sales = 0;
  let salesCount = 0;
  let late = 0;
  let lateCount = 0;
  let adjustments = 0;
  let adjustmentsCount = 0;
  let tips = 0;
  let tipsCount = 0;
  let receipts = 0;
  let receiptsCount = 0;
  let inTotal = 0;
  for (const e of cashIn) {
    const m = toMinor(e.amount);
    inTotal += m;
    if (e.type === 'adjustment') {
      adjustments += m;
      adjustmentsCount += 1;
    } else if (e.type === 'receipt') {
      // RX-31: money against an account, not a sale.
      receipts += m;
      receiptsCount += 1;
    } else {
      // QA P0-5: a cash tip is in the drawer but is not a sale.
      const tip = Math.min(Math.max(0, toMinor(e.tip)), m);
      if (tip > 0) {
        tips += tip;
        tipsCount += 1;
      }
      sales += m - tip;
      salesCount += 1;
    }
    if (e.late) {
      late += m;
      lateCount += 1;
    }
  }

  let refunds = 0;
  let refundsCount = 0;
  let payouts = 0;
  let payoutsCount = 0;
  let outTotal = 0;
  for (const e of cashOut) {
    const m = toMinor(e.amount);
    outTotal += m;
    if (e.type === 'payout') {
      payouts += m;
      payoutsCount += 1;
    } else {
      refunds += m;
      refundsCount += 1;
    }
  }

  const opening = toMinor(session.openingAmount);
  return {
    openingAmount: fromMinor(opening),
    salesCount,
    salesTotal: fromMinor(sales),
    refundsCount,
    refundsTotal: fromMinor(refunds),
    payoutsCount,
    payoutsTotal: fromMinor(payouts),
    receiptsCount,
    receiptsTotal: fromMinor(receipts),
    adjustmentsCount,
    adjustmentsTotal: fromMinor(adjustments),
    cashInCount: cashIn.length,
    cashInTotal: fromMinor(inTotal),
    cashOutCount: cashOut.length,
    cashOutTotal: fromMinor(outTotal),
    expectedAmount: fromMinor(opening + inTotal - outTotal),
    lateCashCount: lateCount,
    lateCashTotal: fromMinor(late),
    tipsCount,
    tipsTotal: fromMinor(tips),
  };
}

/** Ids of everyone who moved cash in the session (for name lookup). */
export function movementActorIds(session: DrawerSessionLike): string[] {
  const ids = new Set<string>();
  for (const e of [...entries(session.cashIn), ...entries(session.cashOut)]) {
    if (typeof e.performedBy === 'string' && e.performedBy) {
      ids.add(e.performedBy);
    }
  }
  return [...ids];
}

function kindOf(e: CashTransaction, out: boolean): DrawerMovementDto['kind'] {
  if (out) return e.type === 'payout' ? 'payout' : 'refund';
  if (e.type === 'adjustment') return 'adjustment';
  if (e.type === 'receipt') return 'receipt';
  // Rows written before `split` existed are recognised by their description.
  if (e.split || /\(split\)/i.test(e.description ?? '')) return 'split_sale';
  return 'sale';
}

/** Every movement, newest first, signed (+ into the drawer, − out of it). */
export function drawerMovements(
  session: DrawerSessionLike,
  names: ReadonlyMap<string, string | null>,
): DrawerMovementDto[] {
  const toDto = (e: CashTransaction, out: boolean): DrawerMovementDto => {
    const minor = toMinor(e.amount);
    const by =
      typeof e.performedBy === 'string' && e.performedBy
        ? ({
            id: e.performedBy,
            name: names.get(e.performedBy) ?? null,
          } satisfies DrawerUserDto)
        : null;
    return {
      id: String(e.id ?? ''),
      kind: kindOf(e, out),
      direction: out ? 'out' : 'in',
      amount: fromMinor(out ? -minor : minor),
      orderId: e.orderId ?? null,
      orderNumber: e.orderNumber ?? null,
      paymentId: e.paymentId ?? null,
      performedBy: by,
      performedAt: String(e.performedAt ?? ''),
      ...(e.late && { late: true }),
      ...(!out && toMinor(e.tip) > 0 && { tip: fromMinor(toMinor(e.tip)) }),
    };
  };
  return [
    ...entries(session.cashIn).map((e) => toDto(e, false)),
    ...entries(session.cashOut).map((e) => toDto(e, true)),
  ].sort((a, b) => (a.performedAt < b.performedAt ? 1 : -1));
}
