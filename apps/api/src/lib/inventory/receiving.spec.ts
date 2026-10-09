import { receiveVariancePct, receiveVerdict } from './receiving';

const ON = { enforced: true, tolerancePct: '2', overMaxPct: '10' };
const OFF = { enforced: false, tolerancePct: '2', overMaxPct: '10' };
const kg10 = { orderedBase: '10000', receivedBeforeBase: '0', baseUnit: 'g' };

describe('receiving tolerance (inventory-brief §9.3 C, D14, BE-INV-14)', () => {
  it('9.85 kg of 10 kg is −1.5 %: within, the line closes', () => {
    const v = receiveVerdict({ ...kg10, qtyBase: '9850' }, ON);
    expect(v.verdict).toBe('within');
    expect(v.closes).toBe(true);
    expect(v.needsReason).toBe(false);
    expect(v.variancePct.toFixed(2)).toBe('-1.50');
    expect(v.receivedTotalBase.toFixed(3)).toBe('9850.000');
  });

  it('exactly −2 % and +2 % are still within', () => {
    expect(receiveVerdict({ ...kg10, qtyBase: '9800' }, ON).verdict).toBe(
      'within',
    );
    expect(receiveVerdict({ ...kg10, qtyBase: '10200' }, ON).verdict).toBe(
      'within',
    );
  });

  it('9.70 kg is −3.0 %: stays open unless closed short', () => {
    const open = receiveVerdict({ ...kg10, qtyBase: '9700' }, ON);
    expect(open.verdict).toBe('short_open');
    expect(open.closes).toBe(false);
    expect(open.needsReason).toBe(false);
    expect(open.variancePct.toFixed(2)).toBe('-3.00');

    const closed = receiveVerdict(
      { ...kg10, qtyBase: '9700', closeShort: true },
      ON,
    );
    expect(closed.verdict).toBe('short_closed');
    expect(closed.closes).toBe(true);
    expect(closed.needsReason).toBe(true);
  });

  it('10.40 kg is +4 %: accepted with a reason', () => {
    const v = receiveVerdict({ ...kg10, qtyBase: '10400' }, ON);
    expect(v.verdict).toBe('over');
    expect(v.closes).toBe(true);
    expect(v.needsReason).toBe(true);
    expect(v.overLimit).toBe(false);
    expect(v.variancePct.toFixed(2)).toBe('4.00');
  });

  it('+10 % is the limit; 11.20 kg (+12 %) is refused', () => {
    expect(receiveVerdict({ ...kg10, qtyBase: '11000' }, ON).overLimit).toBe(
      false,
    );
    const v = receiveVerdict({ ...kg10, qtyBase: '11200' }, ON);
    expect(v.overLimit).toBe(true);
    expect(v.variancePct.toFixed(2)).toBe('12.00');
  });

  it('judges the cumulative total: 5 kg then 4.9 kg closes on the second', () => {
    const first = receiveVerdict({ ...kg10, qtyBase: '5000' }, ON);
    expect(first.verdict).toBe('short_open');
    const second = receiveVerdict(
      { ...kg10, receivedBeforeBase: '5000', qtyBase: '4900' },
      ON,
    );
    expect(second.verdict).toBe('within');
    expect(second.receivedTotalBase.toFixed(3)).toBe('9900.000');
  });

  it('count items are exact: 23 of 24 cans stays open; 25 is over', () => {
    const cans = { orderedBase: '24', receivedBeforeBase: '0', baseUnit: 'pc' };
    expect(receiveVerdict({ ...cans, qtyBase: '24' }, ON).verdict).toBe(
      'within',
    );
    const short = receiveVerdict({ ...cans, qtyBase: '23.6' }, ON);
    expect(short.verdict).toBe('short_open');
    expect(short.tolerancePct.toFixed()).toBe('0');
    expect(receiveVerdict({ ...cans, qtyBase: '25' }, ON).verdict).toBe('over');
  });

  it('enforcement off: no ±2 % close and no over cap (reason still needed)', () => {
    expect(receiveVerdict({ ...kg10, qtyBase: '9850' }, OFF).verdict).toBe(
      'short_open',
    );
    expect(receiveVerdict({ ...kg10, qtyBase: '10000' }, OFF).verdict).toBe(
      'within',
    );
    const big = receiveVerdict({ ...kg10, qtyBase: '15000' }, OFF);
    expect(big.verdict).toBe('over');
    expect(big.needsReason).toBe(true);
    expect(big.overLimit).toBe(false);
  });

  it('closing short with nothing more arriving (qty 0)', () => {
    const v = receiveVerdict(
      { ...kg10, receivedBeforeBase: '6000', qtyBase: '0', closeShort: true },
      ON,
    );
    expect(v.verdict).toBe('short_closed');
    expect(v.variancePct.toFixed(2)).toBe('-40.00');
  });

  it('a short within tolerance ignores closeShort (it closes as received)', () => {
    const v = receiveVerdict(
      { ...kg10, qtyBase: '9900', closeShort: true },
      ON,
    );
    expect(v.verdict).toBe('within');
    expect(v.needsReason).toBe(false);
  });

  it('variance % rounds half-up to 2 dp and is 0 without an order', () => {
    expect(receiveVariancePct('3', '3.0001').toFixed(2)).toBe('0.00');
    expect(receiveVariancePct('300', '301.5').toFixed(2)).toBe('0.50');
    expect(receiveVariancePct('0', '5').toFixed(2)).toBe('0.00');
  });
});
