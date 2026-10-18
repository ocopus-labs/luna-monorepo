import { QrService } from './qr.service';
import { assertTableQrToken } from 'src/lib/tables';

type Row = Record<string, any>;

/**
 * Stable table QR codes with an explicit rotate (BE-TBL-05, Q57), printed as
 * the table's permanent short link (PR D1).
 */
const setup = (tables: Row[], restaurants: Row[] = []) => {
  const db = { tables: tables.map((t) => ({ ...t })), audit: [] as Row[] };
  const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => row[k] === v);
  const business = (id: string) =>
    restaurants.find((r) => r.id === id) ?? {
      id,
      slug: 'cafe-one',
      status: 'active',
    };
  const prisma: any = {
    restaurant: {
      findUnique: jest.fn(async () => ({ slug: 'cafe-one' })),
    },
    table: {
      findFirst: jest.fn(async ({ where }: any) => {
        const row = db.tables.find((t) => matches(t, where));
        return row ? { ...row } : null;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const row = db.tables.find((t) => matches(t, where));
        if (!row) return null;
        const r = business(row.restaurantId);
        return { ...row, restaurant: { slug: r.slug, status: r.status } };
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
  shortCode: 'K7Q2M9XD',
  ...overrides,
});
const APP = 'https://app.example.com';
const GUEST = 'https://luna.menu';

const env = {
  FRONTEND_URL: process.env.FRONTEND_URL,
  GUEST_ORIGIN: process.env.GUEST_ORIGIN,
};
beforeEach(() => {
  process.env.FRONTEND_URL = APP;
  delete process.env.GUEST_ORIGIN;
});
afterAll(() => {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('QrService: stable table QR (BE-TBL-05) with short links (PR D1)', () => {
  it('generate creates a token once and prints the short link; again returns it unchanged', async () => {
    const { service, db } = setup([table()]);
    const first = await service.generateTableQr('r-1', 't-1');
    expect(first.created).toBe(true);
    expect(first.url).toBe(`${APP}/t/K7Q2M9XD`);
    expect(first.dataUrl).toMatch(/^data:image\/png;base64,/);
    const token = db.tables[0].qrToken;
    expect(token).toMatch(/^[\w-]{22}$/);
    expect(db.tables[0].qrCode.url).toBe(first.url);

    const again = await service.generateTableQr('r-1', 't-1');
    expect(again).toMatchObject({ url: first.url, created: false });
    expect(db.tables[0].qrToken).toBe(token);
  });

  it('prints on GUEST_ORIGIN when it is set', async () => {
    process.env.GUEST_ORIGIN = `${GUEST}/`;
    const { service } = setup([table()]);
    const qr = await service.generateTableQr('r-1', 't-1');
    expect(qr.url).toBe(`${GUEST}/t/K7Q2M9XD`);
  });

  it('a code generated before short links keeps its token and now shows the short link', async () => {
    const { service, db, prisma } = setup([
      table({
        qrToken: 'tok-old-22-chars-xxxxxx',
        qrCode: {
          url: `${APP}/order/cafe-one/T1?t=tok-old-22-chars-xxxxxx`,
          dataUrl: 'data:old',
          generatedAt: '2026-10-01T00:00:00.000Z',
        },
      }),
    ]);
    const qr = await service.generateTableQr('r-1', 't-1');
    expect(qr).toMatchObject({ url: `${APP}/t/K7Q2M9XD`, created: false });
    expect(qr.dataUrl).not.toBe('data:old');
    expect(prisma.table.updateMany).not.toHaveBeenCalled();
    expect(db.tables[0].qrToken).toBe('tok-old-22-chars-xxxxxx');

    const stored = await service.getTableQr('r-1', 't-1');
    expect(stored.qrCode).toMatchObject({
      url: `${APP}/t/K7Q2M9XD`,
      generatedAt: '2026-10-01T00:00:00.000Z',
    });
  });

  it('getTableQr is null for a table without a code', async () => {
    const { service } = setup([table()]);
    await expect(service.getTableQr('r-1', 't-1')).resolves.toEqual({
      qrCode: null,
    });
  });

  it('generate-all twice creates only the missing codes', async () => {
    const { service, db } = setup([
      table({ id: 't-1', tableNumber: 'T1', shortCode: 'AAAAAAA1' }),
      table({ id: 't-2', tableNumber: 'T2', shortCode: 'AAAAAAA2' }),
      // A legacy code (before tokens) is left exactly as stored.
      table({
        id: 't-3',
        tableNumber: 'T3',
        shortCode: 'AAAAAAA3',
        qrCode: { url: `${APP}/order/cafe-one/T3`, dataUrl: 'data:x' },
      }),
    ]);
    const run1 = await service.generateAllTableQrs('r-1');
    expect(run1).toEqual({ count: 2, created: 2, total: 3 });
    const tokens = db.tables.map((t) => t.qrToken);

    const run2 = await service.generateAllTableQrs('r-1');
    expect(run2).toEqual({ count: 0, created: 0, total: 3 });
    expect(db.tables.map((t) => t.qrToken)).toEqual(tokens);
    expect(db.tables[2].qrCode.url).toBe(`${APP}/order/cafe-one/T3`);
    expect(db.tables[2].qrToken).toBeNull();
  });

  it('rotate issues a new token, keeps the short code, audits, and the old token stops working', async () => {
    const { service, db, events } = setup([table()]);
    const before = await service.generateTableQr('r-1', 't-1');
    const oldToken = db.tables[0].qrToken;

    const after = await service.rotateTableQr('r-1', 't-1', 'u-1');
    expect(after.url).toBe(before.url);
    expect(db.tables[0].shortCode).toBe('K7Q2M9XD');
    expect(db.tables[0].qrToken).not.toBe(oldToken);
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
    // The printed short link now resolves to the new token.
    const target = await service.resolveShortCode('K7Q2M9XD');
    expect(target?.token).toBe(db.tables[0].qrToken);
    expect(() =>
      assertTableQrToken(db.tables[0].qrToken, target?.token),
    ).not.toThrow();
  });

  it('rotate on another business table is not found', async () => {
    const { service } = setup([table({ restaurantId: 'r-2' })]);
    await expect(service.rotateTableQr('r-1', 't-1', 'u-1')).rejects.toThrow(
      'Table not found',
    );
  });

  it('rotate loses a concurrent rotate with 409', async () => {
    const { service, prisma } = setup([table()]);
    prisma.table.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.rotateTableQr('r-1', 't-1', 'u-1')).rejects.toThrow(
      'changed on another device',
    );
  });

  it('every table write is scoped to the business and to the token read, and never writes the short code', async () => {
    const { service, prisma } = setup([table()]);
    await service.generateTableQr('r-1', 't-1');
    const call = prisma.table.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({
      id: 't-1',
      restaurantId: 'r-1',
      qrToken: null,
    });
    expect(call.data).not.toHaveProperty('shortCode');
  });
});

describe('QrService.reissueTableQr (replace the printed code)', () => {
  it('issues a new short code and a new token; the old code no longer resolves', async () => {
    const { service, db } = setup([table()]);
    await service.generateTableQr('r-1', 't-1');
    const oldToken = db.tables[0].qrToken;

    const next = await service.reissueTableQr('r-1', 't-1', 'u-1');
    expect(db.tables[0].shortCode).not.toBe('K7Q2M9XD');
    expect(next.url).toBe(`${APP}/t/${db.tables[0].shortCode}`);
    expect(db.tables[0].qrToken).not.toBe(oldToken);
    expect(db.tables[0].qrCode.url).toBe(next.url);
    await expect(service.resolveShortCode('K7Q2M9XD')).resolves.toBeNull();
    await expect(
      service.resolveShortCode(db.tables[0].shortCode),
    ).resolves.toMatchObject({ token: db.tables[0].qrToken });
    expect(db.audit).toEqual([
      expect.objectContaining({
        action: 'table.qr_reissued',
        resourceId: 't-1',
        restaurantId: 'r-1',
        userId: 'u-1',
      }),
    ]);
  });

  it('rolls again when a new code is already taken', async () => {
    const { service, prisma, db } = setup([table()]);
    prisma.table.updateMany.mockRejectedValueOnce({ code: 'P2002' });
    await service.reissueTableQr('r-1', 't-1', 'u-1');
    expect(prisma.table.updateMany).toHaveBeenCalledTimes(2);
    expect(db.tables[0].shortCode).not.toBe('K7Q2M9XD');
  });

  it('is scoped to the business and loses a concurrent change with 409', async () => {
    const { service, prisma } = setup([table({ restaurantId: 'r-2' })]);
    await expect(service.reissueTableQr('r-1', 't-1', 'u-1')).rejects.toThrow(
      'Table not found',
    );
    const other = setup([table()]);
    other.prisma.table.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      other.service.reissueTableQr('r-1', 't-1', 'u-1'),
    ).rejects.toThrow('changed on another device');
    expect(prisma.table.updateMany).not.toHaveBeenCalled();
    expect(other.prisma.table.updateMany.mock.calls[0][0].where).toEqual({
      id: 't-1',
      restaurantId: 'r-1',
      qrToken: null,
    });
  });
});

describe('QrService.resolveShortCode (GET /public/qr/:code)', () => {
  const issued = (overrides: Row = {}) =>
    table({
      qrToken: 'tok-22-characters-xxxxx',
      qrCode: { url: 'x', dataUrl: 'y' },
      ...overrides,
    });

  it('resolves a code to the business slug, table number and current token', async () => {
    const { service } = setup([issued()]);
    await expect(service.resolveShortCode('K7Q2M9XD')).resolves.toEqual({
      slug: 'cafe-one',
      tableNumber: 'T1',
      token: 'tok-22-characters-xxxxx',
    });
  });

  it('reads lower case, dashes and the confusable letters (O as 0, I and L as 1)', async () => {
    const { service } = setup([issued({ shortCode: 'K7Q2M90D' })]);
    for (const typed of ['k7q2m90d', 'K7Q2-M90D', 'k7q2m9od', ' K7Q2 M9OD ']) {
      await expect(service.resolveShortCode(typed)).resolves.toMatchObject({
        tableNumber: 'T1',
      });
    }
    const { service: s2 } = setup([issued({ shortCode: 'K7Q2M91D' })]);
    await expect(s2.resolveShortCode('k7q2m9ld')).resolves.not.toBeNull();
    await expect(s2.resolveShortCode('k7q2m9Id')).resolves.not.toBeNull();
  });

  it('a legacy table without a token resolves with token null', async () => {
    const { service } = setup([issued({ qrToken: null })]);
    await expect(service.resolveShortCode('K7Q2M9XD')).resolves.toMatchObject({
      token: null,
    });
  });

  it('is null (one uniform 404) for malformed, unknown, never-issued and deleted-business codes', async () => {
    const { service, prisma } = setup(
      [
        issued(),
        table({ id: 't-2', shortCode: 'NEVER000' }),
        issued({ id: 't-3', restaurantId: 'r-gone', shortCode: 'G0NE0000' }),
      ],
      [{ id: 'r-gone', slug: 'gone', status: 'deleted' }],
    );
    for (const code of ['', 'short', 'K7Q2M9XDX', 'K7Q2M9XU', 'K7Q2M9X!']) {
      await expect(service.resolveShortCode(code)).resolves.toBeNull();
    }
    // Malformed codes never reach the database.
    expect(prisma.table.findUnique).not.toHaveBeenCalled();
    await expect(service.resolveShortCode('ZZZZZZZZ')).resolves.toBeNull();
    await expect(service.resolveShortCode('NEVER000')).resolves.toBeNull();
    await expect(service.resolveShortCode('G0NE0000')).resolves.toBeNull();
  });

  it('looks the code up by the unique short code only', async () => {
    const { service, prisma } = setup([issued()]);
    await service.resolveShortCode('k7q2-m9xd');
    expect(prisma.table.findUnique.mock.calls[0][0].where).toEqual({
      shortCode: 'K7Q2M9XD',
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
