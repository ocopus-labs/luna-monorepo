import { Prisma } from '@prisma/client';
import {
  aggregateHqCentralPos,
  type HqCentralPoAllocRow,
  type HqCentralPoHeadRow,
  type HqCentralPoMoveRow,
} from './hq-central-pos';

/**
 * RX-51 HQ › Purchasing central PO list, the pure aggregation. Quantities
 * arrive from raw SQL as Decimal / string / null and must come out as exact
 * 3-dp strings; per-branch rows are summed into the order totals without
 * float drift; the state follows the allocation vs what is on transfers;
 * names and the outlet link come from the maps (never from the SQL rows).
 */

const D = (v: string) => new Prisma.Decimal(v);

const head = (over: Partial<HqCentralPoHeadRow> = {}): HqCentralPoHeadRow => ({
  business_id: 'wh1',
  id: 'po-1',
  order_number: 'PO-0001',
  status: 'partially_received',
  // `@db.Date` columns come back as midnight UTC.
  order_date: new Date('2026-10-20T00:00:00Z'),
  expected_date: new Date('2026-10-25T00:00:00Z'),
  supplier_name: 'Dairy Direct',
  ordered: D('100.000'),
  received: D('60.000'),
  ...over,
});

const alloc = (
  to: string,
  allocated: string | null,
  sort: number,
  over: Partial<HqCentralPoAllocRow> = {},
): HqCentralPoAllocRow => ({
  business_id: 'wh1',
  purchase_order_id: 'po-1',
  to_business_id: to,
  allocated: allocated == null ? null : D(allocated),
  short: D('0'),
  sort_order: sort,
  ...over,
});

/** A branch's transfer figures on a PO: [on transfer, dispatched, received]. */
const move = (
  to: string,
  [onTransfer, dispatched, received]: [string, string, string],
  po = 'po-1',
): HqCentralPoMoveRow => ({
  business_id: 'wh1',
  purchase_order_id: po,
  to_business_id: to,
  on_transfer: onTransfer,
  dispatched,
  received,
});

const maps = () => ({
  warehouseNames: new Map([['wh1', 'Central Warehouse']]),
  branchNames: new Map([
    ['A', 'Andheri'],
    ['B', 'Bandra'],
    ['C', 'Colaba'],
  ]),
  links: new Map([['wh1', { type: 'retail', slug: 'central-wh' }]]),
});

describe('aggregateHqCentralPos (RX-51)', () => {
  it('sums every branch into the order totals, exactly, as 3-dp strings', () => {
    const [po] = aggregateHqCentralPos({
      heads: [head()],
      allocs: [
        alloc('A', '30.100', 0),
        alloc('B', '20.200', 1, { short: D('1.500') }),
        alloc('C', '49.700', 2),
      ],
      moves: [
        move('A', ['30.100', '30.100', '12.000']),
        move('B', ['0.200', '0', '0']),
      ],
      ...maps(),
    });
    expect(po).toMatchObject({
      businessId: 'wh1',
      warehouseName: 'Central Warehouse',
      purchaseOrderId: 'po-1',
      orderNumber: 'PO-0001',
      status: 'partially_received',
      orderDate: '2026-10-20',
      expectedDate: '2026-10-25',
      supplierName: 'Dairy Direct',
      ordered: '100.000',
      received: '60.000',
      // 30.1 + 20.2 + 49.7 is 100.00000000000001 in floats.
      allocated: '100.000',
      onTransfer: '30.300',
      dispatched: '30.100',
      short: '1.500',
      state: 'partly_sent',
      link: { type: 'retail', slug: 'central-wh' },
    });
  });

  it('per-branch figures and names, in allocation order', () => {
    const [po] = aggregateHqCentralPos({
      heads: [head()],
      allocs: [alloc('C', '10', 1), alloc('A', '5', 0), alloc('B', '5', 1)],
      moves: [move('A', ['5', '5', '4'])],
      ...maps(),
    });
    expect(po.branches).toEqual([
      {
        businessId: 'A',
        name: 'Andheri',
        allocated: '5.000',
        onTransfer: '5.000',
        dispatched: '5.000',
        received: '4.000',
        short: '0.000',
      },
      // Same sort order: by branch id.
      expect.objectContaining({
        businessId: 'B',
        name: 'Bandra',
        onTransfer: '0.000',
      }),
      expect.objectContaining({
        businessId: 'C',
        name: 'Colaba',
        allocated: '10.000',
      }),
    ]);
  });

  it('a branch with transfers but no allocation (removed later) is still listed, last', () => {
    const [po] = aggregateHqCentralPos({
      heads: [head()],
      allocs: [alloc('A', '10', 0)],
      moves: [move('Z', ['3', '3', '0'])],
      ...maps(),
    });
    expect(
      po.branches.map((b) => [b.businessId, b.name, b.allocated, b.onTransfer]),
    ).toEqual([
      ['A', 'Andheri', '10.000', '0.000'],
      ['Z', '', '0.000', '3.000'],
    ]);
    expect(po.onTransfer).toBe('3.000');
  });

  it('state: none / allocated / partly_sent / sent', () => {
    const run = (allocs: HqCentralPoAllocRow[], moves: HqCentralPoMoveRow[]) =>
      aggregateHqCentralPos({ heads: [head()], allocs, moves, ...maps() })[0]
        .state;
    expect(run([], [])).toBe('none');
    expect(run([alloc('A', '10', 0)], [])).toBe('allocated');
    expect(
      run(
        [alloc('A', '10', 0), alloc('B', '10', 1)],
        [move('A', ['10', '0', '0'])],
      ),
    ).toBe('partly_sent');
    expect(
      run(
        [alloc('A', '10', 0), alloc('B', '10', 1)],
        [move('A', ['10', '10', '10']), move('B', ['10', '0', '0'])],
      ),
    ).toBe('sent');
    // More on transfer for one branch can't make up another branch's shortfall.
    expect(
      run(
        [alloc('A', '10', 0), alloc('B', '10', 1)],
        [move('A', ['20', '20', '0'])],
      ),
    ).toBe('partly_sent');
  });

  it('keeps each order’s rows to itself; null quantities read as zero', () => {
    const out = aggregateHqCentralPos({
      heads: [
        head(),
        head({
          id: 'po-2',
          order_number: 'PO-0002',
          business_id: 'wh2',
          expected_date: null,
          supplier_name: null,
          ordered: null,
          received: '0',
        }),
      ],
      allocs: [
        alloc('A', '10', 0),
        alloc('A', null, 0, {
          purchase_order_id: 'po-2',
          business_id: 'wh2',
          short: null,
        }),
      ],
      moves: [move('A', ['4', '0', '0']), move('A', ['9', '9', '0'], 'po-2')],
      ...maps(),
    });
    expect(
      out.map((p) => [p.purchaseOrderId, p.allocated, p.onTransfer]),
    ).toEqual([
      ['po-1', '10.000', '4.000'],
      ['po-2', '0.000', '9.000'],
    ]);
    expect(out[1]).toMatchObject({
      warehouseName: '',
      expectedDate: null,
      supplierName: null,
      ordered: '0.000',
      short: '0.000',
      link: null,
    });
  });
});
