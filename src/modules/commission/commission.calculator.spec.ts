import {
  calculateCommissions,
  type CommissionInput,
  type CommissionLine,
} from './commission.calculator';

/**
 * The payout arithmetic. Money path, so these are the tests that matter most in
 * this feature — everything else is plumbing around what this file decides.
 */

const line = (over: Partial<CommissionLine> = {}): CommissionLine => ({
  menuItemId: 'svc-1',
  name: "Women's Haircut",
  amount: 1000,
  quantity: 1,
  staffId: 'bu-1',
  ...over,
});

const run = (over: Partial<CommissionInput> = {}) =>
  calculateCommissions({
    lines: [line()],
    staffRates: { 'bu-1': { type: 'percentage', value: 40 } },
    ...over,
  });

describe('calculateCommissions', () => {
  describe('who earns', () => {
    it('pays the staff member on the line', () => {
      const [earning] = run();
      expect(earning.businessUserId).toBe('bu-1');
      expect(earning.amount).toBe(400);
    });

    it('pays nobody for a line with no staff', () => {
      // A walk-in rung up at the till names nobody. That is not an error and
      // not a zero — there is simply no payout line.
      expect(run({ lines: [line({ staffId: null })] })).toEqual([]);
    });

    it('pays nobody when the member is not on commission', () => {
      expect(run({ staffRates: { 'bu-1': null } })).toEqual([]);
    });

    it('pays nobody when the member has no rate at all', () => {
      // `staffRates` is built from a tenant-scoped query, so an id that is
      // absent is an id that does not belong to this business.
      expect(run({ staffRates: {} })).toEqual([]);
    });

    it('splits a multi-line order between the people who did the work', () => {
      const earnings = calculateCommissions({
        lines: [
          line({ staffId: 'bu-1', name: 'Colour', amount: 2000 }),
          line({ staffId: 'bu-2', name: 'Cut', amount: 1000 }),
        ],
        staffRates: {
          'bu-1': { type: 'percentage', value: 40 },
          'bu-2': { type: 'percentage', value: 25 },
        },
      });
      expect(earnings.map((e) => [e.businessUserId, e.amount])).toEqual([
        ['bu-1', 800],
        ['bu-2', 250],
      ]);
    });
  });

  describe('which rate wins', () => {
    it('prefers the service rate over the staff rate', () => {
      // Putting a rate on a service is a deliberate statement about that
      // service, so it beats the stylist's default.
      const [earning] = run({
        lines: [line({ serviceRate: { type: 'percentage', value: 10 } })],
      });
      expect(earning.amount).toBe(100);
      expect(earning.source).toBe('service');
    });

    it('records which rule it used', () => {
      const [fromStaff] = run();
      expect(fromStaff.source).toBe('staff');
    });

    it('treats a service rate of zero as a real override, not an absence', () => {
      // The distinction that makes "this treatment earns nothing" expressible.
      // A truthiness check here would fall through to the stylist's 40%.
      expect(
        run({
          lines: [line({ serviceRate: { type: 'percentage', value: 0 } })],
        }),
      ).toEqual([]);
    });

    it('falls back to the staff rate when the service sets none', () => {
      const [earning] = run({ lines: [line({ serviceRate: null })] });
      expect(earning.source).toBe('staff');
      expect(earning.amount).toBe(400);
    });
  });

  describe('the arithmetic', () => {
    it('takes a percentage of the line total', () => {
      const [earning] = run({
        lines: [line({ amount: 1250 })],
        staffRates: { 'bu-1': { type: 'percentage', value: 15 } },
      });
      expect(earning.amount).toBe(187.5);
    });

    it('rounds to the minor unit', () => {
      // The column is DECIMAL(10,2); returning 12.333333 would mean the number
      // reported and the number stored disagree.
      const [earning] = run({
        lines: [line({ amount: 123.45 })],
        staffRates: { 'bu-1': { type: 'percentage', value: 10 } },
      });
      expect(earning.amount).toBe(12.35);
    });

    it('pays a flat rate per unit, not per line', () => {
      // Two haircuts at a flat 200 is 400. `amount` already carries the
      // quantity, so a flat rate must too or the two rate types would disagree
      // about what a line of quantity 2 means.
      const [earning] = run({
        lines: [line({ quantity: 2, amount: 2000 })],
        staffRates: { 'bu-1': { type: 'flat', value: 200 } },
      });
      expect(earning.amount).toBe(400);
    });

    it('ignores the line total for a flat rate', () => {
      const [cheap] = run({
        lines: [line({ amount: 100 })],
        staffRates: { 'bu-1': { type: 'flat', value: 200 } },
      });
      expect(cheap.amount).toBe(200);
    });

    it('stores what the rate was applied to', () => {
      // "15% of what?" is the first question anyone asks about a payout line.
      const [earning] = run({ lines: [line({ amount: 1000 })] });
      expect(earning.basisAmount).toBe(1000);
      expect(earning.rateType).toBe('percentage');
      expect(earning.rateValue).toBe(40);
    });
  });

  describe('what it refuses to write', () => {
    it('writes nothing for a zero rate', () => {
      expect(
        run({ staffRates: { 'bu-1': { type: 'percentage', value: 0 } } }),
      ).toEqual([]);
    });

    it('writes nothing for a negative rate', () => {
      expect(
        run({ staffRates: { 'bu-1': { type: 'percentage', value: -10 } } }),
      ).toEqual([]);
    });

    it('writes nothing for an unknown rate type', () => {
      expect(
        run({
          staffRates: {
            'bu-1': { type: 'share-of-tips' as 'flat', value: 10 },
          },
        }),
      ).toEqual([]);
    });

    it('writes nothing when the line total is not a number', () => {
      expect(run({ lines: [line({ amount: Number.NaN })] })).toEqual([]);
    });

    it('writes nothing for a free line', () => {
      // A comped service earns no percentage. Writing a 0.00 row would put a
      // line on a payslip that says nothing.
      expect(run({ lines: [line({ amount: 0 })] })).toEqual([]);
    });

    it('returns an empty list for a salon that has configured nothing', () => {
      // The common case, and the one that must cost nothing: an empty report,
      // not pages of zeros.
      expect(
        calculateCommissions({
          lines: [line({ staffId: 'bu-1' }), line({ staffId: 'bu-2' })],
          staffRates: {},
        }),
      ).toEqual([]);
    });
  });

  describe('what ends up on the payslip', () => {
    it('carries the item name and id through', () => {
      const [earning] = run({
        lines: [line({ menuItemId: 'svc-9', name: 'Balayage' })],
      });
      expect(earning.menuItemId).toBe('svc-9');
      expect(earning.itemName).toBe('Balayage');
    });

    it('tolerates a line with no catalog id', () => {
      const [earning] = run({ lines: [line({ menuItemId: null })] });
      expect(earning.menuItemId).toBeNull();
      expect(earning.itemName).toBe("Women's Haircut");
    });
  });
});
