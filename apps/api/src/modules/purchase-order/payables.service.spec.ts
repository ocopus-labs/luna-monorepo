/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- a hand-built prisma mock */
// Payables (RX-07) through the service with a hand-built prisma mock: the
// statement email masks the address in the response and keeps it out of the
// audit row, a failed send logs no address, the statement PDF never reads
// bank columns, a bad range is refused, tenant scoping on the supplier.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PayablesService } from './payables.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const MGR = { userId: 'u-mgr', name: 'Meera', role: 'manager' };

function setup(opts: { email?: string | null; sendFails?: boolean } = {}) {
  const supplierSelects: Array<Record<string, unknown>> = [];
  const audits: any[] = [];
  const supplierRow = {
    id: 'sup-1',
    name: 'Silk Route',
    code: null,
    creditDays: 30,
    status: 'active',
    openingBalance: D(0),
    openingPaid: D(0),
    openingBalanceOn: null,
    createdAt: new Date('2026-04-01T00:00:00Z'),
  };
  const prisma: any = {
    business: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.id === 'biz-1'
          ? {
              timezone: 'Asia/Kolkata',
              currency: 'INR',
              name: 'Kurta House',
              address: {},
              settings: {},
            }
          : null,
      ),
    },
    supplier: {
      findFirst: jest.fn(async ({ where, select }: any) => {
        supplierSelects.push(select ?? {});
        if (where.businessId !== 'biz-1' || where.id !== 'sup-1') return null;
        return {
          ...supplierRow,
          address: 'Ring Road',
          city: 'Surat',
          pincode: '395002',
          stateCode: '24',
          taxId: null,
          email:
            opts.email === undefined ? 'accounts@silkroute.in' : opts.email,
          bankAccountLast4: '7890',
        };
      }),
    },
    purchaseBill: { findMany: jest.fn(async () => []) },
    purchaseReturn: { findMany: jest.fn(async () => []) },
    vendorPayment: { findMany: jest.fn(async () => []) },
    $queryRaw: jest.fn(async () => []),
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        audits.push(data);
        return data;
      }),
    },
  };
  const pdf: any = { render: jest.fn(async () => Buffer.from('%PDF-1.4')) };
  const mail: any = {
    send: jest.fn(async () => {
      if (opts.sendFails)
        throw new Error('smtp down for accounts@silkroute.in');
    }),
  };
  return {
    service: new PayablesService(prisma, pdf, mail),
    prisma,
    pdf,
    mail,
    audits,
    supplierSelects,
  };
}

describe('PayablesService', () => {
  it('emails the statement to the supplier on file: masked back, no address in the audit row', async () => {
    const t = setup();
    const res = await t.service.emailStatement(
      'biz-1',
      'sup-1',
      { message: 'Please check' },
      MGR,
    );
    expect(t.mail.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'accounts@silkroute.in' }),
    );
    expect(res.sentTo).not.toContain('accounts@silkroute.in');
    expect(res.sentTo).toBe('a•••@silkroute.in');
    expect(t.audits).toHaveLength(1);
    expect(t.audits[0].details).toMatchObject({
      action: 'statement_emailed',
      toSupplierOnFile: true,
    });
    expect(JSON.stringify(t.audits[0])).not.toMatch(/silkroute|@/);
  });

  it('no email on file and none given: 422, nothing sent', async () => {
    const t = setup({ email: null });
    await expect(
      t.service.emailStatement('biz-1', 'sup-1', {}, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_EMAIL_REQUIRED' } });
    expect(t.mail.send).not.toHaveBeenCalled();
  });

  it('a failed send is a 502 and logs no address', async () => {
    const t = setup({ sendFails: true });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    await expect(
      t.service.emailStatement('biz-1', 'sup-1', {}, MGR),
    ).rejects.toMatchObject({ response: { code: 'PO_EMAIL_FAILED' } });
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/silkroute|@/);
    expect(t.audits).toHaveLength(0);
    warn.mockRestore();
  });

  it('the statement PDF never selects bank columns', async () => {
    const t = setup();
    await t.service.statementPdf('biz-1', 'sup-1', {});
    for (const select of t.supplierSelects) {
      expect(Object.keys(select)).not.toEqual(
        expect.arrayContaining(['bankDetails']),
      );
      expect(Object.keys(select)).not.toEqual(
        expect.arrayContaining(['bankAccountLast4']),
      );
    }
    const doc = JSON.stringify(t.pdf.render.mock.calls[0][0]);
    expect(doc).not.toMatch(/7890|IFSC|bank/i);
  });

  it('refuses a backwards or too-long statement range', async () => {
    const t = setup();
    await expect(
      t.service.statement('biz-1', 'sup-1', {
        from: '2026-10-21',
        to: '2026-10-20',
      }),
    ).rejects.toMatchObject({ response: { code: 'PAYABLE_RANGE_INVALID' } });
    await expect(
      t.service.statement('biz-1', 'sup-1', {
        from: '2020-01-01',
        to: '2026-10-20',
      }),
    ).rejects.toMatchObject({ response: { code: 'PAYABLE_RANGE_INVALID' } });
  });

  it('another business’s supplier is not found', async () => {
    const t = setup();
    await expect(t.service.statement('biz-2', 'sup-1', {})).rejects.toThrow();
    await expect(
      t.service.supplierDetail('biz-1', 'sup-x'),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_INVALID' } });
  });

  it('the supplier detail shows only the last 4 of the bank account', async () => {
    const t = setup();
    const d = await t.service.supplierDetail('biz-1', 'sup-1');
    expect(d.bankAccountLast4).toBe('7890');
    expect(JSON.stringify(d)).not.toMatch(/bankDetails|ifsc/i);
  });
});
