// BE-CUS-09: the place of supply was computed from the GSTIN *ciphertext*.
// OrderService is built with only the two collaborators resolveTax reads
// (prisma, taxService); the sibling services and barrels are stubbed as in
// order-money.spec.ts.
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => 'ORD-1',
  generatePaymentNumber: () => 'PAY-1',
  generateReceiptNumber: () => 'RCPT',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { Logger } from '@nestjs/common';
import {
  encryptField,
  isCiphertextEnvelope,
  isEncryptionEnabled,
} from 'src/lib/crypto';
import { calculateTaxForOrder } from 'src/modules/tax/utils/tax-calculator';
import { DEFAULT_TAX_SETTINGS } from 'src/modules/tax/interfaces';
import { OrderService, plainCustomerGstin } from './order.service';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

const TEST_FIELD_KEY = 'ab'.repeat(32); // 64 hex chars
const TEST_BLIND_KEY = 'cd'.repeat(32);
const KARNATAKA = '29';
const MAHARASHTRA_GSTIN = '27AAPFU0939F1ZV';

const env = { ...process.env };
beforeAll(() => {
  process.env.FIELD_ENCRYPTION_KEY = TEST_FIELD_KEY;
  process.env.BLIND_INDEX_KEY = TEST_BLIND_KEY;
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterAll(() => {
  process.env = env;
  jest.restoreAllMocks();
});

/** A Karnataka goods business whose customer has an encrypted GSTIN. */
function serviceFor(storedTaxId: string | null, businessType = 'retail') {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({ type: businessType }),
    },
    customer: {
      findFirst: jest.fn(({ where }: { where: Record<string, string> }) =>
        Promise.resolve(
          where.id === 'cust-1' && where.businessId === 'biz-1'
            ? { taxId: storedTaxId }
            : null,
        ),
      ),
    },
  };
  const taxService = {
    getSettings: jest.fn().mockResolvedValue({
      enabled: true,
      regime: 'gst_india',
      regionCode: KARNATAKA,
      defaultTaxRate: 18,
    }),
  };
  const none = {} as never;
  const service = orderServiceWithPacks(
    prisma as never,
    none,
    none,
    none,
    none,
    taxService as never,
    none,
    none,
    none,
    none,
  );
  return { service, prisma };
}

type ResolveTax = (
  businessId: string,
  customerId: string | null,
  flatRate: number,
  menuItems: unknown[],
) => Promise<{ context: { mode: string; placeOfSupply?: string } }>;

function resolveTax(service: OrderService): ResolveTax {
  const internal = service as unknown as { resolveTax: ResolveTax };
  return internal.resolveTax.bind(service) as ResolveTax;
}

function components(placeOfSupply: string | undefined) {
  return calculateTaxForOrder(
    [{ id: 'l1', name: 'Rice 5kg', taxableValue: 1000 }],
    {
      ...DEFAULT_TAX_SETTINGS,
      enabled: true,
      regime: 'gst_india',
      regionCode: KARNATAKA,
      defaultTaxRate: 18,
    },
    placeOfSupply,
  ).items[0].components.map((c) => c.name);
}

describe('order place of supply from an encrypted GSTIN (BE-CUS-09)', () => {
  it('runs with encryption on, and the stored GSTIN is ciphertext', () => {
    expect(isEncryptionEnabled()).toBe(true);
    const stored = encryptField(MAHARASHTRA_GSTIN);
    expect(stored).not.toContain(MAHARASHTRA_GSTIN);
    expect(isCiphertextEnvelope(stored)).toBe(true);
  });

  it('a Karnataka business + an encrypted Maharashtra GSTIN → IGST', async () => {
    const { service, prisma } = serviceFor(encryptField(MAHARASHTRA_GSTIN));
    const { context } = await resolveTax(service)('biz-1', 'cust-1', 0, []);

    expect(prisma.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cust-1', businessId: 'biz-1' },
      }),
    );
    expect(context.mode).toBe('regime');
    expect(context.placeOfSupply).toBe('27');
    expect(components(context.placeOfSupply)).toEqual(['IGST']);
  });

  it('an encrypted Karnataka GSTIN stays intra-state (CGST + SGST)', async () => {
    const { service } = serviceFor(encryptField('29AAPFU0939F1ZV'));
    const { context } = await resolveTax(service)('biz-1', 'cust-1', 0, []);
    expect(context.placeOfSupply).toBe(KARNATAKA);
    expect(components(context.placeOfSupply)).toEqual(['CGST', 'SGST']);
  });

  it('a walk-in (no customer) is local', async () => {
    const { service } = serviceFor(null);
    const { context } = await resolveTax(service)('biz-1', null, 0, []);
    expect(context.placeOfSupply).toBe(KARNATAKA);
  });

  it('a service business (restaurant) is always its own state', async () => {
    const { service } = serviceFor(
      encryptField(MAHARASHTRA_GSTIN),
      'restaurant',
    );
    const { context } = await resolveTax(service)('biz-1', 'cust-1', 0, []);
    expect(context.placeOfSupply).toBe(KARNATAKA);
  });
});

describe('tax inputs from the outlet row createOrder already read (perf PR 2)', () => {
  type ResolveWithOutlet = (
    businessId: string,
    customerId: string | null,
    flatRate: number,
    menuItems: unknown[],
    regime: undefined,
    atCapture: null,
    outlet: Record<string, unknown>,
  ) => Promise<{ context: { mode: string; placeOfSupply?: string } }>;
  const withOutlet = (service: OrderService) => {
    const internal = service as unknown as { resolveTax: ResolveWithOutlet };
    return internal.resolveTax.bind(service) as ResolveWithOutlet;
  };
  const outlet = (type: string) => ({
    type,
    currency: 'INR',
    address: { country: 'IN' },
    settings: {
      tax: {
        enabled: true,
        regime: 'gst_india',
        regionCode: KARNATAKA,
        defaultTaxRate: 18,
      },
    },
  });

  it('a retail outlet row + an encrypted Maharashtra GSTIN → IGST, with no settings or type read', async () => {
    const { service, prisma } = serviceFor(encryptField(MAHARASHTRA_GSTIN));
    const taxService = (
      service as unknown as { taxService: { getSettings: jest.Mock } }
    ).taxService;
    const { context } = await withOutlet(service)(
      'biz-1',
      'cust-1',
      0,
      [],
      undefined,
      null,
      outlet('retail'),
    );
    expect(context.placeOfSupply).toBe('27');
    expect(components(context.placeOfSupply)).toEqual(['IGST']);
    expect(taxService.getSettings).not.toHaveBeenCalled();
    expect(prisma.business.findUnique).not.toHaveBeenCalled();
  });

  it('a restaurant outlet row stays in its own state', async () => {
    const { service, prisma } = serviceFor(encryptField(MAHARASHTRA_GSTIN));
    const { context } = await withOutlet(service)(
      'biz-1',
      'cust-1',
      0,
      [],
      undefined,
      null,
      outlet('restaurant'),
    );
    expect(context.placeOfSupply).toBe(KARNATAKA);
    expect(prisma.business.findUnique).not.toHaveBeenCalled();
  });

  it('tax off on the row: flat mode, as getSettings would answer', async () => {
    const { service } = serviceFor(null);
    const off = { ...outlet('retail'), settings: { tax: { enabled: false } } };
    const { context } = await withOutlet(service)(
      'biz-1',
      null,
      5,
      [],
      undefined,
      null,
      off,
    );
    expect(context.mode).toBe('flat');
  });
});

describe('plainCustomerGstin', () => {
  it('decrypts ciphertext', () => {
    expect(plainCustomerGstin(encryptField(MAHARASHTRA_GSTIN))).toBe(
      MAHARASHTRA_GSTIN,
    );
  });

  it('passes a legacy plaintext GSTIN through', () => {
    expect(plainCustomerGstin(MAHARASHTRA_GSTIN)).toBe(MAHARASHTRA_GSTIN);
  });

  it('treats an undecryptable value as unknown, never as a state code', () => {
    // Encrypted under another key: decrypt fails and returns iv:tag:data.
    process.env.FIELD_ENCRYPTION_KEY = 'ef'.repeat(32);
    const foreign = encryptField(MAHARASHTRA_GSTIN);
    process.env.FIELD_ENCRYPTION_KEY = TEST_FIELD_KEY;
    expect(plainCustomerGstin(foreign)).toBeNull();
    expect(plainCustomerGstin('12ab:cd:ef')).toBeNull();
  });

  it('is null for no tax id', () => {
    expect(plainCustomerGstin(null)).toBeNull();
    expect(plainCustomerGstin('')).toBeNull();
  });
});
