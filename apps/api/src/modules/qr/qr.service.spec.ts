import { QrService } from './qr.service';
import { assertTableQrToken } from 'src/lib/tables';

type Row = Record<string, any>;

/** Stable table QR URLs with an explicit rotate (BE-TBL-05, Q57). */
const setup = (tables: Row[]) => {
  const db = { tables: tables.map((t) => ({ ...t })), audit: [] as Row[] };
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const prisma: any = {
    restaurant: {
      findUnique: jest.fn(async () => ({ slug: 'cafe-one' })),
    },
    table: {
      findFirst: jest.fn(async ({ where }: any) => {
        const row = db.tables.find((t) => matches(t, where));
        return row ? { ...row } : null;
      }),
      findMany: jest.fn(async ({ where }: any) =>
        db.tables.filter((t) => matches(t, where)).map((t) => ({ ...t })),
      ),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = db.tables.filter((t) => matches(t, where));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => db.audit.push(data)),
    },
  };
  const events = { emit: jest.fn() };
  const service = new QrService(prisma, events as any);
  return { service, db, prisma, events };
};

const table = (overrides: Row = {}): Row => ({
  id: 't-1',
  restaurantId: 'r-1',
  tableNumber: 'T1',
  status: 'available',
  qrToken: null,
  qrCode: null,
  ...overrides,
});
const BASE = 'https://app.example.com';

describe('QrService — stable table QR (BE-TBL-05)', () => {
  it('generate creates a tokenised URL once, then returns it unchanged', async () => {
    const { service, db } = setup([table()]);
    const first = await service.generateTableQr('r-1', 't-1', BASE);
    expect(first.created).toBe(true);
    expect(first.url).toMatch(
      /^https:\/\/app\.example\.com\/order\/cafe-one\/T1\?t=[\w-]{22}$/,
    );
    expect(db.tables[0].qrToken).toBe(new URL(first.url).searchParams.get('t'));

    const again = await service.generateTableQr('r-1', 't-1', BASE);
    expect(again).toMatchObject({ url: first.url, created: false });
  });

  it('generate-all twice leaves every URL unchanged', async () => {
    const { service, db } = setup([
      table({ id: 't-1', tableNumber: 'T1' }),
      table({ id: 't-2', tableNumber: 'T2' }),
      // A legacy code (before tokens) is left exactly as printed.
      table({
        id: 't-3',
        tableNumber: 'T3',
        qrCode: { url: `${BASE}/order/cafe-one/T3`, dataUrl: 'data:x' },
      }),
    ]);
    const run1 = await service.generateAllTableQrs('r-1', BASE);
    expect(run1).toEqual({ count: 2, created: 2, total: 3 });
    const urls = db.tables.map((t) => t.qrCode.url);

    const run2 = await service.generateAllTableQrs('r-1', BASE);
    expect(run2).toEqual({ count: 0, created: 0, total: 3 });
    expect(db.tables.map((t) => t.qrCode.url)).toEqual(urls);
    expect(db.tables[2].qrCode.url).toBe(`${BASE}/order/cafe-one/T3`);
  });

  it('rotate issues a new URL, audits it, and the old token stops working', async () => {
    const { service, db, events } = setup([table()]);
    const before = await service.generateTableQr('r-1', 't-1', BASE);
    const oldToken = new URL(before.url).searchParams.get('t');

    const after = await service.rotateTableQr('r-1', 't-1', BASE, 'u-1');
    expect(after.url).not.toBe(before.url);
    expect(db.audit).toEqual([
      expect.objectContaining({
        restaurantId: 'r-1',
        userId: 'u-1',
        action: 'table.qr_rotated',
        resourceId: 't-1',
      }),
    ]);
    expect(events.emit).toHaveBeenCalledWith(
      'table.updated',
      expect.objectContaining({ tableId: 't-1', reason: 'qr' }),
    );

    // The QR order path checks the token against the stored one.
    expect(() => assertTableQrToken(db.tables[0].qrToken, oldToken)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'TABLE_QR_INVALID' }),
      }),
    );
    expect(() =>
      assertTableQrToken(
        db.tables[0].qrToken,
        new URL(after.url).searchParams.get('t'),
      ),
    ).not.toThrow();
  });

  it('rotate on another business’s table is not found', async () => {
    const { service } = setup([table({ restaurantId: 'r-2' })]);
    await expect(
      service.rotateTableQr('r-1', 't-1', BASE, 'u-1'),
    ).rejects.toThrow('Table not found');
  });

  it('rotate loses a concurrent rotate with 409', async () => {
    const { service, prisma } = setup([table()]);
    prisma.table.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.rotateTableQr('r-1', 't-1', BASE, 'u-1'),
    ).rejects.toThrow('changed on another device');
  });

  it('every table write is scoped to the business and to the token read', async () => {
    const { service, prisma } = setup([table()]);
    await service.generateTableQr('r-1', 't-1', BASE);
    expect(prisma.table.updateMany.mock.calls[0][0].where).toEqual({
      id: 't-1',
      restaurantId: 'r-1',
      qrToken: null,
    });
  });
});

describe('assertTableQrToken', () => {
  it('accepts anything for a table without a token (legacy codes)', () => {
    expect(() => assertTableQrToken(null, undefined)).not.toThrow();
  });
  it('refuses a missing token once the table has one', () => {
    expect(() => assertTableQrToken('abc', undefined)).toThrow();
    expect(() => assertTableQrToken('abc', 'abd')).toThrow();
    expect(() => assertTableQrToken('abc', 'abc')).not.toThrow();
  });
});
