/* eslint-disable @typescript-eslint/no-unsafe-member-access -- jest mock args are untyped */
import {
  eraseEstimateDetails,
  exportEstimates,
  moveEstimates,
} from './estimate-privacy';

/**
 * RX-70 estimates under erasure, merge and the DSR export. A guest's erase
 * clears the notes and the public link on their estimates; offboarding a
 * business clears walk-in names too; the estimate itself (number, lines,
 * totals, its order) stays. Every write is scoped by business.
 */

const fakeTx = (rows: unknown[] = []) => ({
  estimate: {
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    findMany: jest.fn().mockResolvedValue(rows),
  },
});

const callOf = (tx: ReturnType<typeof fakeTx>) =>
  tx.estimate.updateMany.mock.calls[0][0] as {
    where: unknown;
    data: Record<string, unknown>;
  };

describe('eraseEstimateDetails', () => {
  it('a guest erase: notes and link go, walk-in names stay, by business + customer', async () => {
    const tx = fakeTx();
    await eraseEstimateDetails(tx as never, {
      businessId: 'b',
      customerId: 'c',
    });
    const { where, data } = callOf(tx);
    expect(where).toEqual({ businessId: 'b', customerId: 'c' });
    expect(data).toEqual({
      notes: null,
      shareTokenHash: null,
      shareExpiresAt: null,
    });
  });

  it('offboarding: every estimate of the businesses, walk-in names too', async () => {
    const tx = fakeTx();
    await eraseEstimateDetails(tx as never, {
      businessId: { in: ['b1', 'b2'] },
    });
    const { where, data } = callOf(tx);
    expect(where).toEqual({ businessId: { in: ['b1', 'b2'] } });
    expect(data).toEqual({
      notes: null,
      shareTokenHash: null,
      shareExpiresAt: null,
      walkInName: null,
    });
  });

  it('never touches number, lines, pricing or totals', async () => {
    const tx = fakeTx();
    await eraseEstimateDetails(tx as never, { businessId: { in: ['b'] } });
    const keys = Object.keys(callOf(tx).data);
    for (const k of [
      'number',
      'lines',
      'pricing',
      'total',
      'convertedOrderId',
    ]) {
      expect(keys).not.toContain(k);
    }
  });
});

describe('moveEstimates', () => {
  it('a merge moves the duplicate estimates, within the business', async () => {
    const tx = fakeTx();
    await moveEstimates(tx as never, 'b', { from: 'dup', to: 'keep' });
    expect(callOf(tx)).toEqual({
      where: { businessId: 'b', customerId: 'dup' },
      data: { customerId: 'keep' },
    });
  });
});

describe('exportEstimates', () => {
  it('the customer estimates of this business, line names and amounts only', async () => {
    const tx = fakeTx([
      {
        number: 'EST2627/000001',
        status: 'sent',
        issuedOn: new Date('2026-11-01T00:00:00Z'),
        validUntil: new Date('2026-11-16T00:00:00Z'),
        currency: 'INR',
        total: '1180',
        notes: 'Deliver Monday',
        pricing: {
          lines: [
            { name: 'Kettle', quantity: 1, amount: '1000.00', taxRate: 18 },
          ],
        },
        convertedOrderId: null,
        createdAt: new Date('2026-11-01T05:00:00Z'),
      },
    ]);
    const out = await exportEstimates(tx as never, 'b', 'c');
    expect(tx.estimate.findMany.mock.calls[0][0].where).toEqual({
      businessId: 'b',
      customerId: 'c',
    });
    expect(out.estimates[0]).toEqual({
      number: 'EST2627/000001',
      status: 'sent',
      issuedOn: '2026-11-01',
      validUntil: '2026-11-16',
      currency: 'INR',
      total: '1180.00',
      notes: 'Deliver Monday',
      lines: [{ name: 'Kettle', quantity: 1, amount: '1000.00' }],
      orderId: null,
      createdAt: new Date('2026-11-01T05:00:00Z'),
    });
  });
});
