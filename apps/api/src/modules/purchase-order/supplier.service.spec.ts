// Suppliers (PRD 09 §5.2, BE-21, BE-INV-18): tenant scoping, name
// uniqueness, GSTIN validation, delete vs archive.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { isCiphertextEnvelope } from 'src/lib/crypto';
import { CreateSupplierDto } from './dto/supplier.dto';
import {
  openSupplierBank,
  sealSupplierBank,
  SupplierService,
  supplierNameKey,
} from './supplier.service';

function setup(
  seed: {
    pos?: number;
    rules?: number;
    receipts?: number;
    /** RX-07: documents that lock the opening payable. */
    bills?: number;
    returns?: number;
    payments?: number;
  } = {},
) {
  const rows: Array<Record<string, any>> = [
    {
      id: 's-1',
      businessId: 'r-A',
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
    r.businessId === w.businessId &&
    (w.id === undefined ||
      (typeof w.id === 'object' ? r.id !== w.id.not : r.id === w.id)) &&
    (w.code === undefined || r.code === w.code) &&
    (w.status === undefined || r.status === w.status);
  const doc = (n: number | undefined) =>
    jest.fn(async ({ where }: any) =>
      (n ?? 0) > 0 && where.businessId === 'r-A' ? { id: 'doc-1' } : null,
    );
  const prisma: any = {
    $transaction: jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    ),
    // RX-07: the supplier row lock taken at the start of an update.
    $queryRaw: jest.fn(async () => []),
    purchaseBill: { findFirst: doc(seed.bills) },
    purchaseReturn: { findFirst: doc(seed.returns) },
    vendorPayment: {
      findFirst: doc(seed.payments),
      count: jest.fn(async () => seed.payments ?? 0),
    },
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
              r.businessId === data.businessId &&
              (r.nameKey === data.nameKey ||
                (data.code && r.code === data.code)),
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
    business: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === 'r-A' ? { currency: 'INR' } : null,
      ),
    },
    purchaseOrder: { count: jest.fn(async () => seed.pos ?? 0) },
    autoReorderRule: { count: jest.fn(async () => seed.rules ?? 0) },
    purchaseReceipt: { count: jest.fn(async () => seed.receipts ?? 0) },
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
      businessId: 'r-A',
      nameKey: 'dairy direct',
    });
    expect(t.audits).toEqual([
      expect.objectContaining({
        businessId: 'r-A',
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
      businessId: 'r-A',
    });
    expect(t.prisma.supplier.count.mock.calls[0][0].where).toMatchObject({
      businessId: 'r-A',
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
      businessId: 'r-A',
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

  it('RX-07: delete with only a payment on record is refused (archive instead)', async () => {
    const t = setup({ payments: 2 });
    await expect(t.service.remove('r-A', 's-1', actor)).rejects.toMatchObject({
      response: {
        code: 'SUPPLIER_HAS_PURCHASE_ORDERS',
        message: 'Fresh Farms has 2 payments on record. Archive it instead.',
        details: { vendorPayments: 2 },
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

  it('RX-04: delete with a direct goods receipt is refused too', async () => {
    const t = setup({ receipts: 1 });
    await expect(t.service.remove('r-A', 's-1', actor)).rejects.toMatchObject({
      response: {
        code: 'SUPPLIER_HAS_PURCHASE_ORDERS',
        details: { goodsReceipts: 1 },
      },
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
      where: { businessId: 'r-A', supplierId: 's-1' },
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

// ── RX-02 supplier v2 ────────────────────────────────────────────────────

const ENC_KEY = '0123456789abcdef'.repeat(4);
const mgr = { userId: 'u-mgr', role: 'manager' };
const staff = { userId: 'u-staff', role: 'staff' };
const BANK = {
  holder: 'Dairy Direct LLP',
  accountNumber: '001234567890',
  ifsc: 'HDFC0001234',
};

describe('SupplierService v2 (RX-02)', () => {
  const savedKey = process.env.FIELD_ENCRYPTION_KEY;
  const savedKeys = process.env.FIELD_ENCRYPTION_KEYS;
  beforeEach(() => {
    process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
    delete process.env.FIELD_ENCRYPTION_KEYS;
  });
  afterAll(() => {
    if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = savedKey;
    if (savedKeys !== undefined) process.env.FIELD_ENCRYPTION_KEYS = savedKeys;
  });

  describe('GSTIN → state code and PAN', () => {
    it('takes the state code and PAN from the GSTIN on create', async () => {
      const t = setup();
      const s = await t.service.create(
        'r-A',
        { name: 'Dairy Direct', taxId: '27AAPFU0939F1ZV' },
        mgr,
      );
      expect(s).toMatchObject({ stateCode: '27', pan: 'AAPFU0939F' });
    });

    it('accepts the same state and PAN typed alongside the GSTIN', async () => {
      const t = setup();
      const s = await t.service.create(
        'r-A',
        {
          name: 'Dairy Direct',
          taxId: '27AAPFU0939F1ZV',
          stateCode: '27',
          pan: 'AAPFU0939F',
        },
        mgr,
      );
      expect(s).toMatchObject({ stateCode: '27', pan: 'AAPFU0939F' });
    });

    it('refuses a state or PAN that contradicts the GSTIN (400)', async () => {
      const t = setup();
      await expect(
        t.service.create(
          'r-A',
          { name: 'X', taxId: '27AAPFU0939F1ZV', stateCode: '29' },
          mgr,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'SUPPLIER_STATE_MISMATCH',
          details: { expected: '27' },
        },
      });
      await expect(
        t.service.create(
          'r-A',
          { name: 'X', taxId: '27AAPFU0939F1ZV', pan: 'ABCDE1234F' },
          mgr,
        ),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_PAN_MISMATCH' } });
      expect(t.rows).toHaveLength(1);
    });

    it('an unregistered supplier keeps a typed GST state; an unknown code is a 400', async () => {
      const t = setup();
      const s = await t.service.create(
        'r-A',
        { name: 'Local Mill', stateCode: '27', pan: 'ABCDE1234F' },
        mgr,
      );
      expect(s).toMatchObject({
        stateCode: '27',
        pan: 'ABCDE1234F',
        taxId: null,
      });
      await expect(
        t.service.create('r-A', { name: 'Y', stateCode: '99' }, mgr),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_STATE_INVALID' } });
    });

    it('adding a GSTIN on edit re-derives state and PAN; other edits leave them', async () => {
      const t = setup();
      await t.service.update('r-A', 's-1', { taxId: '29AAGCB7383J1Z4' }, mgr);
      expect(t.rows[0]).toMatchObject({ stateCode: '29', pan: 'AAGCB7383J' });
      await t.service.update('r-A', 's-1', { notes: 'Calls on Monday' }, mgr);
      expect(t.rows[0]).toMatchObject({ stateCode: '29', pan: 'AAGCB7383J' });
      // A state that contradicts the stored GSTIN is refused on its own too.
      await expect(
        t.service.update('r-A', 's-1', { stateCode: '27' }, mgr),
      ).rejects.toMatchObject({
        response: { code: 'SUPPLIER_STATE_MISMATCH' },
      });
    });
  });

  describe('supplier code', () => {
    it('stores the code uppercased and refuses a duplicate in the same business (409)', async () => {
      const t = setup();
      const a = await t.service.create(
        'r-A',
        { name: 'Alpha', code: ' sup-001 ' },
        mgr,
      );
      expect(a.code).toBe('SUP-001');
      await expect(
        t.service.create('r-A', { name: 'Beta', code: 'SUP-001' }, mgr),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'SUPPLIER_CODE_TAKEN', details: { field: 'code' } },
      });
    });

    it('the same code is free in another business (uniqueness is per business)', async () => {
      const t = setup();
      t.rows[0].code = 'SUP-001';
      const b = await t.service.create(
        'r-B',
        { name: 'Other Biz Supplier', code: 'sup-001' },
        mgr,
      );
      expect(b.code).toBe('SUP-001');
      expect(t.prisma.supplier.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            businessId: 'r-B',
            code: 'SUP-001',
          }),
        }),
      );
    });

    it('editing a supplier to its own code is fine; to another one’s is a 409', async () => {
      const t = setup();
      t.rows[0].code = 'SUP-001';
      await t.service.create('r-A', { name: 'Beta', code: 'SUP-002' }, mgr);
      await expect(
        t.service.update('r-A', 's-1', { code: 'sup-001' }, mgr),
      ).resolves.toMatchObject({ code: 'SUP-001' });
      await expect(
        t.service.update('r-A', 's-1', { code: 'SUP-002' }, mgr),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_CODE_TAKEN' } });
    });

    it('a racing duplicate (P2002 on the code key) is still SUPPLIER_CODE_TAKEN', async () => {
      const t = setup();
      t.prisma.supplier.create.mockRejectedValueOnce(
        Object.assign(new Error('unique'), {
          code: 'P2002',
          meta: { target: ['business_id', 'code'] },
        }),
      );
      await expect(
        t.service.create('r-A', { name: 'Gamma', code: 'SUP-009' }, mgr),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_CODE_TAKEN' } });
    });
  });

  describe('unique violation without meta (driver adapter)', () => {
    it('looks the code clash up in this business and answers SUPPLIER_CODE_TAKEN', async () => {
      const t = setup();
      t.rows[0].code = 'SUP-007';
      // The pre-check misses (a racing writer), the insert hits the index.
      t.prisma.supplier.findFirst.mockResolvedValueOnce(null);
      t.prisma.supplier.create.mockRejectedValueOnce(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      await expect(
        t.service.create('r-A', { name: 'Racer', code: 'SUP-007' }, mgr),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_CODE_TAKEN' } });
    });

    it('with no code clash it is the name', async () => {
      const t = setup();
      t.prisma.supplier.create.mockRejectedValueOnce(
        Object.assign(new Error('unique'), { code: 'P2002' }),
      );
      await expect(
        t.service.create('r-A', { name: 'Racer', code: 'SUP-008' }, mgr),
      ).rejects.toMatchObject({ response: { code: 'SUPPLIER_NAME_TAKEN' } });
    });
  });

  describe('bank details', () => {
    it('round-trips through the seal: ciphertext at rest, last 4 shown', () => {
      const sealed = sealSupplierBank(BANK);
      expect(isCiphertextEnvelope(sealed.bankDetails!)).toBe(true);
      expect(sealed.bankDetails).not.toContain('001234567890');
      expect(sealed.bankDetails).not.toContain('HDFC0001234');
      expect(sealed.bankAccountLast4).toBe('7890');
      expect(openSupplierBank(sealed.bankDetails)).toEqual(BANK);
      expect(sealSupplierBank(null)).toEqual({
        bankDetails: null,
        bankAccountLast4: null,
      });
      expect(openSupplierBank(null)).toBeNull();
    });

    it('create stores only the envelope; the view never carries the number', async () => {
      const t = setup();
      const s = await t.service.create(
        'r-A',
        { name: 'Dairy Direct', bank: BANK },
        mgr,
      );
      const row = t.rows.at(-1)!;
      expect(isCiphertextEnvelope(row.bankDetails)).toBe(true);
      expect(s.bankAccountLast4).toBe('7890');
      expect(JSON.stringify(s)).not.toContain('001234567890');
      expect(JSON.stringify(s)).not.toContain('HDFC0001234');
    });

    it('bankDetails opens them for the payer and audits the read without values', async () => {
      const t = setup();
      Object.assign(t.rows[0], sealSupplierBank(BANK));
      await expect(t.service.bankDetails('r-A', 's-1', mgr)).resolves.toEqual(
        BANK,
      );
      const audit = t.audits.at(-1)!;
      expect(audit).toMatchObject({
        businessId: 'r-A',
        action: 'supplier.bank_viewed',
        resourceId: 's-1',
      });
      expect(JSON.stringify(audit)).not.toMatch(
        /001234567890|HDFC0001234|7890/,
      );
    });

    it('bankDetails is scoped to the business: another tenant gets a 404', async () => {
      const t = setup();
      Object.assign(t.rows[0], sealSupplierBank(BANK));
      await expect(
        t.service.bankDetails('r-B', 's-1', mgr),
      ).rejects.toMatchObject({ status: 404 });
      expect(t.audits).toHaveLength(0);
    });

    it('bank: null removes them; leaving bank out keeps them', async () => {
      const t = setup();
      Object.assign(t.rows[0], sealSupplierBank(BANK));
      await t.service.update('r-A', 's-1', { notes: 'x' }, mgr);
      expect(t.rows[0].bankAccountLast4).toBe('7890');
      await t.service.update('r-A', 's-1', { bank: null }, mgr);
      expect(t.rows[0]).toMatchObject({
        bankDetails: null,
        bankAccountLast4: null,
      });
    });

    it('audit rows carry field names, never bank values, phone or email', async () => {
      const t = setup();
      await t.service.create(
        'r-A',
        {
          name: 'Dairy Direct',
          phone: '+919876543210',
          email: 'orders@dairy.example',
          bank: BANK,
        },
        mgr,
      );
      await t.service.update(
        'r-A',
        's-1',
        { bank: BANK, phone: '+919800000000', email: 'a@b.example' },
        mgr,
      );
      const text = JSON.stringify(t.audits);
      expect(text).not.toMatch(
        /001234567890|HDFC0001234|9876543210|9800000000|orders@dairy|a@b\.example/,
      );
      const fields = t.audits.at(-1)!.details.fields as string[];
      expect(fields).toEqual(
        expect.arrayContaining(['bank', 'phone', 'email']),
      );
      expect(fields).not.toContain('bankDetails');
    });
  });

  describe('opening balance and money visibility', () => {
    it('stores the opening payable to the paisa with the business currency', async () => {
      const t = setup();
      const s = await t.service.create(
        'r-A',
        {
          name: 'Dairy Direct',
          creditDays: 30,
          openingBalance: 12500.5,
          openingBalanceOn: '2026-04-01',
        },
        mgr,
      );
      expect(s).toMatchObject({
        creditDays: 30,
        openingBalance: '12500.50',
        openingBalanceOn: '2026-04-01',
        openingBalanceCurrency: 'INR',
      });
      expect(t.audits.at(-1)!.details).toMatchObject({
        openingBalance: '12500.50',
      });
    });

    it('a negative opening balance is an advance paid', async () => {
      const t = setup();
      const s = await t.service.create(
        'r-A',
        { name: 'Advance Co', openingBalance: -2000 },
        mgr,
      );
      expect(s.openingBalance).toBe('-2000.00');
    });

    it('an impossible calendar date is a 400', async () => {
      const t = setup();
      await expect(
        t.service.create(
          'r-A',
          { name: 'Bad Date', openingBalanceOn: '2026-13-45' },
          mgr,
        ),
      ).rejects.toMatchObject({ response: { code: 'INVALID_DATE' } });
    });

    it('changing it audits from → to', async () => {
      const t = setup();
      await t.service.update('r-A', 's-1', { openingBalance: 999.99 }, mgr);
      expect(t.audits.at(-1)!.details.openingBalance).toEqual({
        from: '0.00',
        to: '999.99',
      });
    });

    it.each([
      ['a bill', { bills: 1 }],
      ['a debit note', { returns: 1 }],
      ['a payment', { payments: 1 }],
    ])(
      'RX-07: once %s exists the opening balance and its date lock (409), other edits pass',
      async (_label, seed) => {
        const t = setup(seed);
        await expect(
          t.service.update('r-A', 's-1', { openingBalance: 10 }, mgr),
        ).rejects.toMatchObject({
          response: { code: 'PAYABLE_OPENING_LOCKED' },
        });
        await expect(
          t.service.update(
            'r-A',
            's-1',
            { openingBalanceOn: '2026-04-01' },
            mgr,
          ),
        ).rejects.toMatchObject({
          response: { code: 'PAYABLE_OPENING_LOCKED' },
        });
        // Sending the same value back (a full form save) is no change.
        await t.service.update(
          'r-A',
          's-1',
          { openingBalance: 0, openingBalanceOn: null, notes: 'Calls first' },
          mgr,
        );
        expect(t.rows[0].notes).toBe('Calls first');
        // The lock is taken first, under the supplier's row lock.
        expect(t.prisma.$queryRaw).toHaveBeenCalled();
      },
    );

    it('RX-07: with no documents yet the opening can still change', async () => {
      const t = setup();
      await t.service.update('r-A', 's-1', { openingBalance: 250 }, mgr);
      expect(String(t.rows[0].openingBalance)).toBe('250');
    });

    it('STAFF sees no opening balance and no bank last 4', async () => {
      const t = setup();
      Object.assign(t.rows[0], sealSupplierBank(BANK), {
        openingBalance: '5000',
        openingBalanceCurrency: 'INR',
      });
      const asStaff = await t.service.get('r-A', 's-1', staff.role);
      expect(asStaff).toMatchObject({
        openingBalance: null,
        openingBalanceCurrency: null,
        bankAccountLast4: null,
      });
      const asMgr = await t.service.get('r-A', 's-1', mgr.role);
      expect(asMgr).toMatchObject({
        openingBalance: '5000.00',
        bankAccountLast4: '7890',
      });
      const list = await t.service.list(
        'r-A',
        { limit: 50, offset: 0 },
        staff.role,
      );
      expect(list.suppliers[0].openingBalance).toBeNull();
    });
  });

  describe('CSV export', () => {
    it('exports this business’s suppliers without bank details; audited with counts only', async () => {
      const t = setup();
      Object.assign(t.rows[0], sealSupplierBank(BANK), {
        code: 'SUP-001',
        taxId: '27AAPFU0939F1ZV',
        stateCode: '27',
        pan: 'AAPFU0939F',
        phone: '+919876543210',
        openingBalance: '100',
      });
      t.rows.push({
        ...t.rows[0],
        id: 's-x',
        businessId: 'r-B',
        name: 'Other',
      });
      const { csv, rows } = await t.service.exportCsv('r-A', {}, mgr);
      expect(rows).toBe(1);
      expect(csv).toContain('SUP-001,Fresh Farms,active');
      expect(csv).toContain('Maharashtra,27,27AAPFU0939F1ZV,AAPFU0939F');
      expect(csv).toContain('Opening balance');
      expect(csv).not.toContain('Other');
      expect(csv).not.toMatch(/001234567890|HDFC0001234/);
      expect(t.prisma.supplier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { businessId: 'r-A' } }),
      );
      expect(t.audits.at(-1)).toEqual(
        expect.objectContaining({
          action: 'supplier.export',
          details: { rows: 1, status: null },
        }),
      );
    });

    it('an ACCOUNTANT export keeps money; a role without it drops the columns', async () => {
      const t = setup();
      const acct = await t.service.exportCsv(
        'r-A',
        {},
        { userId: 'u-a', role: 'accountant' },
      );
      expect(acct.csv).toContain('Opening balance');
      const none = await t.service.exportCsv(
        'r-A',
        {},
        { userId: 'u-s', role: 'staff' },
      );
      expect(none.csv).not.toContain('Opening balance');
    });

    it('neutralises formula cells (CSV injection)', async () => {
      const t = setup();
      t.rows[0].notes = '=HYPERLINK("http://evil")';
      const { csv } = await t.service.exportCsv('r-A', {}, mgr);
      expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    });
  });
});

// ── RX-02 review fixes: null amount, impossible dates, currency re-stamp ──

describe('SupplierService v2 opening balance edge cases (RX-02 review)', () => {
  it('a null opening balance is a 400 on create (DTO), and never reaches Decimal', async () => {
    const dto = plainToInstance(CreateSupplierDto, {
      name: 'Null Co',
      openingBalance: null,
    });
    const errors = await validate(dto);
    expect(errors.map((e) => e.property)).toContain('openingBalance');
    // The service reads a null that slipped through as "unchanged", not a crash.
    const t = setup();
    await expect(
      t.service.update(
        'r-A',
        's-1',
        { openingBalance: null as unknown as number },
        mgr,
      ),
    ).resolves.toMatchObject({ openingBalance: '0.00' });
  });

  it.each(['2026-02-30', '2026-04-31', '2025-02-29'])(
    'refuses the impossible date %s (400 INVALID_DATE), never rolls it forward',
    async (date) => {
      const t = setup();
      await expect(
        t.service.create(
          'r-A',
          { name: `Date ${date}`, openingBalanceOn: date },
          mgr,
        ),
      ).rejects.toMatchObject({ response: { code: 'INVALID_DATE' } });
    },
  );

  it('accepts a real leap day', async () => {
    const t = setup();
    const s = await t.service.create(
      'r-A',
      { name: 'Leap', openingBalanceOn: '2028-02-29' },
      mgr,
    );
    expect(s.openingBalanceOn).toBe('2028-02-29');
  });

  it('an unrelated edit after a currency change keeps the old currency; a new amount re-stamps it', async () => {
    const t = setup();
    await t.service.update('r-A', 's-1', { openingBalance: 12500 }, mgr);
    expect(t.rows[0].openingBalanceCurrency).toBe('INR');
    t.prisma.business.findFirst.mockResolvedValue({ currency: 'AED' });
    // The dialog re-sends the same amount with a phone change.
    await t.service.update(
      'r-A',
      's-1',
      { phone: '+971500000000', openingBalance: 12500 },
      mgr,
    );
    expect(t.rows[0].openingBalanceCurrency).toBe('INR');
    expect(t.audits.at(-1)!.details.fields).not.toContain('openingBalance');
    await t.service.update('r-A', 's-1', { openingBalance: 900 }, mgr);
    expect(t.rows[0].openingBalanceCurrency).toBe('AED');
  });

  it('a create with a zero balance writes no amount into the audit row', async () => {
    const t = setup();
    await t.service.create('r-A', { name: 'Zero', openingBalance: 0 }, mgr);
    expect(t.audits.at(-1)!.details).not.toHaveProperty('openingBalance');
  });
});
