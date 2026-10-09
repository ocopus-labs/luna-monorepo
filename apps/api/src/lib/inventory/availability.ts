import { Prisma } from '@prisma/client';
import type {
  CatalogStockState,
  CustomerAvailabilityMode,
  PosAvailabilityMode,
} from '@ocopus/domain';
import { dec, grossForYield, type Decimal, type DecimalLike } from './units';

/**
 * Stock-based availability (auto-86, inventory-brief §5.3, §6.6, BE-INV-08,
 * D5). Pure.
 *
 * Portions of a dish = min over its gating lines of
 * `floor(stock_base / gross per portion)`; `out` at 0 (or below), `low` at or
 * under the business threshold. A line gates only when its ingredient tracks
 * stock and gates availability (supply items never do). A dish whose recipe
 * has no gating line, or whose "Stop selling when out" is off, never goes
 * out (the latter still shows low).
 */

export interface GatingLine {
  inventoryItemId: string;
  /** Net per portion, base units. */
  qtyBase: DecimalLike;
  yieldPct: DecimalLike;
  stockBase: DecimalLike;
  trackStock: boolean;
  gatesAvailability: boolean;
}

export interface PortionResult {
  /** null = nothing gates this recipe. */
  portions: Decimal | null;
  limitingItemId: string | null;
}

export function portionsFor(
  lines: readonly GatingLine[],
  scale: DecimalLike = 1,
): PortionResult {
  let best: Decimal | null = null;
  let limiting: string | null = null;
  for (const l of lines) {
    if (!l.trackStock || !l.gatesAvailability) continue;
    const gross = grossForYield(l.qtyBase, l.yieldPct).mul(dec(scale));
    if (gross.lte(0)) continue;
    const stock = dec(l.stockBase);
    const portions = stock.lte(0)
      ? dec(0)
      : stock.div(gross).toDecimalPlaces(0, Prisma.Decimal.ROUND_DOWN);
    if (best === null || portions.lt(best)) {
      best = portions;
      limiting = l.inventoryItemId;
    }
  }
  return { portions: best, limitingItemId: limiting };
}

export function stockStateFor(
  result: PortionResult,
  lowThreshold: number,
  stopWhenOut = true,
): CatalogStockState {
  if (result.portions === null) return 'ok';
  if (result.portions.lte(0)) return stopWhenOut ? 'out' : 'low';
  if (result.portions.lte(lowThreshold)) return 'low';
  return 'ok';
}

/** What a channel does with an `out` line. */
export type ChannelVerdict = 'allow' | 'warn' | 'block';

/**
 * POS warns (the server refuses until the line carries `stockOverride`,
 * which the confirm sets); QR/online block or warn per settings; `off` never
 * looks at stock.
 */
export function verdictFor(
  state: CatalogStockState | undefined,
  mode: PosAvailabilityMode | CustomerAvailabilityMode,
): ChannelVerdict {
  if (state !== 'out' || mode === 'off') return 'allow';
  return mode === 'block' ? 'block' : 'warn';
}

/** The key of a `catalog_stock_state` row: '' for the item itself. */
export function stockStateKey(menuItemId: string, optionId = ''): string {
  return `${menuItemId}\u0000${optionId}`;
}
