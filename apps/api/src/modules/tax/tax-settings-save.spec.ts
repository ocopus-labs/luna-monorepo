jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { TaxService } from './tax.service';

/**
 * Tax settings save (PRD 16, BE-SET-02/06). The registration number prints
 * on every invoice, so an invalid GSTIN must be refused on save, not only by
 * the separate Validate call; and two people editing tax settings must not
 * silently overwrite each other (per-section version, 409 on stale).
 */

const VALID_GSTIN = '27AAPFU0939F1ZV';

const makeMocks = (settings: Record<string, unknown> = {}) => {
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn().mockResolvedValue({}),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ settings }),
      update: jest.fn(),
    },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new TaxService(prisma as any);
  return { service, prisma, tx };
};

describe('TaxService.updateSettings', () => {
  it('refuses an invalid GSTIN for gst_india with TAX_REGISTRATION_INVALID and writes nothing', async () => {
    const { service, prisma, tx } = makeMocks();
    const err = await service
      .updateSettings(
        'r-1',
        { regime: 'gst_india', registrationNumber: '27AAPFU0939F1ZX' },
        'u-1',
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'TAX_REGISTRATION_INVALID',
      details: { error: 'Invalid GSTIN checksum' },
    });
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.business.update).not.toHaveBeenCalled();
  });

  it('refuses a malformed GSTIN format', async () => {
    const { service, tx } = makeMocks();
    const err = await service
      .updateSettings(
        'r-1',
        { regime: 'gst_india', registrationNumber: 'NOT-A-GSTIN' },
        'u-1',
      )
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'TAX_REGISTRATION_INVALID',
    });
    expect(tx.business.update).not.toHaveBeenCalled();
  });

  it('re-checks a stored number when only the regime changes', async () => {
    // A number that was fine as a custom id is not a GSTIN.
    const { service, tx } = makeMocks({
      tax: { regime: 'custom', registrationNumber: 'ABC123' },
    });
    const err = await service
      .updateSettings('r-1', { regime: 'gst_india' }, 'u-1')
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'TAX_REGISTRATION_INVALID',
    });
    expect(tx.business.update).not.toHaveBeenCalled();
  });

  it('saves a valid GSTIN under the row lock, keeping the rest of the blob', async () => {
    const { service, tx } = makeMocks({
      currency: 'INR',
      paymentCredentials: { stripe: { enabled: true } },
      versions: { upi: 2 },
    });
    const result = await service.updateSettings(
      'r-1',
      { regime: 'gst_india', registrationNumber: VALID_GSTIN },
      'u-1',
    );

    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'r-1',
    );
    expect(tx.business.update).toHaveBeenCalledTimes(1);
    const call = tx.business.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'r-1' });
    expect(call.data.settings).toMatchObject({
      currency: 'INR',
      paymentCredentials: { stripe: { enabled: true } },
      tax: { regime: 'gst_india', registrationNumber: VALID_GSTIN },
      versions: { upi: 2, tax: 1 },
    });
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      regime: 'gst_india',
      registrationNumber: VALID_GSTIN,
      version: 1,
    });
  });

  it('returns the incremented version and never stores expectedVersion', async () => {
    const { service, tx } = makeMocks({ versions: { tax: 3 } });
    const result = await service.updateSettings(
      'r-1',
      { defaultTaxRate: 5, expectedVersion: 3 },
      'u-1',
    );
    expect(result.version).toBe(4);
    expect(result).not.toHaveProperty('expectedVersion');
    const written = tx.business.update.mock.calls[0][0].data.settings;
    expect(written.versions.tax).toBe(4);
    expect(written.tax).not.toHaveProperty('expectedVersion');
    expect(written.tax.defaultTaxRate).toBe(5);
  });

  it('refuses a stale expectedVersion with 409 SETTINGS_CONFLICT and writes nothing', async () => {
    const { service, tx } = makeMocks({ versions: { tax: 3 } });
    const err = await service
      .updateSettings('r-1', { defaultTaxRate: 5, expectedVersion: 2 }, 'u-1')
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { section: 'tax', currentVersion: 3 },
    });
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('trims and upper-cases a pasted GSTIN, validates that, and stores that', async () => {
    const { service, tx } = makeMocks();
    const result = await service.updateSettings(
      'r-1',
      { regime: 'gst_india', registrationNumber: ' 27aapfu0939f1zv ' },
      'u-1',
    );
    const written = tx.business.update.mock.calls[0][0].data.settings;
    expect(written.tax.registrationNumber).toBe(VALID_GSTIN);
    expect(result.registrationNumber).toBe(VALID_GSTIN);
    expect(
      tx.auditLog.create.mock.calls[0][0].data.details.changes
        .registrationNumber,
    ).toBe(VALID_GSTIN);
  });
});

describe('TaxService.updateSettings invoicePrefix (OFF-00)', () => {
  it('refuses a prefix that could break the 16-character limit with INVOICE_PREFIX_INVALID', async () => {
    const { service, tx } = makeMocks();
    for (const invoicePrefix of [
      'INVOICE',
      '0INV',
      'IN-V',
      'IN/V',
      '',
      'A'.repeat(20),
    ]) {
      const err = await service
        .updateSettings('r-1', { invoicePrefix }, 'u-1')
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({
        code: 'INVOICE_PREFIX_INVALID',
        details: { maxLength: 4 },
      });
    }
    expect(tx.business.update).not.toHaveBeenCalled();
  });

  it('saves a valid prefix, trimmed', async () => {
    const { service, tx } = makeMocks();
    await service.updateSettings('r-1', { invoicePrefix: ' AB12 ' }, 'u-1');
    const written = tx.business.update.mock.calls[0][0].data.settings;
    expect(written.tax.invoicePrefix).toBe('AB12');
  });

  it('leaves a stored longer prefix alone when the save omits it', async () => {
    const { service, tx } = makeMocks({
      tax: { invoicePrefix: 'RESTO-KOLKATA', regime: 'custom' },
    });
    await service.updateSettings('r-1', { defaultTaxRate: 5 }, 'u-1');
    const written = tx.business.update.mock.calls[0][0].data.settings;
    expect(written.tax.invoicePrefix).toBe('RESTO-KOLKATA');
  });
});

describe('TaxService.previewNextInvoiceNumber (MCP)', () => {
  function previewMocks(lastNumber: number | null, enabled = true) {
    const prisma = {
      business: {
        findUnique: jest.fn().mockResolvedValue({
          settings: {
            tax: {
              enabled,
              invoicePrefix: 'LONGPREFIX',
              financialYearStart: 4,
            },
          },
          timezone: 'Asia/Kolkata',
        }),
      },
      invoiceCounter: {
        findUnique: jest
          .fn()
          .mockResolvedValue(lastNumber === null ? null : { lastNumber }),
        upsert: jest.fn(),
        update: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    return { prisma, service: new TaxService(prisma as any) };
  }

  it('shows the next number from the shared formatter and moves nothing', async () => {
    const { prisma, service } = previewMocks(7);
    const p = await service.previewNextInvoiceNumber('r-1');
    expect(p.preview).toBe(true);
    expect(p.issuedThisYear).toBe(7);
    expect(p.nextInvoiceNumber).toMatch(/^LONG\d{4}\/000008$/);
    expect(prisma.invoiceCounter.upsert).not.toHaveBeenCalled();
    expect(prisma.invoiceCounter.update).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('asking twice gives the same number (nothing was reserved)', async () => {
    const { service } = previewMocks(null);
    const a = await service.previewNextInvoiceNumber('r-1');
    const b = await service.previewNextInvoiceNumber('r-1');
    expect(a.nextInvoiceNumber).toBe(b.nextInvoiceNumber);
    expect(a.issuedThisYear).toBe(0);
  });

  it('refuses when tax is off', async () => {
    const { service } = previewMocks(3, false);
    await expect(service.previewNextInvoiceNumber('r-1')).rejects.toThrow(
      'Tax is not enabled',
    );
  });
});

describe('TaxService.getSettings', () => {
  it('returns the version from settings.versions.tax', async () => {
    const { service } = makeMocks({
      tax: { regime: 'gst_india' },
      versions: { tax: 7, upi: 2 },
    });
    await expect(service.getSettings('r-1')).resolves.toMatchObject({
      regime: 'gst_india',
      version: 7,
    });
  });

  it('reports version 0 for a never-versioned tax section', async () => {
    const { service } = makeMocks({ tax: { regime: 'custom' } });
    await expect(service.getSettings('r-1')).resolves.toMatchObject({
      version: 0,
    });
  });
});

describe('TaxService.updateSettings: tax-inclusive prices (TAX-2)', () => {
  it('stores pricesIncludeTax and replaces the per-item exceptions', async () => {
    const { service, tx } = makeMocks({
      tax: { itemPriceInclusion: { old: true } },
    });
    const result = await service.updateSettings(
      'r-1',
      { pricesIncludeTax: true, itemPriceInclusion: { 'm-1': false } },
      'u-1',
    );
    const written = (
      tx.business.update.mock.calls[0] as unknown as [
        { data: { settings: { tax: Record<string, unknown> } } },
      ]
    )[0].data.settings;
    expect(written.tax.pricesIncludeTax).toBe(true);
    expect(written.tax.itemPriceInclusion).toEqual({ 'm-1': false });
    expect(result.pricesIncludeTax).toBe(true);
  });

  it('refuses a malformed exception map from any caller and writes nothing', async () => {
    const { service, tx } = makeMocks();
    for (const bad of [
      { 'm-1': 'yes' },
      ['m-1'],
      { '': true },
    ] as unknown as Record<string, boolean>[]) {
      const err = await service
        .updateSettings('r-1', { itemPriceInclusion: bad }, 'u-1')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
    }
    const err = await service
      .updateSettings(
        'r-1',
        { pricesIncludeTax: 'yes' as unknown as boolean },
        'u-1',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(tx.business.update).not.toHaveBeenCalled();
  });
});

describe('TaxService.updateSettings series guard (RX-23)', () => {
  const OTHER_GSTIN_SIBLING = {
    id: 'r-2',
    name: 'Bandra',
    ownerId: 'u-1',
    settings: {
      tax: {
        regime: 'gst_india',
        registrationNumber: VALID_GSTIN,
        invoicePrefix: 'BAN',
      },
    },
  };
  const guardMocks = (
    stored: Record<string, unknown>,
    siblings: unknown[] = [OTHER_GSTIN_SIBLING],
  ) => {
    const m = makeMocks({ tax: stored });
    const tx = m.tx as typeof m.tx & Record<string, any>;
    tx.business.findUnique = jest.fn().mockResolvedValue({
      settings: { tax: stored },
      ownerId: 'u-1',
      franchiseId: null,
      franchiseRelation: null,
      currency: 'INR',
      address: { country: 'India' },
      timezone: 'Asia/Kolkata',
    });
    tx.business.findMany = jest.fn().mockResolvedValue(siblings);
    tx.businessUser = { findFirst: jest.fn().mockResolvedValue(null) };
    tx.$executeRaw = jest.fn().mockResolvedValue(1);
    tx.$queryRaw = jest.fn().mockResolvedValue([]);
    return { ...m, tx };
  };
  const gst = {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: VALID_GSTIN,
    invoicePrefix: 'AND',
  };

  it('refuses a sibling’s prefix with 409 SERIES_PREFIX_TAKEN and writes nothing', async () => {
    const { service, tx } = guardMocks(gst);
    const err = await service
      .updateSettings('r-1', { invoicePrefix: 'ban' }, 'u-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'SERIES_PREFIX_TAKEN',
      details: { prefix: 'BAN', outlet: 'Bandra' },
    });
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('checks turning tax on and changing the GSTIN too', async () => {
    for (const updates of [
      { enabled: true },
      { registrationNumber: VALID_GSTIN.toLowerCase() },
      { regime: 'gst_india' as const },
    ]) {
      const { service } = guardMocks({ ...gst, invoicePrefix: 'BAN' });
      const err = await service
        .updateSettings('r-1', updates, 'u-1')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
    }
  });

  it('does not run on a save that leaves the series alone', async () => {
    const { service, tx } = guardMocks({ ...gst, invoicePrefix: 'BAN' });
    await service.updateSettings('r-1', { pricesIncludeTax: true }, 'u-1');
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.business.update).toHaveBeenCalledTimes(1);
  });

  it('does not run with tax off or outside GST', async () => {
    for (const stored of [
      { ...gst, enabled: false },
      { ...gst, regime: 'vat_eu', registrationNumber: 'DE123456789' },
    ]) {
      const { service, tx } = guardMocks(stored);
      await service.updateSettings('r-1', { invoicePrefix: 'BAN' }, 'u-1');
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    }
  });

  it('saves a free prefix and stores the GSTIN normalised', async () => {
    const { service, tx } = guardMocks(gst, []);
    const saved = await service.updateSettings(
      'r-1',
      {
        invoicePrefix: 'NEW',
        registrationNumber: ` ${VALID_GSTIN.slice(0, 7)}-${VALID_GSTIN.slice(7)} `,
      },
      'u-1',
    );
    expect(saved).toMatchObject({
      invoicePrefix: 'NEW',
      registrationNumber: VALID_GSTIN,
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
