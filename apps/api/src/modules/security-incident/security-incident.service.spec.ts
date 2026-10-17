/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- hand-built Prisma and mail mocks are untyped */
import { BadRequestException } from '@nestjs/common';
import { SecurityIncidentService } from './security-incident.service';

/**
 * Breach register (compliance PR-6): clocks on every read, owner notices
 * logged per owner without an address, drills and MAIL_DELIVERY=off never
 * send, retries skip owners already told.
 */

const NOW = new Date('2026-10-17T06:00:00.000Z');

function incident(over: Record<string, unknown> = {}) {
  return {
    id: 'inc-1',
    reference: 'INC-20261017-ABCD',
    title: 'Leaked backup',
    severity: 'sev1',
    status: 'open',
    category: 'data_leak',
    lunaRole: 'processor',
    personalData: true,
    summary: 'A database backup was readable for 2 hours.',
    occurredAt: null,
    detectedAt: new Date('2026-10-17T03:00:00.000Z'),
    awareAt: new Date('2026-10-17T04:00:00.000Z'),
    containedAt: null,
    certInReportedAt: null,
    certInReference: null,
    boardIntimatedAt: null,
    boardReportAt: null,
    tenantsNotifiedAt: null,
    usersNotifiedAt: null,
    affectedBusinessIds: ['b1', 'b2'],
    affectedUserCount: null,
    affectedGuestCount: 120,
    dataCategories: ['guest_contact'],
    closedAt: null,
    closureNotes: null,
    drill: false,
    createdBy: 'admin-1',
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function setup(
  opts: {
    incident?: Record<string, unknown>;
    sent?: Array<{ restaurantId: string; userId: string }>;
    mailSuppressed?: boolean;
    mailFails?: string[];
  } = {},
) {
  const row = incident(opts.incident);
  const notices: any[] = [];
  const platformAudit: any[] = [];
  const tx = {
    securityIncident: {
      create: jest.fn<Promise<typeof row>, [any]>(async () => row),
      update: jest.fn<Promise<typeof row>, [any]>(async () => row),
    },
    securityIncidentNotice: {
      createMany: jest.fn(async ({ data }: any) => {
        notices.push(...data);
        return { count: data.length };
      }),
    },
    platformAuditLog: {
      create: jest.fn(async ({ data }: any) => platformAudit.push(data)),
    },
  };
  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => fn(tx)),
    securityIncident: {
      findUnique: jest.fn(async (args: any) =>
        args.include ? { ...row, notices: [] } : row,
      ),
      findMany: jest.fn(async () => [row]),
      count: jest.fn(async () => 1),
    },
    securityIncidentNotice: {
      findMany: jest.fn(async () =>
        (opts.sent ?? []).map((s) => ({ ...s, status: 'sent' })),
      ),
    },
    restaurant: {
      findMany: jest.fn(async ({ where, select }: any) => {
        const all = [
          { id: 'b1', name: 'Cafe One', ownerId: 'u1' },
          { id: 'b2', name: 'Bar Two', ownerId: 'u2' },
          { id: 'b3', name: 'Ghost', ownerId: 'u-erased' },
        ].filter((b) => where.id.in.includes(b.id));
        return select.ownerId ? all : all.map(({ id, name }) => ({ id, name }));
      }),
    },
    businessUser: {
      findMany: jest.fn(async () => [{ restaurantId: 'b1', userId: 'u3' }]),
    },
    user: {
      findMany: jest.fn<Promise<any[]>, [any]>(async () => [
        { id: 'u1', email: 'one@example.test' },
        { id: 'u2', email: 'two@example.test' },
        { id: 'u3', email: 'three@example.test' },
      ]),
    },
  };
  const mail: any = {
    sendSecurityNotice: jest.fn(async (to: string) => {
      if (opts.mailFails?.includes(to)) throw new Error('resend down');
      return { success: true, suppressed: !!opts.mailSuppressed };
    }),
  };
  const mailConfig: any = {
    supportEmail: 'support@example.in',
    appName: 'Luna',
  };
  const config: any = { get: jest.fn(() => 'security@example.in') };
  const service = new SecurityIncidentService(prisma, mail, mailConfig, config);
  return { service, prisma, tx, mail, notices, platformAudit };
}

const actor = { adminId: 'admin-1', ipAddress: '127.0.0.1', userAgent: 'jest' };
const notice = {
  measures: 'We revoked the leaked credentials and rotated keys.',
};

describe('SecurityIncidentService', () => {
  it('lists with clocks: the soonest running clock and how many are overdue', async () => {
    const { service } = setup();
    const res = await service.list({}, NOW);
    expect(res.openCount).toBe(1);
    const [r] = res.data;
    // CERT-In: detected 03:00 + 6 h = 09:00, still due at 06:00.
    expect(r.nextClock).toMatchObject({ key: 'certIn', state: 'due' });
    expect(r.nextClock?.dueAt).toBe('2026-10-17T09:00:00.000Z');
    expect(r.overdueClocks).toBe(0);
    expect(r.affectedBusinessCount).toBe(2);
  });

  it('refuses a confirmation time before detection', async () => {
    const { service } = setup();
    await expect(
      service.create(
        {
          title: 'x incident',
          severity: 'sev2',
          category: 'data_breach',
          lunaRole: 'both',
          detectedAt: '2026-10-17T05:00:00.000Z',
          awareAt: '2026-10-17T04:00:00.000Z',
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('creates with a reference and a PII-free platform audit row', async () => {
    const { service, tx, platformAudit } = setup();
    await service.create(
      {
        title: 'Phished admin',
        severity: 'sev2',
        category: 'identity_theft_phishing',
        lunaRole: 'fiduciary',
        detectedAt: '2026-10-17T03:00:00.000Z',
        awareAt: '2026-10-17T04:00:00.000Z',
        affectedBusinessIds: ['b1'],
      },
      actor,
    );
    const data = tx.securityIncident.create.mock.calls[0][0].data;
    expect(data.reference).toMatch(/^INC-20261017-[0-9A-F]{4}$/);
    expect(data.personalData).toBe(true);
    expect(platformAudit[0]).toMatchObject({
      action: 'security_incident.created',
      targetType: 'security_incident',
    });
    expect(JSON.stringify(platformAudit[0].after)).not.toMatch(/Phished/);
  });

  it('refuses unknown business ids', async () => {
    const { service } = setup();
    await expect(
      service.create(
        {
          title: 'Scope check',
          severity: 'sev3',
          category: 'other',
          lunaRole: 'none',
          detectedAt: '2026-10-17T03:00:00.000Z',
          awareAt: '2026-10-17T03:00:00.000Z',
          affectedBusinessIds: ['b1', 'nope'],
        },
        actor,
      ),
    ).rejects.toThrow(/Unknown business ids: nope/);
  });

  it('closing needs closure notes, and stamps closedAt', async () => {
    const { service, tx } = setup();
    await expect(
      service.update('inc-1', { status: 'closed' }, actor),
    ).rejects.toThrow(/closure notes/);
    await service.update(
      'inc-1',
      { status: 'closed', closureNotes: 'Root cause: public bucket. Fixed.' },
      actor,
    );
    const data = tx.securityIncident.update.mock.calls[0][0].data;
    expect(data.status).toBe('closed');
    expect(data.closedAt).toBeInstanceOf(Date);
  });

  it('emails every owner of every affected business and logs one row each, without addresses', async () => {
    const { service, mail, notices, tx, platformAudit } = setup();
    const res = await service.sendTenantNotice('inc-1', notice, actor);
    expect(mail.sendSecurityNotice).toHaveBeenCalledTimes(3);
    const recipients = mail.sendSecurityNotice.mock.calls.map(
      (c: any[]) => c[0],
    );
    expect(recipients.sort()).toEqual([
      'one@example.test',
      'three@example.test',
      'two@example.test',
    ]);
    const body = mail.sendSecurityNotice.mock.calls[0][1];
    expect(body.subject).toContain('INC-20261017-ABCD');
    expect(body.paragraphs.join(' ')).toContain('data processor');
    expect(body.paragraphs.join(' ')).toContain('security@example.in');
    expect(res).toMatchObject({ sent: 3, failed: 0, skipped: 0 });
    expect(notices).toHaveLength(3);
    expect(JSON.stringify(notices)).not.toMatch(/@example\.test/);
    expect(
      tx.securityIncident.update.mock.calls[0][0].data.tenantsNotifiedAt,
    ).toBeInstanceOf(Date);
    expect(platformAudit[0].after).toMatchObject({ sent: 3, drill: false });
  });

  it('a retry skips owners already told and records failures by code', async () => {
    const { service, mail, notices } = setup({
      sent: [{ restaurantId: 'b1', userId: 'u1' }],
      mailFails: ['two@example.test'],
    });
    const res = await service.sendTenantNotice('inc-1', notice, actor);
    expect(res).toMatchObject({ sent: 1, failed: 1, skipped: 1 });
    expect(mail.sendSecurityNotice).toHaveBeenCalledTimes(2);
    expect(notices.find((n) => n.status === 'failed')).toMatchObject({
      restaurantId: 'b2',
      error: 'MAIL_SEND_FAILED',
    });
  });

  it('a drill never sends; MAIL_DELIVERY=off records suppressed', async () => {
    const drill = setup({ incident: { drill: true } });
    const res = await drill.service.sendTenantNotice('inc-1', notice, actor);
    expect(drill.mail.sendSecurityNotice).not.toHaveBeenCalled();
    expect(res.suppressed).toBe(3);
    expect(drill.notices.every((n) => n.error === 'DRILL')).toBe(true);

    const off = setup({ mailSuppressed: true });
    const res2 = await off.service.sendTenantNotice('inc-1', notice, actor);
    expect(res2).toMatchObject({ sent: 0, suppressed: 3 });
  });

  it('a business with no reachable owner gets a no_recipient row', async () => {
    const { service, notices } = setup({
      incident: { affectedBusinessIds: ['b3'] },
    });
    const res = await service.sendTenantNotice('inc-1', notice, actor);
    expect(res.noRecipient).toBe(1);
    expect(notices[0]).toMatchObject({
      restaurantId: 'b3',
      status: 'no_recipient',
      userId: null,
    });
  });

  it('strips emails and phone numbers from register free text and the notice', async () => {
    const { service, tx, mail } = setup();
    await service.update(
      'inc-1',
      { summary: 'Guest priya@example.com called from 9876543210' },
      actor,
    );
    expect(tx.securityIncident.update.mock.calls[0][0].data.summary).toBe(
      'Guest [email] called from [number]',
    );
    await service.sendTenantNotice(
      'inc-1',
      { measures: 'We called the owner on +91 98765 43210 and rotated keys.' },
      actor,
    );
    const text = mail.sendSecurityNotice.mock.calls[0][1].paragraphs.join(' ');
    expect(text).not.toMatch(/98765/);
  });

  it('never emails erased or admin-deleted accounts', async () => {
    const { service, prisma } = setup();
    await service.previewTenantNotice('inc-1', notice);
    const where = prisma.user.findMany.mock.calls[0][0].where;
    expect(where.anonymizedAt).toBeNull();
    expect(where.NOT).toEqual([
      { email: { endsWith: '@redacted.local' } },
      { email: { endsWith: '@deleted.invalid' } },
    ]);
  });

  it('refuses to notify with no affected businesses', async () => {
    const { service } = setup({ incident: { affectedBusinessIds: [] } });
    await expect(
      service.sendTenantNotice('inc-1', notice, actor),
    ).rejects.toThrow(/affected businesses/);
  });

  it('previews the notice and counts recipients', async () => {
    const { service, mail } = setup({
      sent: [{ restaurantId: 'b2', userId: 'u2' }],
    });
    const p = await service.previewTenantNotice('inc-1', notice);
    expect(p).toMatchObject({ businesses: 2, recipients: 2, alreadySent: 1 });
    expect(p.text).toContain('What we have done');
    expect(mail.sendSecurityNotice).not.toHaveBeenCalled();
  });
});
