// Suppliers (PRD 09 §5.2, BE-21, BE-INV-18): tenant scoping, name
// uniqueness, GSTIN validation, delete vs archive.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { SupplierService, supplierNameKey } from './supplier.service';

function setup(seed: { pos?: number; rules?: number } = {}) {
  const rows: Array<Record<string, any>> = [
    {
      id: 's-1',
      restaurantId: 'r-A',
      name: 'Fresh Farms',
      nameKey: 'fresh farms',
      contactPerson: null,
      phone: null,
      email: null,
      address: null,
      categories: [],
      paymentTerms: null,
      taxId: null,
      notes: null,
      status: 'active',
      createdBy: 'u-1',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
    },
  ];
  const audits: Array<Record<string, any>> = [];
  const own = (w: any) => (r: any) =>
    r.restaurantId === w.restaurantId &&
    (w.id === undefined || r.id === w.id) &&
    (w.status === undefined || r.status === w.status);
  const prisma: any = {
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    ),
    supplier: {
      findFirst: jest.fn(async ({ where }: any) => {
        const r = rows.find(own(where));
        return r ? { ...r, _count: { purchaseOrders: seed.pos ?? 0 } } : null;
      }),
      findMany: jest.fn(async ({ where }: any) => rows.filter(own(where))),
      count: jest.fn(async ({ where }: any) => rows.filter(own(where)).length),
      create: jest.fn(async ({ data }: any) => {
        if (
          rows.some(
            (r) =>
              r.restaurantId === data.restaurantId &&
              r.nameKey === data.nameKey,
          )
        ) {
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        }
        const row = {
          id: `s-${rows.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        rows.push(row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = rows.filter(own(where));
        for (const r of hit) Object.assign(r, data);
        return { count: hit.length };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const i = rows.findIndex(own(where));
        if (i >= 0) rows.splice(i, 1);
        return { count: i >= 0 ? 1 : 0 };
      }),
    },
    purchaseOrder: { count: jest.fn(async () => seed.pos ?? 0) },
    autoReorderRule: { count: jest.fn(async () => seed.rules ?? 0) },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        audits.push(data);
        return data;
      }),
    },
  };
  return {
    service: new SupplierService(prisma),
    prisma,
    rows,
    audits,
  };
}

const actor = { userId: 'u-mgr' };

describe('SupplierService', () => {
  it('normalises the name key: trimmed, spaces collapsed, case-folded', () => {
    expect(supplierNameKey('  Fresh   Farms ')).toBe('fresh farms');
  });

  it('creates with a normalised name and an uppercased-valid GSTIN; audited', async () => {
    const t = setup();
    const s = await t.service.create(
      'r-A',
      { name: '  Dairy   Direct ', taxId: '27AAPFU0939F1ZV' },
      actor,
    );
    expect(s).toMatchObject({
      name: 'Dairy Direct',
      taxId: '27AAPFU0939F1ZV',
      status: 'active',
    });
    expect(t.rows.at(-1)).toMatchObject({
      restaurantId: 'r-A',
      nameKey: 'dairy direct',
    });
    expect(t.audits).toEqual([
      expect.objectContaining({
        restaurantId: 'r-A',
        action: 'CREATE',
        resource: 'supplier',
      }),
    ]);
  });

  it('a duplicate name (case and spacing ignored) is a 409 SUPPLIER_NAME_TAKEN', async () => {
    const t = setup();
    await expect(
      t.service.create('r-A', { name: 'FRESH  farms' }, actor),
    ).rejects.toMatchObject({
      response: { code: 'SUPPLIER_NAME_TAKEN', details: { field: 'name' } },
    });
  });

  it('the same name in another business is fine', async () => {
    const t = setup();
    await expect(
      t.service.create('r-B', { name: 'Fresh Farms' }, actor),
    ).resolves.toMatchObject({ name: 'Fresh Farms' });
  });

  it('an invalid GSTIN is a 400 TAX_REGISTRATION_INVALID; nothing written', async () => {
    const t = setup();
    await expect(
      t.service.create('r-A', { name: 'X', taxId: '27AAPFU0939F1Z' }, actor),
    ).rejects.toMatchObject({
      response: {
        code: 'TAX_REGISTRATION_INVALID',
        details: { field: 'taxId' },
      },
    });
    expect(t.prisma.supplier.create).not.toHaveBeenCalled();
  });

  it('every read is scoped by restaurantId', async () => {
    const t = setup();
    await t.service.list('r-A', { limit: 20, offset: 0 });
    expect(t.prisma.supplier.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'r-A',
    });
    expect(t.prisma.supplier.count.mock.calls[0][0].where).toMatchObject({
      restaurantId: 'r-A',
    });
    await expect(t.service.get('r-B', 's-1')).rejects.toThrow(/not found/i);
  });

  it('archiving audits supplier.archived', async () => {
    const t = setup();
    const s = await t.service.update(
      'r-A',
      's-1',
      { status: 'inactive' },
      actor,
    );
    expect(s.status).toBe('inactive');
    expect(t.audits.at(-1)).toMatchObject({
      action: 'supplier.archived',
      resourceId: 's-1',
    });
    expect(t.prisma.supplier.updateMany.mock.calls[0][0].where).toEqual({
      id: 's-1',
      restaurantId: 'r-A',
    });
  });

  it('another business can’t update it', async () => {
    const t = setup();
    await expect(
      t.service.update('r-B', 's-1', { name: 'Mine now' }, actor),
    ).rejects.toThrow(/not found/i);
    expect(t.rows[0].name).toBe('Fresh Farms');
  });

  it('delete with POs is a 409 SUPPLIER_HAS_PURCHASE_ORDERS (archive instead)', async () => {
    const t = setup({ pos: 3 });
    await expect(t.service.remove('r-A', 's-1', actor)).rejects.toMatchObject({
      response: {
        code: 'SUPPLIER_HAS_PURCHASE_ORDERS',
        details: { purchaseOrders: 3 },
      },
    });
    expect(t.rows).toHaveLength(1);
  });

  it('delete with a reorder rule is refused too', async () => {
    const t = setup({ rules: 1 });
    await expect(t.service.remove('r-A', 's-1', actor)).rejects.toMatchObject({
      response: { code: 'SUPPLIER_HAS_PURCHASE_ORDERS' },
    });
  });

  it('delete without POs removes it and audits', async () => {
    const t = setup();
    await t.service.remove('r-A', 's-1', actor);
    expect(t.rows).toHaveLength(0);
    expect(t.audits.at(-1)).toMatchObject({
      action: 'DELETE',
      resource: 'supplier',
      resourceId: 's-1',
    });
    expect(t.prisma.purchaseOrder.count).toHaveBeenCalledWith({
      where: { restaurantId: 'r-A', supplierId: 's-1' },
    });
  });

  it('assertUsable: an archived supplier is a 400 SUPPLIER_INVALID', async () => {
    const t = setup();
    t.rows[0].status = 'inactive';
    await expect(
      t.service.assertUsable(t.prisma, 'r-A', 's-1'),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
  });

  it('assertUsable: another tenant’s supplier is a 400 SUPPLIER_INVALID', async () => {
    const t = setup();
    await expect(
      t.service.assertUsable(t.prisma, 'r-B', 's-1'),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
    await expect(
      t.service.assertUsable(t.prisma, 'r-A', 's-1'),
    ).resolves.toEqual(expect.objectContaining({ id: 's-1' }));
  });
});
