// Compliance PR-6 tabletop drill, against a REAL database (pos_test). The
// runbook (docs/compliance/incident-runbook.md §8) records a run of this.
//
// A fake incident goes through the whole breach register: logged as a drill,
// every clock filled, the owners' notice previewed and "sent" (a drill never
// emails: rows are recorded `suppressed`), the clocks all done, closed with
// notes, and every step on the platform audit trail without free text.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/incident-drill.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { SecurityIncidentService } from 'src/modules/security-incident';
import type { MailConfigService, MailService } from 'src/modules/mail';
import type { ConfigService } from '@nestjs/config';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const H = 3_600_000;

d('incident tabletop drill (compliance PR-6) on pos_test', () => {
  let prisma: PrismaService;
  let service: SecurityIncidentService;
  const sent: string[] = [];
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const managerId = randomUUID();
  const businessId = randomUUID();
  const adminId = randomUUID();
  let incidentId = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const mail = {
      sendSecurityNotice: (to: string) => {
        sent.push(to);
        return Promise.resolve({ success: true, suppressed: false });
      },
    } as unknown as MailService;
    const mailConfig = {
      supportEmail: 'support@example.in',
      appName: 'Luna',
    } as unknown as MailConfigService;
    const config = {
      get: () => 'security@example.in',
    } as unknown as ConfigService;
    service = new SecurityIncidentService(prisma, mail, mailConfig, config);

    await prisma.user.createMany({
      data: [
        { id: ownerId, email: `drill-owner-${run}@example.test`, name: 'O' },
        { id: managerId, email: `drill-mgr-${run}@example.test`, name: 'M' },
        { id: adminId, email: `drill-admin-${run}@example.test`, name: 'A' },
      ],
    });
    await prisma.restaurant.create({
      data: {
        id: businessId,
        name: `Drill Cafe ${run}`,
        slug: `drill-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    await prisma.businessUser.create({
      data: { restaurantId: businessId, userId: managerId, role: 'manager' },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    // The register is append-only by design (notices RESTRICT); a drill row
    // is removed here only because pos_test is throwaway.
    if (incidentId) {
      await prisma.securityIncidentNotice.deleteMany({
        where: { incidentId },
      });
      await prisma.securityIncident.deleteMany({ where: { id: incidentId } });
    }
    await prisma.businessUser.deleteMany({
      where: { restaurantId: businessId },
    });
    await prisma.restaurant.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, managerId, adminId] } },
    });
    await prisma.$disconnect();
  });

  it('runs a fake breach end to end', async () => {
    const t0 = new Date(Date.now() - 5 * H);
    const actor = { adminId, ipAddress: '127.0.0.1', userAgent: 'drill' };

    // 1. Log it as soon as it is suspected.
    const created = await service.create(
      {
        title: 'DRILL: exposed database backup',
        severity: 'sev1',
        category: 'data_leak',
        lunaRole: 'both',
        detectedAt: t0.toISOString(),
        awareAt: new Date(t0.getTime() + 1 * H).toISOString(),
        affectedBusinessIds: [businessId],
        drill: true,
      },
      actor,
    );
    incidentId = created.id;
    expect(created.reference).toMatch(/^INC-\d{8}-[0-9A-F]{4}$/);
    const running = created.clocks.filter((c) => c.state !== 'not_applicable');
    // Before 13 May 2027 the DPDP Board clocks don't run; CERT-In, the
    // owners and our own users do.
    expect(running.map((c) => c.key).sort()).toEqual([
      'certIn',
      'tenants',
      'users',
    ]);

    // 2. Scope.
    await service.update(
      incidentId,
      {
        summary:
          'A nightly backup was readable from a public URL for about two hours.',
        occurredAt: new Date(t0.getTime() - 2 * H).toISOString(),
        affectedGuestCount: 120,
        affectedUserCount: 2,
        dataCategories: ['guest_contact', 'staff_identity'],
      },
      actor,
    );

    // 3. CERT-In within 6 h of detection, containment.
    await service.update(
      incidentId,
      {
        certInReportedAt: new Date(t0.getTime() + 4 * H).toISOString(),
        certInReference: 'DRILL-CERTIN-0001',
        containedAt: new Date(t0.getTime() + 2 * H).toISOString(),
        status: 'contained',
      },
      actor,
    );

    // 4. The owners' notice: preview, then send (a drill records only).
    const notice = {
      measures:
        'We removed the public link, rotated database credentials and reviewed access logs.',
      recommendedSteps:
        'Warn guests that we will never ask them for payment details by message.',
    };
    const preview = await service.previewTenantNotice(incidentId, notice);
    expect(preview).toMatchObject({ businesses: 1, recipients: 1 });
    expect(preview.subject).toContain(created.reference);
    expect(preview.text).toContain('data processor');
    const res = await service.sendTenantNotice(incidentId, notice, actor);
    expect(res).toMatchObject({ sent: 0, suppressed: 1, failed: 0 });
    expect(sent).toHaveLength(0);
    expect(res.incident.tenantsNotifiedAt).not.toBeNull();
    expect(res.incident.notices[0]).toMatchObject({
      status: 'suppressed',
      error: 'DRILL',
      userId: ownerId,
    });

    // 5. Our own users (fiduciary), then close.
    await service.update(
      incidentId,
      { usersNotifiedAt: new Date(t0.getTime() + 4.5 * H).toISOString() },
      actor,
    );
    await expect(
      service.update(incidentId, { status: 'closed' }, actor),
    ).rejects.toThrow(/closure notes/);
    const closed = await service.update(
      incidentId,
      {
        status: 'closed',
        closureNotes:
          'Root cause: backup bucket created public. Fix: bucket policy check in CI.',
      },
      actor,
    );
    expect(closed.closedAt).not.toBeNull();
    for (const c of closed.clocks) {
      expect(['done', 'not_applicable']).toContain(c.state);
    }

    // 6. Every step audited, no free text on the audit trail.
    const audit = await prisma.platformAuditLog.findMany({
      where: { targetType: 'security_incident', targetId: incidentId },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'security_incident.created',
      'security_incident.updated',
      'security_incident.updated',
      'security_incident.tenants_notified',
      'security_incident.updated',
      'security_incident.updated',
    ]);
    const text = JSON.stringify(audit.map((a) => [a.before, a.after]));
    expect(text).not.toMatch(/backup|Root cause|example\.test/);
  });
});
