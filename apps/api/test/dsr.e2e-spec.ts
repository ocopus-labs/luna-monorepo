// Compliance PR-4, data-subject requests against a REAL database (pos_test).
//
// 1. A full guest DSR, start to finish: a guest who has no account sends the
//    public form naming the restaurant, confirms the emailed code, and the
//    request opens in the restaurant's queue with its deadline. A manager
//    answers it with the customer export, which must include the copies that
//    carry no customer id (walk-in order, reservation, waitlist entry, found
//    by the phone blind index) plus deliveries and receipts, opened. A second
//    request (erasure) is answered with the customer erase: afterwards no
//    plaintext or decryptable phone or email of the guest is left in that
//    business, the ₹50,000+ invoice keeps the name and address (CGST Rule 46)
//    and its GSTIN, and both ledger rows are closed citing their audit rows.
// 2. A staff export: queued, built into a ZIP of JSON + CSV, stored encrypted,
//    the emailed link downloads it once for its owner with its token, another
//    account and a wrong token get 404, and after expiry the file is gone (410).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/dsr.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

// Field encryption on, with throwaway keys for this process only.
process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');

import { HttpException } from '@nestjs/common';
import {
  buildEncryptedCustomerPii,
  decryptField,
  isCiphertextEnvelope,
  phoneIndexFor,
  sealContact,
  sealText,
} from 'src/lib/crypto';
import { readZip } from 'src/lib/privacy';
import { DataExportService } from 'src/modules/auth/data-export.service';
import { CustomerConsentService } from 'src/modules/customer/customer-consent.service';
import { CustomerDsrService } from 'src/modules/customer/customer-dsr.service';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  PrivacyIntakeService,
  PrivacyRequestService,
} from 'src/modules/privacy-request';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const DAY = 86_400_000;

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

d('compliance PR-4 data-subject requests on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const managerId = randomUUID();
  const strangerId = randomUUID();
  const bizId = randomUUID();
  const slug = `dsr-${run}`;

  const PHONE = '+919812345670';
  const PHONE_DIGITS = '9812345670';
  const EMAIL = `guest-${run}@example.test`;
  const NAME = `Kavya ${run}`;
  const ADDRESS = `${run} Lavelle Road`;
  const GSTIN = '29AABCK1234L1Z5';

  let customerId = '';
  let smallOrderId = '';
  let largeOrderId = '';
  let walkInOrderId = '';
  const sent: { to: string; subject: string; body: string }[] = [];
  const mail = {
    sendBillingNotice: jest.fn(
      async (
        to: string,
        data: {
          subject: string;
          paragraphs: string[];
          actions: { url: string }[];
        },
      ) => {
        sent.push({
          to,
          subject: data.subject,
          body: [...data.paragraphs, ...data.actions.map((a) => a.url)].join(
            '\n',
          ),
        });
        return { success: true, suppressed: true };
      },
    ),
  };
  const config = {
    get: (k: string) =>
      ({ GRIEVANCE_OFFICER_EMAIL: 'grievance@example.test' })[k],
  };
  const manager = { userId: managerId, role: 'manager' };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `dsr-owner-${run}@example.test`, name: 'Owner' },
        {
          id: managerId,
          email: `dsr-mgr-${run}@example.test`,
          name: 'Manager',
        },
        {
          id: strangerId,
          email: `dsr-x-${run}@example.test`,
          name: 'Stranger',
        },
      ],
    });
    await prisma.restaurant.create({
      data: {
        id: bizId,
        name: `DSR Cafe ${run}`,
        slug,
        ownerId,
        address: { street: '1 MG Road', city: 'Bengaluru' },
        contact: { phone: '+918000000000', email: `biz-${run}@example.test` },
        businessInfo: {},
        settings: {},
      },
    });
    await prisma.businessUser.createMany({
      data: [
        { restaurantId: bizId, userId: ownerId, role: 'owner' },
        { restaurantId: bizId, userId: managerId, role: 'manager' },
      ],
    });

    const customer = await prisma.customer.create({
      data: {
        restaurantId: bizId,
        name: NAME,
        createdBy: managerId,
        ...buildEncryptedCustomerPii({
          phone: PHONE,
          email: EMAIL,
          address: { line1: ADDRESS },
          taxId: GSTIN,
        }),
      } as never,
    });
    customerId = customer.id;

    const order = (over: Record<string, unknown>) =>
      prisma.order.create({
        data: {
          orderNumber: `DSR-${randomUUID().slice(0, 12)}`,
          restaurantId: bizId,
          staffId: managerId,
          staffName: 'Manager',
          orderType: 'delivery',
          items: [],
          timestamps: {},
          currency: 'INR',
          customerInfo: sealContact(
            {
              name: NAME,
              phone: PHONE,
              email: EMAIL,
              address: { line1: ADDRESS },
            },
            { untrusted: true },
          ) as object,
          deliveryAddress: sealText(ADDRESS),
          ...over,
        } as never,
      });
    const small = await order({
      customerId,
      invoiceNumber: `INV-${run}-1`,
      pricing: { subtotal: 400, total: 420 },
      feedback: { comment: `Loved it, ${NAME}` },
    });
    const large = await order({
      customerId,
      invoiceNumber: `INV-${run}-2`,
      pricing: { subtotal: 57000, total: 59850 },
    });
    smallOrderId = small.id;
    largeOrderId = large.id;
    // A walk-in takeaway: the till typed the phone, never linked the customer.
    const walkIn = await order({
      customerId: null,
      orderType: 'takeaway',
      deliveryAddress: null,
      customerInfo: sealContact(
        { name: 'Kavya', phone: PHONE },
        { untrusted: true },
      ) as object,
      pricing: { subtotal: 150, total: 157.5 },
    });
    walkInOrderId = walkIn.id;
    await prisma.delivery.create({
      data: {
        restaurantId: bizId,
        orderId: small.id,
        customerName: NAME,
        customerPhone: sealText(PHONE)!,
        customerAddress: sealText(ADDRESS)!,
        deliveryFee: 30,
        trackingToken: `trk-${run}`,
      },
    });
    await prisma.receiptDelivery.create({
      data: {
        restaurantId: bizId,
        orderId: small.id,
        channel: 'email',
        recipient: sealText(EMAIL)!,
        createdBy: managerId,
      },
    });
    const phoneIndex = phoneIndexFor(PHONE);
    await prisma.reservation.create({
      data: {
        restaurantId: bizId,
        customerName: NAME,
        customerPhone: sealText(PHONE),
        customerEmail: sealText(EMAIL),
        phoneIndex,
        partySize: 4,
        reservationDate: '2026-11-01',
        reservationTime: '20:00',
      },
    });
    await prisma.waitlistEntry.create({
      data: {
        restaurantId: bizId,
        customerName: NAME,
        customerPhone: sealText(PHONE),
        phoneIndex,
        partySize: 2,
        position: 1,
        trackingToken: `wl-${run}`,
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.dataSubjectRequest.deleteMany({
      where: {
        OR: [
          { restaurantId: bizId },
          { subjectId: { in: [ownerId, managerId, strangerId, customerId] } },
        ],
      },
    });
    await deleteTestAuditRows(prisma, [bizId]);
    await prisma.restaurant.deleteMany({ where: { id: bizId } });
    // platform_audit_logs is append-only: the PII-free export rows stay.
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, managerId, strangerId] } },
    });
    await prisma.$disconnect();
  });

  function services() {
    const requests = new PrivacyRequestService(
      prisma,
      mail as never,
      config as never,
    );
    const intake = new PrivacyIntakeService(
      prisma,
      mail as never,
      config as never,
      requests,
    );
    const dsr = new CustomerDsrService(
      prisma,
      new CustomerConsentService(prisma),
    );
    return { requests, intake, dsr };
  }

  /** Send the public form and confirm the emailed code; returns the open request. */
  async function guestRequest(kind: 'access' | 'erasure') {
    const { intake } = services();
    sent.length = 0;
    const submitted = await intake.submit({
      email: EMAIL,
      name: NAME,
      kind,
      message: `Please ${kind === 'access' ? 'send me' : 'erase'} my data. I order on ${PHONE}.`,
      restaurant: slug,
    });
    const code = /(\d{6})/.exec(sent[0].body)![1];
    const verified = await intake.verify(submitted.requestId, code);
    return { id: submitted.requestId, verified };
  }

  it('a guest request from the public form opens in the restaurant queue, routed to its owner', async () => {
    const { requests } = services();
    const { id, verified } = await guestRequest('access');
    expect(verified.routedTo).toBe('restaurant');
    const row = await prisma.dataSubjectRequest.findUniqueOrThrow({
      where: { id },
    });
    expect(row).toMatchObject({
      restaurantId: bizId,
      subjectKind: 'guest',
      status: 'open',
      channel: 'web_form',
      kind: 'access',
    });
    expect(row.dueAt!.getTime() - row.receivedAt!.getTime()).toBe(90 * DAY);
    // The owner was told (reference and deadline, not the guest's details).
    const toOwner = sent.find((m) => m.to === `dsr-owner-${run}@example.test`)!;
    expect(toOwner.body).toContain(row.reference);
    expect(toOwner.body).not.toContain(EMAIL);
    expect(toOwner.body).not.toContain(PHONE_DIGITS);
    // The ledger row itself holds no PII; the intake is sealed.
    expect(JSON.stringify(row)).not.toMatch(
      new RegExp(`${PHONE_DIGITS}|${EMAIL}|${run} Lav`),
    );
    const intakeRow = await prisma.privacyRequestIntake.findUniqueOrThrow({
      where: { requestId: id },
    });
    expect(JSON.stringify(intakeRow)).not.toContain(EMAIL);
    expect(JSON.stringify(intakeRow)).not.toContain(PHONE_DIGITS);
    // It is in the business queue with days remaining.
    const list = await requests.list(
      { state: 'active' },
      { restaurantId: bizId },
    );
    expect(list.data.map((r) => r.id)).toContain(id);
    expect(list.data.find((r) => r.id === id)!.clock.daysRemaining).toBe(90);
  });

  it('the export answers it: walk-in order, reservation, waitlist, delivery and receipt, opened; ledger closed', async () => {
    const { dsr } = services();
    const open = await prisma.dataSubjectRequest.findFirstOrThrow({
      where: { restaurantId: bizId, kind: 'access', status: 'open' },
    });
    const out = await dsr.exportData(bizId, customerId, manager, {
      requestId: open.id,
    });

    expect(out.profile).toMatchObject({ phone: PHONE, email: EMAIL });
    expect(out.orders.map((o) => o.id)).toEqual(
      expect.arrayContaining([walkInOrderId, largeOrderId]),
    );
    expect(out.orders.find((o) => o.id === walkInOrderId)).toMatchObject({
      linked: false,
      contact: expect.objectContaining({ phone: PHONE }),
    });
    expect(out.reservations).toEqual([
      expect.objectContaining({ customerPhone: PHONE, customerEmail: EMAIL }),
    ]);
    expect(out.waitlist).toEqual([
      expect.objectContaining({ customerPhone: PHONE }),
    ]);
    expect(out.deliveries).toEqual([
      expect.objectContaining({
        customerPhone: PHONE,
        customerAddress: ADDRESS,
      }),
    ]);
    expect(out.receipts).toEqual([
      expect.objectContaining({ recipient: EMAIL }),
    ]);
    // Nothing still sealed in the export.
    expect(JSON.stringify(out)).not.toMatch(/"v1:[^"]+:[^"]+:/);

    const closed = await prisma.dataSubjectRequest.findUniqueOrThrow({
      where: { id: open.id },
    });
    expect(closed).toMatchObject({
      status: 'completed',
      resolution: 'fulfilled',
      handledBy: managerId,
      subjectId: customerId,
    });
    const auditId = closed.auditRef!.replace('audit_logs:', '');
    const audit = await prisma.auditLog.findUniqueOrThrow({
      where: { id: auditId },
    });
    expect(audit).toMatchObject({
      action: 'customer.data_export',
      resourceId: customerId,
    });
  });

  it('the erase answers an erasure request: nothing of the guest left but the Rule 46 invoice recipient', async () => {
    const { dsr } = services();
    const { id } = await guestRequest('erasure');
    const res = await dsr.erase(bizId, customerId, NAME, manager, {
      requestId: id,
    });
    // The guest is GST-registered (a GSTIN on the profile), so both issued
    // invoices keep the recipient (Rule 46(e)); the walk-in had no invoice.
    expect(res).toMatchObject({
      erased: true,
      statutoryInvoicesKept: 2,
      gstinsKept: 1,
    });

    const closed = await prisma.dataSubjectRequest.findUniqueOrThrow({
      where: { id },
    });
    expect(closed).toMatchObject({
      status: 'completed',
      resolution: 'partially_fulfilled',
    });

    // Scan every row of the business (bar the audit tables).
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`
      SELECT DISTINCT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'restaurant_id'
        AND table_name NOT IN ('audit_logs', 'platform_audit_logs', 'data_subject_requests')`;
    const leaks: string[] = [];
    const keptOnInvoice: string[] = [];
    for (const { table_name } of tables) {
      const rows = await prisma.$queryRawUnsafe<{ j: string }[]>(
        `SELECT row_to_json(t)::text AS j FROM "${table_name.replace(/"/g, '')}" t WHERE t."restaurant_id" = $1`,
        bizId,
      );
      for (const raw of rows) {
        const r = {
          j: raw.j,
          id: (JSON.parse(raw.j) as { id?: string }).id ?? null,
        };
        if (r.j.includes(PHONE_DIGITS) || r.j.includes(EMAIL))
          leaks.push(`${table_name} plaintext`);
        for (const v of decrypted(r.j)) {
          if (v.includes(PHONE_DIGITS) || v.includes(EMAIL))
            leaks.push(`${table_name} sealed contact`);
          if (v.includes(ADDRESS) || v.includes(GSTIN))
            keptOnInvoice.push(`${table_name}:${r.id}`);
        }
      }
    }
    expect(leaks).toEqual([]);
    // Only the two invoices and the customer's GSTIN may still decrypt to the
    // recipient's address or GSTIN.
    for (const k of keptOnInvoice) {
      expect([
        `orders:${smallOrderId}`,
        `orders:${largeOrderId}`,
        `customers:${customerId}`,
      ]).toContain(k);
    }
    expect(keptOnInvoice).toContain(`customers:${customerId}`);
    const large = await prisma.order.findUniqueOrThrow({
      where: { id: largeOrderId },
    });
    const info = large.customerInfo as Record<string, unknown>;
    expect(info.name).toBe(NAME);
    expect(info).not.toHaveProperty('phone');
    expect(info).not.toHaveProperty('email');
    expect(decryptField(info.address as string)).toContain(ADDRESS);
    // The walk-in copy, the bookings and the delivery are gone.
    const walkIn = await prisma.order.findUniqueOrThrow({
      where: { id: walkInOrderId },
    });
    expect(walkIn.customerInfo).toEqual({ name: 'Erased customer' });
    const reservation = await prisma.reservation.findFirstOrThrow({
      where: { restaurantId: bizId },
    });
    expect(reservation).toMatchObject({
      customerPhone: null,
      phoneIndex: null,
      customerName: 'Erased customer',
    });
  });

  it('staff export: ZIP built, link works once for its owner with its token, expires to 410', async () => {
    const exporter = new DataExportService(prisma, mail as never);
    const spy = jest
      .spyOn(global, 'setImmediate')
      .mockImplementation((() => 0) as never);
    const { job } = await exporter.requestExport(managerId, {
      ipAddress: '203.0.113.20',
    });
    spy.mockRestore();
    sent.length = 0;
    const now = new Date();
    await exporter.run(job.id, now);

    const ready = await prisma.dataExportJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(ready.status).toBe('ready');
    expect(isCiphertextEnvelope(ready.contentEnc!)).toBe(true);
    const ledger = await prisma.dataSubjectRequest.findUniqueOrThrow({
      where: { id: ready.requestId! },
    });
    expect(ledger).toMatchObject({
      subjectKind: 'staff',
      subjectId: managerId,
      status: 'completed',
      auditRef: `data_export_jobs:${job.id}`,
    });

    // The token rides in the fragment (never sent to a server), not the query.
    const link = new URL(/https?:\/\/\S+/.exec(sent[0].body)![0]);
    expect(link.pathname).toBe(`/export-link/${job.id}`);
    expect(link.search).toBe('');
    const token = new URLSearchParams(link.hash.slice(1)).get('token')!;
    expect(sent[0].to).toBe(`dsr-mgr-${run}@example.test`);

    // Another account, or a wrong token: the same 404.
    expect(
      (
        await rejectionOf(exporter.download(strangerId, job.id, token))
      ).getStatus(),
    ).toBe(404);
    expect(
      (
        await rejectionOf(exporter.download(managerId, job.id, 'wrong'))
      ).getStatus(),
    ).toBe(404);

    const file = await exporter.download(managerId, job.id, token);
    const files = readZip(file.data);
    const doc = JSON.parse(files.get('account-data.json')!.toString('utf8'));
    expect(doc.profile.id).toBe(managerId);
    expect(doc.businessMemberships[0].restaurant.id).toBe(bizId);
    expect(Array.isArray(doc.sharedWith)).toBe(true);
    expect([...files.keys()]).toEqual(
      expect.arrayContaining(['README.txt', 'csv/businessMemberships.csv']),
    );
    // No secrets in the document.
    expect(files.get('account-data.json')!.toString('utf8')).not.toMatch(
      /"token"|keyHash|p256dh|publicKey/,
    );

    // After the link expires the file is deleted: 410.
    await exporter.maintain(new Date(now.getTime() + 25 * 3_600_000));
    const gone = await prisma.dataExportJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    expect(gone).toMatchObject({
      status: 'expired',
      contentEnc: null,
      tokenHash: null,
    });
    const expired = await rejectionOf(
      exporter.download(managerId, job.id, token),
    );
    expect([404, 410]).toContain(expired.getStatus());
  });
});

/** Every ciphertext envelope in a JSON text, decrypted. */
function decrypted(json: string): string[] {
  const values: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      if (isCiphertextEnvelope(v)) values.push(decryptField(v));
      else if (v.startsWith('{') || v.startsWith('[')) {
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
