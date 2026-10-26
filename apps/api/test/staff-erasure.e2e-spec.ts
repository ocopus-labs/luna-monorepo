// Compliance PR-1 "Stop the leaks", against a REAL database (pos_test).
//
// 1. Staff erasure end to end. The unit spec mocks Prisma, so it could not see
//    that the old erasure wrote `REDACTED-<hash>` into `audit_logs.user_id`, a
//    column with a foreign key to `users`: Postgres refused (23503) and the
//    whole transaction rolled back for anyone with an audit row, while the
//    cron only logged it. This drives a user with audit rows, an order, 2FA,
//    an API key, an assistant conversation, push addresses, a consent record,
//    a personal and a shared device and a Cloudinary avatar through the cron.
// 2. Guest names never land in tenant audit rows (the Prisma extension).
// 3. (PostHog plan PR 6) The erasure writes its `analytics.person_delete`
//    outbox row in its own transaction: there after a commit, absent after a
//    rollback. Nothing here calls PostHog (no poller or processor runs).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/staff-erasure.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  AnonymizationService,
  DELETION_GRACE_PERIOD_DAYS,
} from 'src/modules/auth/anonymization.service';
import { DataRetentionService } from 'src/modules/auth/data-retention.service';
import type { CloudinaryService } from 'src/lib/common/upload';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const DAY = 24 * 60 * 60 * 1000;

/** The PostHog person-delete outbox row(s) of one user (any state). */
const personDeleteRow = (userId: string) => ({
  type: 'analytics.person_delete',
  payload: { path: ['distinctId'], equals: userId },
});

d('compliance PR-1 on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const staffId = randomUUID();
  const otherId = randomUUID();
  const rollbackId = randomUUID();
  const businessId = randomUUID();
  const personalDeviceId = randomUUID();
  const sharedDeviceId = randomUUID();
  const sessionId = randomUUID();
  const messageId = randomUUID();
  const orderId = randomUUID();
  const tableId = randomUUID();
  const supplierId = randomUUID();
  const billId = randomUUID();
  const returnId = randomUUID();
  const vendorPaymentId = randomUUID();
  // RX-34: a brand the business belongs to, the staff member an area
  // manager there, and a pending HQ invite to their address.
  const franchiseId = randomUUID();
  const avatarUrl = `https://res.cloudinary.com/luna-test/image/upload/v1700000000/avatars/staff-${run}.jpg`;

  const destroyed: string[] = [];
  let failDestroy = false;
  const cloudinary = {
    cloudName: () => 'luna-test',
    isAvailable: () => true,
    destroyImage: (publicId: string) => {
      if (failDestroy) return Promise.reject(new Error('cloudinary down'));
      destroyed.push(publicId);
      return Promise.resolve();
    },
  } as unknown as CloudinaryService;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const longAgo = new Date(
      Date.now() - (DELETION_GRACE_PERIOD_DAYS + 1) * DAY,
    );
    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `owner-${run}@example.test`, name: 'Owner' },
        {
          id: staffId,
          email: `staff-${run}@example.test`,
          name: 'Asha Staff',
          image: avatarUrl,
          twoFactorEnabled: true,
          deletionRequestedAt: longAgo,
        },
        { id: otherId, email: `other-${run}@example.test`, name: 'Other' },
        {
          id: rollbackId,
          email: `rollback-${run}@example.test`,
          name: 'Rollback',
        },
      ],
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Erasure ${run}`,
        slug: `erasure-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    const member = await prisma.businessUser.create({
      data: { businessId, userId: staffId, role: 'manager' },
    });
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Erasure brand ${run}`,
        slug: `erasure-brand-${run}`,
        ownerId,
      },
    });
    await prisma.business.update({
      where: { id: businessId },
      data: {
        franchiseId,
        franchiseRelation: 'company',
        hqAccess: 'manager',
        franchiseJoinedAt: new Date(),
      },
    });
    const areaManager = await prisma.franchiseUser.create({
      data: { franchiseId, userId: staffId, role: 'area_manager' },
    });
    await prisma.franchiseUserOutlet.create({
      data: { franchiseId, franchiseUserId: areaManager.id, businessId },
    });
    await prisma.franchiseInvite.create({
      data: {
        franchiseId,
        kind: 'member',
        email: `staff-${run}@example.test`,
        role: 'viewer',
        expiresAt: new Date(Date.now() + 7 * DAY),
      },
    });
    await prisma.managerPin.create({
      data: {
        businessId,
        businessUserId: member.id,
        pinHash: 'argon2-hash',
      },
    });
    await prisma.notificationLog.create({
      data: {
        businessId,
        recipientId: staffId,
        type: 'push',
        channel: 'firebase',
        recipient: `legacy-${run}`,
        body: 'Order ready',
      },
    });
    await prisma.auditLog.create({
      data: {
        businessId,
        userId: staffId,
        action: 'order.create',
        resource: 'order',
        resourceId: orderId,
        details: { orderNumber: `E-${run}` },
      },
    });
    await prisma.order.create({
      data: {
        id: orderId,
        orderNumber: `E-${run}`,
        businessId,
        staffId,
        staffName: 'Asha Staff',
        orderType: 'dine_in',
        customerInfo: {},
        items: [],
        pricing: {},
        timestamps: {},
      },
    });
    await prisma.table.create({
      data: {
        id: tableId,
        businessId,
        tableNumber: `T-${run}`,
        displayName: 'T1',
        capacity: 2,
        position: {},
        settings: {},
        currentSession: { staffId, staffName: 'Asha Staff' },
      },
    });
    // RX-05: a purchase bill they entered keeps their id, loses their name.
    await prisma.supplier.create({
      data: {
        id: supplierId,
        businessId,
        name: `Erasure Supplier ${run}`,
        nameKey: `erasure supplier ${run}`,
        createdBy: ownerId,
      },
    });
    await prisma.purchaseBill.create({
      data: {
        id: billId,
        businessId,
        number: 1,
        supplierId,
        supplierInvoiceNo: `E/${run}`,
        supplierInvoiceKey: `E/${run}`.toUpperCase(),
        supplierInvoiceDate: new Date('2026-10-01T00:00:00Z'),
        financialYear: '2026-27',
        dueDate: new Date('2026-10-01T00:00:00Z'),
        status: 'held',
        matchStatus: 'matched',
        createdBy: staffId,
        createdByName: 'Asha Staff',
      },
    });
    // RX-06: so does a purchase return (debit note) they entered.
    await prisma.purchaseReturn.create({
      data: {
        id: returnId,
        businessId,
        supplierId,
        kind: 'stock',
        debitNoteNumber: `INV2627/D${run}`,
        debitNoteFinancialYear: '2026-27',
        debitNoteDate: new Date('2026-10-01T00:00:00Z'),
        reasonCode: 'defective',
        note: 'Torn',
        taxableAmount: 1,
        totalAmount: 1,
        stockValue: 1,
        createdBy: staffId,
        createdByName: 'Asha Staff',
      },
    });
    // RX-07: and a vendor payment they recorded.
    await prisma.vendorPayment.create({
      data: {
        id: vendorPaymentId,
        businessId,
        number: 1,
        supplierId,
        paidOn: new Date('2026-10-01T00:00:00Z'),
        method: 'upi',
        paidFrom: 'bank',
        amount: 1,
        currency: 'INR',
        createdBy: staffId,
        createdByName: 'Asha Staff',
        // RX-07b: and voided by them.
        voidedAt: new Date(),
        voidedBy: staffId,
        voidedByName: 'Asha Staff',
        voidReason: 'Entered twice',
      },
    });
    await prisma.twoFactor.create({
      data: { userId: staffId, secret: 'totp-secret', backupCodes: 'codes' },
    });
    await prisma.apiKey.create({
      data: {
        name: 'Asha laptop',
        keyPrefix: 'pos_k_abcdefgh',
        keyHash: `hash-${run}`,
        userId: staffId,
        businessId,
        lastUsedIp: '203.0.113.0/24',
      },
    });
    await prisma.agentSession.create({
      data: { id: sessionId, businessId, userId: staffId },
    });
    await prisma.agentMessage.create({
      data: {
        id: messageId,
        sessionId,
        role: 'user',
        seq: 1,
        parts: [{ type: 'text', text: 'find 9876543210' }],
      },
    });
    await prisma.agentToolCall.create({
      data: {
        messageId,
        sessionId,
        businessId,
        toolCallId: 'c1',
        toolName: 'find-customer-by-phone',
        state: 'output-available',
        input: { phone: '[redacted]' },
        output: { ok: true },
      },
    });
    await prisma.consentRecord.create({
      data: {
        userId: staffId,
        consentType: 'data_processing',
        granted: true,
        ipAddress: '198.51.100.7',
        userAgent: 'Mozilla/5.0',
      },
    });
    await prisma.device.create({
      data: {
        id: personalDeviceId,
        userId: staffId,
        kind: 'personal',
        name: "Asha's Pixel",
        platform: 'android',
        publicKey: 'pk',
        keyAlgorithm: 'p256',
        registeredBy: staffId,
      },
    });
    await prisma.device.create({
      data: {
        id: sharedDeviceId,
        businessId,
        kind: 'shared',
        mode: 'counter',
        name: 'Counter 1',
        platform: 'windows',
        publicKey: 'pk2',
        keyAlgorithm: 'p256',
        registeredBy: ownerId,
      },
    });
    await prisma.devicePinUser.create({
      data: {
        deviceId: sharedDeviceId,
        userId: staffId,
        businessId,
      },
    });
    await prisma.pushSubscription.create({
      data: {
        userId: staffId,
        channel: 'fcm',
        addressHash: `addr-${run}`,
        tokenCiphertext: 'ct',
        deviceId: personalDeviceId,
        deviceLabel: 'Pixel',
        platform: 'android',
      },
    });
    await prisma.deviceToken.create({
      data: {
        userId: staffId,
        businessId,
        token: `legacy-${run}`,
        platform: 'android',
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    const ids = [ownerId, staffId, otherId, rollbackId];
    for (const id of ids) {
      await prisma.outboxEvent.deleteMany({ where: personDeleteRow(id) });
    }
    // platform_audit_logs is append-only (a trigger refuses deletes): the
    // few PII-free rows this run wrote stay in pos_test.
    await prisma.agentToolCall.deleteMany({
      where: { businessId },
    });
    await prisma.agentSession.deleteMany({
      where: { businessId },
    });
    await prisma.pushSubscription.deleteMany({
      where: { userId: { in: ids } },
    });
    await prisma.deviceToken.deleteMany({
      where: { businessId },
    });
    await prisma.notificationLog.deleteMany({
      where: { businessId },
    });
    await prisma.managerPin.deleteMany({ where: { businessId } });
    await prisma.devicePinUser.deleteMany({
      where: { businessId },
    });
    await prisma.device.deleteMany({
      where: { id: { in: [personalDeviceId, sharedDeviceId] } },
    });
    await prisma.consentRecord.deleteMany({ where: { userId: { in: ids } } });
    await prisma.apiKey.deleteMany({ where: { businessId } });
    await prisma.twoFactor.deleteMany({ where: { userId: { in: ids } } });
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.order.deleteMany({ where: { businessId } });
    await prisma.table.deleteMany({ where: { businessId } });
    await prisma.purchaseReturn.deleteMany({ where: { businessId } });
    await prisma.vendorPayment.deleteMany({ where: { businessId } });
    await prisma.purchaseBill.deleteMany({ where: { businessId } });
    await prisma.supplier.deleteMany({ where: { businessId } });
    await prisma.businessUser.deleteMany({
      where: { businessId },
    });
    // Invites, memberships and area scopes go with the brand (cascade).
    await prisma.business.updateMany({
      where: { id: businessId },
      data: {
        franchiseId: null,
        franchiseRelation: null,
        hqAccess: null,
        franchiseJoinedAt: null,
      },
    });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.business.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });

  it('the retention cron erases a user with audit rows end to end, and commits', async () => {
    const anonymization = new AnonymizationService(prisma, cloudinary);
    const retention = new DataRetentionService(prisma, anonymization);

    const res = await retention.executeRetentionPolicies();
    // Counts are global (other junk in pos_test may be due too); this
    // user's own row is checked below.
    expect(res.erasure.anonymized).toBeGreaterThanOrEqual(1);

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: staffId },
    });
    expect(user.name).toBe('Deleted User');
    expect(user.email).toMatch(/^deleted-[0-9a-f]+@redacted\.local$/);
    expect(user.image).toBeNull();
    expect(user.twoFactorEnabled).toBe(false);
    expect(user.anonymizedAt).toBeInstanceOf(Date);
    expect(user.deletionFailure).toBeNull();

    // Audit rows keep their action and now point at the tombstone.
    const audit = await prisma.auditLog.findMany({
      where: { businessId },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: staffId, action: 'order.create' });

    expect(await prisma.twoFactor.count({ where: { userId: staffId } })).toBe(
      0,
    );
    expect(
      await prisma.pushSubscription.count({ where: { userId: staffId } }),
    ).toBe(0);
    expect(await prisma.deviceToken.count({ where: { userId: staffId } })).toBe(
      0,
    );
    const key = await prisma.apiKey.findFirstOrThrow({
      where: { businessId },
    });
    expect(key).toMatchObject({ isActive: false, lastUsedIp: null });
    expect(key.revokedAt).toBeInstanceOf(Date);

    expect(
      await prisma.agentSession.count({ where: { userId: staffId } }),
    ).toBe(0);
    const call = await prisma.agentToolCall.findFirstOrThrow({
      where: { businessId },
    });
    expect(call).toMatchObject({
      toolName: 'find-customer-by-phone',
      input: null,
      output: null,
      sessionId: null,
    });

    const consent = await prisma.consentRecord.findFirstOrThrow({
      where: { userId: staffId },
    });
    expect(consent).toMatchObject({
      granted: true,
      ipAddress: null,
      userAgent: null,
    });

    const personal = await prisma.device.findUniqueOrThrow({
      where: { id: personalDeviceId },
    });
    // Still linked to the tombstone (devices_owner_check needs an owner).
    expect(personal.userId).toBe(staffId);
    expect(personal.name).toBe('Personal device');
    expect(personal.revokedAt).toBeInstanceOf(Date);
    const shared = await prisma.device.findUniqueOrThrow({
      where: { id: sharedDeviceId },
    });
    expect(shared.revokedAt).toBeNull();
    expect(
      await prisma.devicePinUser.count({ where: { userId: staffId } }),
    ).toBe(0);

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
    });
    expect(order.staffName).toBe('Deleted User');
    expect(order.staffId).toBe(staffId);
    const table = await prisma.table.findUniqueOrThrow({
      where: { id: tableId },
    });
    expect(table.currentSession).toMatchObject({ staffName: 'Deleted User' });
    const bill = await prisma.purchaseBill.findUniqueOrThrow({
      where: { id: billId },
    });
    expect([bill.createdBy, bill.createdByName]).toEqual([
      staffId,
      'Deleted User',
    ]);
    const ret = await prisma.purchaseReturn.findUniqueOrThrow({
      where: { id: returnId },
    });
    expect([ret.createdBy, ret.createdByName]).toEqual([
      staffId,
      'Deleted User',
    ]);
    const vp = await prisma.vendorPayment.findUniqueOrThrow({
      where: { id: vendorPaymentId },
    });
    expect([vp.createdBy, vp.createdByName]).toEqual([staffId, 'Deleted User']);
    expect([vp.voidedBy, vp.voidedByName]).toEqual([staffId, 'Deleted User']);

    expect(destroyed).toEqual([`avatars/staff-${run}`]);

    // The membership ends and the manager PIN can't approve any more.
    const membership = await prisma.businessUser.findFirstOrThrow({
      where: { businessId, userId: staffId },
    });
    expect(membership.status).toBe('removed');
    expect(membership.deactivatedAt).toBeInstanceOf(Date);
    expect(await prisma.managerPin.count({ where: { businessId } })).toBe(0);
    // The legacy push log no longer holds the device token.
    const log = await prisma.notificationLog.findFirstOrThrow({
      where: { businessId, recipientId: staffId },
    });
    expect(log.recipient).toBe('[erased]');

    // RX-34: the franchise membership ends, its area scope goes, and the
    // pending HQ invite to their address is revoked and no longer names them.
    const fu = await prisma.franchiseUser.findFirstOrThrow({
      where: { franchiseId, userId: staffId },
      select: { status: true },
    });
    expect(fu.status).toBe('removed');
    expect(
      await prisma.franchiseUserOutlet.count({ where: { franchiseId } }),
    ).toBe(0);
    const invite = await prisma.franchiseInvite.findFirstOrThrow({
      where: { franchiseId },
    });
    expect(invite.status).toBe('revoked');
    expect(invite.email).toMatch(/^deleted-[0-9a-f]+@redacted\.local$/);

    const trail = await prisma.platformAuditLog.findMany({
      where: { targetId: staffId },
      orderBy: { createdAt: 'asc' },
    });
    expect(trail.map((t) => t.action)).toContain('user.anonymized');
    // PII-free: no name or email in the platform row.
    expect(JSON.stringify(trail)).not.toMatch(/Asha|example\.test/);
  });

  it('the committed erasure leaves one PostHog person-delete outbox row; a rolled-back one leaves none (PostHog plan PR 6)', async () => {
    // Written by the erasure in the test above, committed with it.
    const rows = await prisma.outboxEvent.findMany({
      where: personDeleteRow(staffId),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toEqual({ distinctId: staffId });
    expect(rows[0].deadLetteredAt).toBeNull();

    // The same erasure body, rolled back after it ran in full.
    const anonymization = new AnonymizationService(prisma, cloudinary);
    await expect(
      prisma.$transaction(async (tx) => {
        await (
          anonymization as unknown as {
            eraseInTx: (t: typeof tx, id: string) => Promise<unknown>;
          }
        ).eraseInTx(tx, rollbackId);
        expect(
          await tx.outboxEvent.count({ where: personDeleteRow(rollbackId) }),
        ).toBe(1);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');

    expect(
      await prisma.outboxEvent.count({ where: personDeleteRow(rollbackId) }),
    ).toBe(0);
    const untouched = await prisma.user.findUniqueOrThrow({
      where: { id: rollbackId },
    });
    expect(untouched.anonymizedAt).toBeNull();
    expect(untouched.name).toBe('Rollback');
  });

  it('a failing avatar delete is flagged and retried, never only logged', async () => {
    await prisma.user.update({
      where: { id: otherId },
      data: {
        image: `https://res.cloudinary.com/luna-test/image/upload/v1/avatars/other-${run}.png`,
        deletionRequestedAt: new Date(
          Date.now() - (DELETION_GRACE_PERIOD_DAYS + 1) * DAY,
        ),
      },
    });
    const anonymization = new AnonymizationService(prisma, cloudinary);
    const retention = new DataRetentionService(prisma, anonymization);

    failDestroy = true;
    const first = await retention.executeRetentionPolicies();
    expect(first.erasure.avatarsPending).toBeGreaterThanOrEqual(1);
    let other = await prisma.user.findUniqueOrThrow({ where: { id: otherId } });
    expect(other.anonymizedAt).toBeInstanceOf(Date);
    expect(other.deletionFailure).toBe('AVATAR_DELETE_FAILED');
    expect(other.deletionFailedAt).toBeInstanceOf(Date);
    const flagged = await prisma.platformAuditLog.count({
      where: { targetId: otherId, action: 'user.erasure_failed' },
    });
    expect(flagged).toBe(1);

    failDestroy = false;
    await retention.executeRetentionPolicies();
    other = await prisma.user.findUniqueOrThrow({ where: { id: otherId } });
    expect(other.image).toBeNull();
    expect(other.deletionFailure).toBeNull();
    expect(destroyed).toContain(`avatars/other-${run}`);
  });

  it('guest names never land in tenant audit rows', async () => {
    const id = randomUUID();
    await prisma.auditLog.create({
      data: {
        id,
        businessId,
        userId: null,
        action: 'order.create',
        resource: 'order',
        resourceId: null,
        details: {
          orderSource: 'customer_qr',
          customerName: 'Priya Guest',
          customerPhone: '+919876543210',
          itemName: 'Masala Dosa',
          nested: { email: 'priya@example.test', tableName: 'Patio' },
        },
      },
    });
    await prisma.$transaction(async (tx) => {
      await tx.auditLog.createMany({
        data: [
          {
            businessId,
            action: 'order.create',
            resource: 'order',
            details: { customerName: 'In A Transaction' },
          },
        ],
      });
    });
    const rows = await prisma.$queryRaw<{ details: unknown }[]>`
      SELECT "details" FROM "audit_logs"
      WHERE "business_id" = ${businessId} AND "action" = 'order.create'
        AND "user_id" IS NULL`;
    const raw = JSON.stringify(rows);
    expect(raw).not.toMatch(/Priya|9876543210|In A Transaction/);
    const row = await prisma.auditLog.findUniqueOrThrow({ where: { id } });
    expect(row.details).toEqual({
      orderSource: 'customer_qr',
      customerName: '[redacted]',
      customerPhone: '[redacted]',
      itemName: 'Masala Dosa',
      nested: { email: '[redacted]', tableName: 'Patio' },
    });
  });
});
