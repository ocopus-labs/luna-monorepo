import { stockHealthOf } from './replenishment.service';
import type { ReplenishmentSuggestionDto } from './dto';

/** RX-43 HQ stock health: low / over against the outlet's own reorder levels. */
const line = (
  id: string,
  onHand: string,
  min: string,
  max: string | null,
  problem: string | null = null,
): ReplenishmentSuggestionDto => ({
  inventoryItemId: id,
  name: id,
  sku: id.toUpperCase(),
  displayUnit: 'piece',
  mode: 'fixed',
  onHand,
  onOrder: '0.000',
  inbound: '0.000',
  committed: '0.000',
  position: onHand,
  dailyDemand: '0.000',
  velocityDays: 28,
  min,
  max,
  suggestedQty: '0.000',
  source: 'supplier',
  supplier: null,
  warehouse: null,
  problem,
});

describe('stockHealthOf', () => {
  it('low at or below min, over above max, low first; unknown units skipped', () => {
    const h = stockHealthOf([
      line('over', '30.000', '5.000', '20.000'),
      line('ok', '10.000', '5.000', '20.000'),
      line('edge', '5.000', '5.000', null),
      line('neg', '-2.000', '0.000', null),
      line('nomax', '999.000', '5.000', null),
      line('unit', '0.000', '0.000', null, 'unknown_unit'),
    ]);
    expect(h.low).toBe(2);
    expect(h.over).toBe(1);
    expect(h.lines.map((l) => [l.inventoryItemId, l.state])).toEqual([
      ['edge', 'low'],
      ['neg', 'low'],
      ['over', 'over'],
    ]);
  });
});
