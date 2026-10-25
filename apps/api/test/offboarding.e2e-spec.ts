// Compliance PR-3, tenant offboarding against a REAL database (pos_test).
//
// A business with encrypted guests and every kind of guest copy (orders,
// payments, a delivery, a receipt, a reservation, a waitlist entry), staff,
// a shared till with an offline grant and PIN, recipients, an invitation, an
// API key and assistant data is closed. Inside the closing period nothing
// happens; after it the offboarding sweep runs. Then a scanner reads every
// row of that business in every table with a `business_id` (plus its own
// row) and proves:
//
//   - no plaintext guest phone or email anywhere;
//   - no ciphertext that decrypts to guest PII, except the name and address
//     on the one ₹50,000+ B2C invoice CGST Rule 46 requires (and its
//     payment's billing address);
//   - its invoices still render (totals, invoice numbers, GST untouched);
//   - a live business beside it is untouched.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/offboarding.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

// Field encryption on, with throwaway keys for this process only.
process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');

import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  buildEncryptedCustomerPii,
  decryptField,
  isCiphertextEnvelope,
  phoneIndexFor,
  sealContact,
  sealJson,
  sealText,
} from 'src/lib/crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  BusinessOffboardingService,
  DEFAULT_SWEEP_OPTIONS,
  OFFBOARDED_STAFF_NAME,
} from 'src/modules/retention';
import { buildInvoicePdfData } from 'src/modules/receipt';
import { sealSupplierBank } from 'src/modules/purchase-order';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const DAY = 86_400_000;

d('compliance PR-3 tenant offboarding on pos_test', () => {
  let prisma: PrismaService;
  let offboarding: BusinessOffboardingService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const staffId = randomUUID();
  const bizId = randomUUID();
  const liveBizId = randomUUID();
  const deviceId = randomUUID();
  const businesses = [bizId, liveBizId];

  // Distinctive values the scanner looks for.
  const PHONE = '+919876512345';
  const PHONE_DIGITS = '9876512345';
  const EMAIL = `guest-${run}@example.test`;
  const ADDRESS = `${run} Residency Road`;
  const NAME = `Meera ${run}`;
  const BIG_NAME = `Arjun ${run}`;

  let smallOrderId = '';
  let largeOrderId = '';
  let liveCustomerId = '';
  let b2bOrderId = '';
  let b2bCustomerId = '';
  const B2B_GSTIN = '29AAACA1234A1Z5';
  const B2B_NAME = `Acme Traders ${run}`;
  const SUPPLIER_NAME = `Dairy Direct ${run}`;
  const SUPPLIER_PHONE = '+919811122233';
  const SUPPLIER_EMAIL = `supplier-${run}@example.test`;
  const SUPPLIER_GSTIN = '27AAPFU0939F1ZV';
  const SUPPLIER_ACCOUNT = '009988776655';

  async function seedBusiness(id: string) {
    const customer = await prisma.customer.create({
      data: {
        businessId: id,
        name: NAME,
        createdBy: staffId,
        ...buildEncryptedCustomerPii({
          phone: PHONE,
          email: EMAIL,
          address: { line1: ADDRESS },
        }),
      } as never,
    });
    const order = async (total: number, name: string, invoiceNumber: string) =>
      prisma.order.create({
        data: {
          orderNumber: `OB-${randomUUID().slice(0, 12)}`,
          invoiceNumber,
          businessId: id,
          customerId: customer.id,
          staffId,
          staffName: 'Asha Staff',
          orderType: 'delivery',
          customerInfo: sealContact(
            { name, phone: PHONE, email: EMAIL, address: { line1: ADDRESS } },
            { untrusted: true },
          ) as object,
          deliveryAddress: sealText(ADDRESS),
          deliveryNotes: `Call ${PHONE_DIGITS}`,
          items: [],
          pricing: {
            subtotal: total,
            taxes: [{ name: 'GST', amount: total * 0.05 }],
            total,
          },
          timestamps: {},
          currency: 'INR',
          feedback: { comment: `Lovely, ${name}` },
        },
      });
    const small = await order(800, NAME, `INV-${run}-1`);
    const large = await order(65_000, BIG_NAME, `INV-${run}-2`);
    // A GST-registered buyer under ₹50,000 (CGST Rule 46(e)).
    const buyer = await prisma.customer.create({
      data: {
        businessId: id,
        name: `Acme ${run}`,
        createdBy: staffId,
        ...buildEncryptedCustomerPii({
          phone: '+919811100000',
          taxId: B2B_GSTIN,
        }),
      } as never,
    });
    const b2b = await prisma.order.create({
      data: {
        orderNumber: `OB-${randomUUID().slice(0, 12)}`,
        invoiceNumber: `INV-${run}-B${id.slice(0, 4)}`,
        businessId: id,
        customerId: buyer.id,
        orderType: 'takeaway',
        customerInfo: sealContact(
          {
            name: B2B_NAME,
            phone: '+919811100000',
            address: { line1: 'Acme Works' },
          },
          { untrusted: true },
        ) as object,
        items: [],
        pricing: { subtotal: 4_000, total: 4_000 },
        timestamps: {},
        currency: 'INR',
      },
    });
    if (id === bizId) b2bOrderId = b2b.id;
    if (id === bizId) b2bCustomerId = buyer.id;
    for (const o of [small, large]) {
      await prisma.orderItem.create({
        data: {
          orderId: o.id,
          businessId: id,
          name: 'Thali',
          quantity: 1,
          unitPrice: 800,
          totalPrice: 800,
        } as never,
      });
      await prisma.payment.create({
        data: {
          businessId: id,
          orderId: o.id,
          orderNumber: o.orderNumber,
          paymentNumber: `OBP-${randomUUID().slice(0, 12)}`,
          amount: 800,
          method: 'upi',
          status: 'completed',
          customerInfo: sealContact(
            {
              name: o.id === large.id ? BIG_NAME : NAME,
              phone: PHONE,
              email: EMAIL,
            },
            { untrusted: true },
          ) as object,
          billingAddress: sealJson({ line1: ADDRESS }) as never,
          taxDetails: {},
        } as never,
      });
    }
    await prisma.delivery.create({
      data: {
        businessId: id,
        orderId: small.id,
        status: 'delivered',
        customerAddress: sealText(ADDRESS)!,
        customerPhone: sealText(PHONE)!,
        customerName: NAME,
        latitude: 12.97,
        longitude: 77.59,
        notes: `Ring ${PHONE_DIGITS}`,
        deliveryFee: 30,
        trackingToken: `obt-${randomUUID()}`,
        deliveredAt: new Date(),
      },
    });
    await prisma.receiptDelivery.create({
      data: {
        businessId: id,
        orderId: small.id,
        channel: 'email',
        recipient: sealText(EMAIL)!,
        status: 'sent',
        createdBy: staffId,
      },
    });
    await prisma.reservation.create({
      data: {
        businessId: id,
        customerName: NAME,
        customerPhone: sealText(PHONE),
        customerEmail: sealText(EMAIL),
        phoneIndex: phoneIndexFor(PHONE),
        partySize: 4,
        reservationDate: new Date().toISOString().slice(0, 10),
        reservationTime: '20:00',
        notes: `Allergy, call ${PHONE_DIGITS}`,
      },
    });
    await prisma.waitlistEntry.create({
      data: {
        businessId: id,
        customerName: NAME,
        customerPhone: sealText(PHONE),
        phoneIndex: phoneIndexFor(PHONE),
        partySize: 2,
        position: 1,
        trackingToken: `obw-${randomUUID()}`,
      },
    });
    return { customer, small, large };
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    offboarding = new BusinessOffboardingService(prisma);
    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `ob-owner-${run}@example.test`, name: 'Owner' },
        {
          id: staffId,
          email: `ob-staff-${run}@example.test`,
          name: 'Asha Staff',
        },
      ],
    });
    for (const id of businesses) {
      await prisma.business.create({
        data: {
          id,
          name: `Offboard ${run}`,
          slug: `offboard-${id.slice(0, 8)}-${run}`,
          ownerId,
          address: { street: '1 Church Street', city: 'Bengaluru' },
          contact: { phone: '+918000000000', email: `biz-${run}@example.test` },
          businessInfo: { gstin: '29ABCDE1234F1Z5' },
          settings: {
            privacy: { contactEmail: `privacy-${run}@example.test` },
            tax: {
              registrationNumber: '29ABCDE1234F1Z5',
              legalName: `Offboard ${run} LLP`,
            },
          },
        },
      });
    }
    const seeded = await seedBusiness(bizId);
    smallOrderId = seeded.small.id;
    largeOrderId = seeded.large.id;
    liveCustomerId = (await seedBusiness(liveBizId)).customer.id;

    // RX-02: a supplier with a contact and sealed bank details.
    await prisma.supplier.create({
      data: {
        businessId: bizId,
        name: SUPPLIER_NAME,
        nameKey: SUPPLIER_NAME.toLowerCase(),
        contactPerson: `Ravi ${run}`,
        phone: SUPPLIER_PHONE,
        email: SUPPLIER_EMAIL,
        taxId: SUPPLIER_GSTIN,
        stateCode: '27',
        pan: SUPPLIER_GSTIN.slice(2, 12),
        createdBy: ownerId,
        ...sealSupplierBank({
          holder: SUPPLIER_NAME,
          accountNumber: SUPPLIER_ACCOUNT,
          ifsc: 'HDFC0001234',
        }),
      },
    });

    const member = await prisma.businessUser.create({
      data: { businessId: bizId, userId: staffId, role: 'manager' },
    });
    await prisma.managerPin.create({
      data: {
        businessId: bizId,
        businessUserId: member.id,
        pinHash: 'argon2-hash',
      },
    });
    await prisma.teamInvitation.create({
      data: {
        businessId: bizId,
        email: `invitee-${run}@example.test`,
        role: 'staff',
        tokenHash: `inv-${run}`,
        expiresAt: new Date(Date.now() + 7 * DAY),
      } as never,
    });
    await prisma.notificationRecipient.create({
      data: {
        businessId: bizId,
        userId: staffId,
        createdById: ownerId,
        channel: 'email',
        addressEnc: sealText(`asha-${run}@example.test`),
        status: 'active',
      },
    });
    await prisma.device.create({
      data: {
        id: deviceId,
        businessId: bizId,
        kind: 'shared',
        mode: 'counter',
        name: 'Counter 1',
        platform: 'android',
        publicKey: 'pk',
        keyAlgorithm: 'p256',
        registeredBy: ownerId,
      },
    });
    await prisma.devicePinUser.create({
      data: { deviceId, userId: staffId, businessId: bizId },
    });
    await prisma.offlineGrant.create({
      data: {
        id: `grant-${run}`,
        businessId: bizId,
        deviceId,
        issuedTo: staffId,
        kid: 'k1',
        expiresAt: new Date(Date.now() + DAY),
        claims: { staff: [{ uid: staffId, name: 'Asha Staff' }] },
      },
    });
    await prisma.apiKey.create({
      data: {
        name: 'Laptop',
        keyPrefix: `pos_k_${run}`,
        keyHash: `ob-hash-${run}`,
        userId: ownerId,
        businessId: bizId,
      },
    });
    await prisma.agentConsent.create({
      data: {
        businessId: bizId,
        userId: staffId,
        version: '1',
        providers: [],
      },
    });
    await prisma.table.create({
      data: {
        businessId: bizId,
        tableNumber: `OB-${run}`,
        displayName: 'T1',
        capacity: 2,
        position: {},
        settings: {},
        currentSession: { staffId, staffName: 'Asha Staff' },
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestAuditRows(prisma, businesses);
    // platform_audit_logs is append-only: the PII-free offboarding rows stay.
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, staffId] } } });
    await prisma.$disconnect();
  });

  /** Every row of the business, as JSON text, from every table with business_id. */
  async function businessRows(
    id: string,
  ): Promise<{ table: string; json: string }[]> {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'business_id'
        AND table_name NOT IN ('audit_logs', 'platform_audit_logs')`;
    const out: { table: string; json: string }[] = [];
    for (const { table_name } of tables) {
      const rows = await prisma.$queryRawUnsafe<{ j: string }[]>(
        `SELECT row_to_json(t)::text AS j FROM "${table_name.replace(/"/g, '')}" t WHERE t."business_id" = $1`,
        id,
      );
      for (const r of rows) out.push({ table: table_name, json: r.j });
    }
    const self = await prisma.$queryRaw<{ j: string }[]>`
      SELECT row_to_json(r)::text AS j FROM "businesses" r WHERE r."id" = ${id}`;
    out.push({ table: 'businesses', json: self[0].j });
    return out;
  }

  /** Every ciphertext envelope in a JSON text, decrypted. */
  function decryptedValues(json: string): string[] {
    const values: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'string') {
        if (isCiphertextEnvelope(v)) values.push(decryptField(v));
        else if (v.startsWith('{') || v.startsWith('"')) {
          try {
            walk(JSON.parse(v));
          } catch {
            /* not JSON */
          }
        }
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(json));
    return values;
  }

  const hasGuestPii = (s: string) =>
    s.includes(PHONE_DIGITS) ||
    s.includes(EMAIL) ||
    s.includes(ADDRESS) ||
    s.includes(NAME);

  it('seeds real ciphertext (the scanner would see plaintext otherwise)', async () => {
    const rows = await businessRows(bizId);
    // Only the free-text notes (delivery and booking notes) hold the phone
    // in clear before offboarding; every contact field is sealed.
    expect(
      rows
        .filter((r) => r.json.includes(PHONE_DIGITS))
        .every((r) => /(Call|Ring|Allergy, call) 9876512345/.test(r.json)),
    ).toBe(true);
    expect(rows.flatMap((r) => decryptedValues(r.json)).some(hasGuestPii)).toBe(
      true,
    );
  });

  it('does nothing to a business inside its closing period, or a live one', async () => {
    await prisma.business.update({
      where: { id: bizId },
      data: {
        status: 'deleted',
        closingRequestedAt: new Date(),
        closingRequestedBy: ownerId,
        closingSource: 'owner',
        closingPurgeAfter: new Date(Date.now() + 30 * DAY),
      },
    });
    const due = await offboarding.dueForErase(new Date(), 1000);
    expect(due).not.toContain(bizId);
    expect(due).not.toContain(liveBizId);
    await expect(offboarding.offboard(liveBizId)).rejects.toThrow(
      'OFFBOARD_NOT_DELETED',
    );
  });

  it('a dry run after the closing period counts the business and writes nothing', async () => {
    const later = new Date(Date.now() + 31 * DAY);
    const r = await offboarding.sweep(later, {
      ...DEFAULT_SWEEP_OPTIONS,
      dryRun: true,
    });
    expect(r.detail?.eraseDue).toBeGreaterThanOrEqual(1);
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: bizId },
    });
    expect(row.piiErasedAt).toBeNull();
  });

  it('after the closing period: erases every guest copy, staff names, devices, access', async () => {
    const later = new Date(Date.now() + 31 * DAY);
    const r = await offboarding.sweep(later, DEFAULT_SWEEP_OPTIONS);
    expect(r.detail?.erased).toBeGreaterThanOrEqual(1);
    expect(r.detail?.eraseFailed).toBe(0);

    const row = await prisma.business.findUniqueOrThrow({
      where: { id: bizId },
    });
    expect(row.piiErasedAt).not.toBeNull();
    expect(row.contact).toEqual({});
    expect(Object.keys(row.settings as object)).toEqual(['tax']);
    // Still the seller on its invoices.
    expect(row.businessInfo).toEqual({ gstin: '29ABCDE1234F1Z5' });

    expect(await prisma.device.count({ where: { id: deviceId } })).toBe(0);
    expect(
      await prisma.offlineGrant.count({ where: { businessId: bizId } }),
    ).toBe(0);
    expect(
      await prisma.devicePinUser.count({ where: { businessId: bizId } }),
    ).toBe(0);
    expect(
      await prisma.notificationRecipient.count({
        where: { businessId: bizId },
      }),
    ).toBe(0);
    expect(
      await prisma.teamInvitation.count({ where: { businessId: bizId } }),
    ).toBe(0);
    expect(
      await prisma.managerPin.count({ where: { businessId: bizId } }),
    ).toBe(0);
    expect(
      await prisma.agentConsent.count({ where: { businessId: bizId } }),
    ).toBe(0);
    expect(
      await prisma.businessUser.count({
        where: { businessId: bizId, status: { not: 'removed' } },
      }),
    ).toBe(0);
    expect(
      await prisma.apiKey.count({
        where: { businessId: bizId, revokedAt: null },
      }),
    ).toBe(0);
    const orders = await prisma.order.findMany({
      where: { businessId: bizId },
    });
    expect(
      orders.every(
        (o) => o.staffName === null || o.staffName === OFFBOARDED_STAFF_NAME,
      ),
    ).toBe(true);

    const audit = await prisma.auditLog.findFirst({
      where: { businessId: bizId, action: 'business.offboarded' },
    });
    expect(audit).not.toBeNull();
    expect(hasGuestPii(JSON.stringify(audit?.details))).toBe(false);
  });

  it('RX-02: clears the supplier contact and bank details, keeps its name and GSTIN', async () => {
    const sup = await prisma.supplier.findFirstOrThrow({
      where: { businessId: bizId, name: SUPPLIER_NAME },
    });
    expect(sup).toMatchObject({
      contactPerson: null,
      phone: null,
      email: null,
      bankDetails: null,
      bankAccountLast4: null,
      taxId: SUPPLIER_GSTIN,
      stateCode: '27',
    });
    const text = (await businessRows(bizId)).map((r) => r.json).join('\n');
    expect(text).not.toContain(SUPPLIER_PHONE.slice(3));
    expect(text).not.toContain(SUPPLIER_EMAIL);
    expect(text).not.toContain(SUPPLIER_ACCOUNT);
  });

  it('scanner: no plaintext phone or email, no decryptable guest PII but the Rule 46 invoice', async () => {
    const rows = await businessRows(bizId);
    expect(rows.length).toBeGreaterThan(10);

    const plaintext = rows.filter(
      (r) =>
        r.json.includes(PHONE_DIGITS) ||
        r.json.includes(EMAIL) ||
        r.json.includes(NAME),
    );
    expect(plaintext.map((r) => r.table)).toEqual([]);

    // The ₹65,000 B2C invoice keeps its buyer's name (plaintext, as on every
    // order) and its sealed address, on the order and its payment. Nothing
    // else decrypts to guest data, and no phone or email decrypts anywhere.
    const leaks: string[] = [];
    for (const r of rows) {
      for (const v of decryptedValues(r.json)) {
        if (v.includes(PHONE_DIGITS) || v.includes(EMAIL) || v.includes(NAME)) {
          leaks.push(`${r.table}: contact`);
        } else if (v.includes(ADDRESS)) {
          const statutory =
            (r.table === 'orders' && r.json.includes(largeOrderId)) ||
            (r.table === 'payments' && r.json.includes(largeOrderId));
          if (!statutory) leaks.push(`${r.table}: address`);
        }
      }
    }
    expect(leaks).toEqual([]);

    const large = await prisma.order.findUniqueOrThrow({
      where: { id: largeOrderId },
    });
    const info = large.customerInfo as Record<string, unknown>;
    expect(info.name).toBe(BIG_NAME);
    expect(info).not.toHaveProperty('phone');
    expect(info).not.toHaveProperty('email');
    expect(info).not.toHaveProperty('phoneIndex');
    expect(decryptField(info.address as string)).toContain(ADDRESS);
  });

  it('keeps what GST law needs: the B2B buyer and the seller registration', async () => {
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: b2bOrderId },
    });
    const info = order.customerInfo as Record<string, unknown>;
    expect(info.name).toBe(B2B_NAME);
    expect(info).not.toHaveProperty('phone');
    const buyer = await prisma.customer.findUniqueOrThrow({
      where: { id: b2bCustomerId },
    });
    expect(buyer.status).toBe('erased');
    expect(decryptField(buyer.taxId!)).toBe(B2B_GSTIN);
    const row = await prisma.business.findUniqueOrThrow({
      where: { id: bizId },
    });
    expect(row.settings).toEqual({
      tax: {
        registrationNumber: '29ABCDE1234F1Z5',
        legalName: `Offboard ${run} LLP`,
      },
    });
  });

  it('invoices still render, with totals, tax and invoice numbers unchanged', async () => {
    const pdf = new PdfService();
    for (const id of [smallOrderId, largeOrderId]) {
      const order = await prisma.order.findUniqueOrThrow({
        where: { id },
        include: { orderItems: true, payments: true, business: true },
      });
      const data = buildInvoicePdfData(order);
      expect(data.invoiceNumber).toMatch(/^INV-/);
      expect(data.gstin).toBe('29ABCDE1234F1Z5');
      expect(data.customerPhone).toBeUndefined();
      expect(data.total).toBe(id === largeOrderId ? 65_000 : 800);
      expect(data.taxBreakdown).toEqual([
        { name: 'GST', amount: (id === largeOrderId ? 65_000 : 800) * 0.05 },
      ]);
      expect(data.customerName).toBe(
        id === largeOrderId ? BIG_NAME : 'Erased customer',
      );
      const buf = await pdf.generateInvoice(data);
      expect(buf.length).toBeGreaterThan(1000);
    }
  });

  it('is idempotent and leaves the live business untouched', async () => {
    const later = new Date(Date.now() + 32 * DAY);
    const due = await offboarding.dueForErase(later, 1000);
    expect(due).not.toContain(bizId);

    const live = await prisma.customer.findUniqueOrThrow({
      where: { id: liveCustomerId },
    });
    expect(live.status).toBe('active');
    expect(decryptField(live.phone)).toBe(PHONE);
    const liveRows = await businessRows(liveBizId);
    expect(
      liveRows
        .flatMap((r) => decryptedValues(r.json))
        .some((v) => v.includes(PHONE_DIGITS)),
    ).toBe(true);
  });

  it('the final purge waits while audit rows are inside their term', async () => {
    const far = new Date(Date.now() + 9 * 365 * DAY);
    await expect(offboarding.purge(bizId, new Date())).resolves.toBe(false);
    expect(await offboarding.dueForPurge(far, 1000)).toContain(bizId);
    expect(await prisma.business.count({ where: { id: bizId } })).toBe(1);
  });
});
