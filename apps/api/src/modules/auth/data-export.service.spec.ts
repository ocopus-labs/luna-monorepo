import { HttpException } from '@nestjs/common';
import { RETENTION, SUBPROCESSORS } from '@ocopus/domain';
import { createHash } from 'crypto';
import { decryptField, encryptField } from 'src/lib/crypto';
import { readZip } from 'src/lib/privacy';
import { DataExportService } from './data-export.service';

/**
 * Staff export v2 (compliance PR-4): async ZIP of JSON + CSV, an emailed
 * link that expires and works only for its owner with its token, every step
 * in the ledger and the platform audit log; IPs truncated; no secrets.
 */

const TEST_ENC_KEY = 'fedcba9876543210'.repeat(4);
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

function makePrisma(
  opts: { pending?: object | null; job?: object | null } = {},
) {
  const many = (rows: unknown[] = []) => jest.fn().mockResolvedValue(rows);
  const prisma: Record<string, any> = {
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'u-1',
        email: 'asha@staff.test',
        name: 'Asha',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      }),
    },
    businessUser: {
      findMany: many([
        {
          id: 'bu-1',
          role: 'manager',
          business: { id: 'r-1', name: 'Chai Point' },
        },
      ]),
    },
    franchiseUser: { findMany: many() },
    teamInvitation: { findMany: many() },
    franchiseInvite: { findMany: many() },
    franchiseAuditLog: { findMany: many() },
    consentRecord: {
      findMany: many([
        {
          consentType: 'notice_ack',
          granted: true,
          version: '2.0',
          ipAddress: '203.0.113.77',
          userAgent: 'Firefox',
          createdAt: new Date('2026-10-17T00:00:00Z'),
        },
      ]),
    },
    agentConsent: {
      findMany: many([
        { businessId: 'r-1', version: '1', providers: ['openrouter'] },
      ]),
    },
    session: {
      findMany: many([
        {
          createdAt: new Date(),
          expiresAt: new Date(),
          ipAddress: '2001:db8:abcd:12::1',
          userAgent: 'Chrome',
        },
      ]),
    },
    device: {
      findMany: many([{ id: 'd-1', name: 'Front till', platform: 'android' }]),
    },
    pushSubscription: {
      findMany: many([
        {
          channel: 'webpush',
          deviceLabel: 'Chrome on Windows',
          platform: 'web',
        },
      ]),
    },
    notificationRecipient: { findMany: many() },
    agentSession: {
      findMany: many([
        {
          id: 's-1',
          businessId: 'r-1',
          title: 'Sales today',
          messages: [
            {
              role: 'user',
              parts: [{ type: 'text', text: 'How were sales?' }],
              createdAt: new Date(),
            },
          ],
        },
      ]),
    },
    staffShift: {
      findMany: many([
        { businessId: 'r-1', status: 'closed', clockInAt: new Date() },
      ]),
    },
    shift: { findMany: many() },
    managerApproval: { findMany: many() },
    apiKey: {
      findMany: many([
        { name: 'Tally sync', scopes: ['orders:read'], businessId: 'r-1' },
      ]),
    },
    subscription: {
      findMany: many([
        {
          businessId: 'r-1',
          status: 'active',
          taxId: encryptField('27ABCDE1234F1Z5'),
          billingLegalName: encryptField('Asha Foods'),
          plan: { name: 'Growth' },
        },
      ]),
    },
    platformInvoice: {
      findMany: many([
        {
          businessId: 'r-1',
          number: 'LUNA/2627/1',
          totalPaise: 69900,
          buyer: { gstin: encryptField('27ABCDE1234F1Z5') },
        },
      ]),
    },
    order: { findMany: many([{ id: 'o-1', orderNumber: 'ORD-1' }]) },
    payment: { findMany: many() },
    auditLog: {
      findMany: many([{ action: 'order.create', resource: 'order' }]),
    },
    loyaltyAccount: { findMany: many() },
    staffCommission: {
      findMany: many([
        { businessId: 'r-1', amount: '40.00', itemName: 'Facial' },
      ]),
    },
    leaveRequest: {
      findMany: many([{ businessId: 'r-1', type: 'sick', reason: 'Fever' }]),
    },
    overtimeLog: { findMany: many() },
    staffFavorite: { findMany: many() },
    dataExportJob: {
      findFirst: jest.fn().mockResolvedValue(opts.pending ?? null),
      create: jest.fn().mockResolvedValue({
        id: 'job-1',
        status: 'queued',
        createdAt: new Date(),
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'job-1', userId: 'u-1', requestId: 'dsr-1' }),
      findMany: many(),
    },
    dataSubjectRequest: {
      create: jest
        .fn()
        .mockResolvedValue({ id: 'dsr-1', reference: 'DSR-20261018-0001' }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({ id: 'dsr-1' }),
    },
    platformAuditLog: {
      create: jest.fn().mockResolvedValue({}),
      findMany: many([
        { action: 'user.deletion_requested', targetType: 'user' },
      ]),
    },
  };
  if (opts.job !== undefined) {
    prisma.dataExportJob.findFirst = jest.fn().mockResolvedValue(opts.job);
  }
  prisma.$transaction = jest.fn((cb: (t: unknown) => unknown) => cb(prisma));
  return prisma;
}

function makeService(prisma = makePrisma()) {
  const mail = {
    sendBillingNotice: jest
      .fn()
      .mockResolvedValue({ success: true, suppressed: true }),
  };
  const service = new DataExportService(prisma as never, mail as never);
  return { service, prisma, mail };
}

describe('DataExportService (staff export v2, compliance PR-4)', () => {
  const saved = process.env.FIELD_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = saved;
  });

  describe('the document', () => {
    it('covers consents, assistant consents, sessions, devices, push labels, AI conversations, shifts, API keys, billing and sharedWith', async () => {
      const { service } = makeService();
      const doc = await service.generateExport('u-1');
      expect(doc).toEqual(
        expect.objectContaining({
          consents: [
            expect.objectContaining({
              consentType: 'notice_ack',
              ipAddress: '203.0.113.0/24',
            }),
          ],
          assistantConsents: [expect.objectContaining({ version: '1' })],
          sessions: [
            expect.objectContaining({ ipAddress: '2001:db8:abcd::/48' }),
          ],
          devices: [expect.objectContaining({ name: 'Front till' })],
          pushSubscriptions: [
            expect.objectContaining({ deviceLabel: 'Chrome on Windows' }),
          ],
          shifts: [expect.objectContaining({ status: 'closed' })],
          apiKeys: [
            // wire names: the file keeps the old key beside the new one (FND-1/FND-2)
            {
              name: 'Tally sync',
              scopes: ['orders:read'],
              businessId: 'r-1',
              restaurantId: 'r-1',
            },
          ],
          leave: [expect.objectContaining({ type: 'sick' })],
          commissions: [expect.objectContaining({ amount: '40.00' })],
          platformActions: expect.objectContaining({ count: 1 }),
        }),
      );
      const convo = (doc.assistantConversations as any[])[0];
      expect(convo.messages[0].parts).toEqual([
        { type: 'text', text: 'How were sales?' },
      ]);
      // Billing identity and our invoices' buyer block, opened.
      expect((doc.billing as any[])[0]).toMatchObject({
        plan: 'Growth',
        gstin: '27ABCDE1234F1Z5',
        legalName: 'Asha Foods',
      });
      expect((doc.invoices as any[])[0].buyer).toEqual({
        gstin: '27ABCDE1234F1Z5',
      });
      // DPDP s.11(1)(b): who we share account data with, from the registry.
      const shared = doc.sharedWith as { name: string }[];
      const ours = SUBPROCESSORS.filter(
        (p) => p.engagement === 'ours' && p.status !== 'standby',
      );
      expect(shared.map((s) => s.name)).toEqual(ours.map((p) => p.name));
      // No ciphertext reaches the export.
      expect(JSON.stringify(doc)).not.toMatch(/"v1:[^"]+:[^"]+:/);
    });

    it('says where product analytics live and under which id, without calling PostHog (PostHog plan PR 6)', async () => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      const { service } = makeService();
      const doc = await service.generateExport('u-1');
      expect(doc.analytics).toEqual({
        provider: 'PostHog Inc. (PostHog Cloud EU)',
        region: 'European Union (Frankfurt)',
        pseudonymousId: 'u-1',
        collectedWhen: expect.stringContaining('"consents"') as unknown,
        data: SUBPROCESSORS.find((p) => p.id === 'posthog')?.data,
        retention: {
          eventsDays: RETENTION.productAnalyticsEventDays,
          recordingsDays: RETENTION.sessionRecordingDays,
        },
        note: expect.stringContaining('never with your name') as unknown,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
      // An object, not a list: no CSV for it, it's in account-data.json.
      expect(
        service.entries(doc).some((e) => e.name === 'csv/analytics.csv'),
      ).toBe(false);
    });

    it('never selects secrets: tokens, key hashes or prefixes, push endpoints or keys, device public keys', async () => {
      const { service, prisma } = makeService();
      await service.generateExport('u-1');
      const selected = (model: string) =>
        Object.keys(prisma[model].findMany.mock.calls[0][0].select);
      expect(selected('session')).not.toContain('token');
      expect(selected('apiKey')).not.toEqual(
        expect.arrayContaining(['keyHash']),
      );
      expect(selected('apiKey')).not.toContain('keyPrefix');
      expect(selected('apiKey')).not.toContain('lastUsedIp');
      for (const k of [
        'endpoint',
        'p256dh',
        'auth',
        'tokenCiphertext',
        'addressHash',
      ]) {
        expect(selected('pushSubscription')).not.toContain(k);
      }
      expect(selected('device')).not.toContain('publicKey');
    });

    it("drops the old loyalty query (it exported the loyalty of customers the user had created, not the user's own)", async () => {
      const { service, prisma } = makeService();
      const doc = await service.generateExport('u-1');
      expect(prisma.loyaltyAccount.findMany).not.toHaveBeenCalled();
      expect(doc).not.toHaveProperty('loyalty');
    });
  });

  describe('requesting', () => {
    it('opens a staff access request in the ledger, queues the job and audits with a truncated IP', async () => {
      const { service, prisma } = makeService();
      const setImmediateSpy = jest
        .spyOn(global, 'setImmediate')
        .mockImplementation((() => 0) as never);
      const res = await service.requestExport('u-1', {
        ipAddress: '198.51.100.23',
        userAgent: 'UA',
      });
      setImmediateSpy.mockRestore();

      expect(res.reused).toBe(false);
      expect(prisma.dataSubjectRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subjectKind: 'staff',
          subjectId: 'u-1',
          kind: 'access',
          channel: 'self_service',
          status: 'in_progress',
        }),
      });
      expect(prisma.dataExportJob.create).toHaveBeenCalledWith({
        data: { userId: 'u-1', requestId: 'dsr-1', status: 'queued' },
      });
      expect(prisma.dataSubjectRequest.update).toHaveBeenCalledWith({
        where: { id: 'dsr-1' },
        data: { auditRef: 'data_export_jobs:job-1' },
      });
      expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'account.data_export_requested',
          ip: '198.51.100.0/24',
        }),
      });
    });

    it('returns the export already being prepared instead of starting another', async () => {
      const pending = { id: 'job-0', status: 'running', createdAt: new Date() };
      const { service, prisma } = makeService(makePrisma({ pending }));
      const res = await service.requestExport('u-1');
      expect(res).toMatchObject({
        reused: true,
        job: { id: 'job-0', status: 'running' },
      });
      expect(prisma.dataExportJob.create).not.toHaveBeenCalled();
    });
  });

  describe('building', () => {
    it('writes a readable ZIP (JSON + CSV), stores it encrypted with a 24 h token, emails the link and closes the ledger row', async () => {
      const { service, prisma, mail } = makeService();
      const now = new Date('2026-10-18T10:00:00Z');
      await service.run('job-1', now);

      expect(prisma.dataExportJob.updateMany).toHaveBeenCalledWith({
        where: { id: 'job-1', status: 'queued' },
        data: { status: 'running' },
      });
      const ready = prisma.dataExportJob.update.mock.calls[0][0].data;
      expect(ready.status).toBe('ready');
      expect(ready.expiresAt).toEqual(new Date('2026-10-19T10:00:00Z'));
      expect(ready.contentEnc).toMatch(/^v1:/);
      const zip = Buffer.from(decryptField(ready.contentEnc), 'base64');
      const files = readZip(zip);
      expect([...files.keys()]).toEqual(
        expect.arrayContaining([
          'account-data.json',
          'README.txt',
          'csv/consents.csv',
          'csv/sharedWith.csv',
        ]),
      );
      const json = JSON.parse(files.get('account-data.json')!.toString('utf8'));
      expect(json.profile.id).toBe('u-1');
      expect(files.get('csv/consents.csv')!.toString('utf8')).toContain(
        '203.0.113.0/24',
      );

      // The emailed link carries the token whose hash is stored; nothing else
      // does. It is in the fragment (never sent to a server), not the query.
      const notice = mail.sendBillingNotice.mock.calls[0][1];
      const url = new URL(notice.actions[0].url);
      expect(url.pathname).toBe('/export-link/job-1');
      expect(url.search).toBe('');
      const token = new URLSearchParams(url.hash.slice(1)).get('token')!;
      expect(token.length).toBeGreaterThan(20);
      expect(sha(token)).toBe(ready.tokenHash);
      expect(JSON.stringify(ready)).not.toContain(token);

      const close = prisma.dataSubjectRequest.updateMany.mock.calls.at(-1)[0];
      expect(close.where).toMatchObject({ id: 'dsr-1' });
      expect(close.data).toMatchObject({
        status: 'completed',
        resolution: 'fulfilled',
        auditRef: 'data_export_jobs:job-1',
      });
    });

    it('a failed build marks the job failed with a code and leaves the ledger request open', async () => {
      const prisma = makePrisma();
      prisma.consentRecord.findMany = jest
        .fn()
        .mockRejectedValue(new Error('boom'));
      const { service, mail } = makeService(prisma);
      await service.run('job-1');
      expect(prisma.dataExportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { status: 'failed', error: 'EXPORT_BUILD_FAILED' },
      });
      expect(mail.sendBillingNotice).not.toHaveBeenCalled();
      expect(prisma.dataSubjectRequest.updateMany).not.toHaveBeenCalled();
    });

    it('does nothing for a job another worker claimed', async () => {
      const prisma = makePrisma();
      prisma.dataExportJob.updateMany = jest
        .fn()
        .mockResolvedValue({ count: 0 });
      const { service } = makeService(prisma);
      await service.run('job-1');
      expect(prisma.dataExportJob.update).not.toHaveBeenCalled();
    });
  });

  describe('downloading (single owner, token, expiry)', () => {
    const token = 'tok-123';
    const zip = Buffer.from('PK-fake');
    const job = (over: object = {}) => ({
      id: 'job-1',
      userId: 'u-1',
      status: 'ready',
      tokenHash: sha(token),
      contentEnc: encryptField(zip.toString('base64')),
      expiresAt: new Date('2026-10-19T10:00:00Z'),
      createdAt: new Date('2026-10-18T10:00:00Z'),
      ...over,
    });
    const now = new Date('2026-10-18T12:00:00Z');

    it('is looked up by id AND the signed-in user: another account gets 404', async () => {
      const { service, prisma } = makeService(makePrisma({ job: null }));
      const err = await rejectionOf(
        service.download('u-2', 'job-1', token, {}, now),
      );
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toMatchObject({
        code: 'DATA_EXPORT_NOT_FOUND',
      });
      expect(prisma.dataExportJob.findFirst).toHaveBeenCalledWith({
        where: { id: 'job-1', userId: 'u-2' },
      });
    });

    it('a wrong or missing token is the same 404', async () => {
      const { service } = makeService(makePrisma({ job: job() }));
      expect(
        (
          await rejectionOf(service.download('u-1', 'job-1', 'nope', {}, now))
        ).getStatus(),
      ).toBe(404);
      expect(
        (
          await rejectionOf(service.download('u-1', 'job-1', '', {}, now))
        ).getStatus(),
      ).toBe(404);
    });

    it('after expiry it is 410 DATA_EXPORT_EXPIRED', async () => {
      const { service } = makeService(makePrisma({ job: job() }));
      const err = await rejectionOf(
        service.download(
          'u-1',
          'job-1',
          token,
          {},
          new Date('2026-10-19T10:00:01Z'),
        ),
      );
      expect(err.getStatus()).toBe(410);
      expect(err.getResponse()).toMatchObject({ code: 'DATA_EXPORT_EXPIRED' });
    });

    it('while still building it is 409 DATA_EXPORT_NOT_READY', async () => {
      const { service } = makeService(
        makePrisma({ job: job({ status: 'running', contentEnc: null }) }),
      );
      const err = await rejectionOf(
        service.download('u-1', 'job-1', token, {}, now),
      );
      expect(err.getStatus()).toBe(409);
    });

    it('returns the ZIP, stamps the download and audits it', async () => {
      const { service, prisma } = makeService(makePrisma({ job: job() }));
      const file = await service.download(
        'u-1',
        'job-1',
        token,
        { ipAddress: '203.0.113.9' },
        now,
      );
      expect(file.data.equals(zip)).toBe(true);
      expect(file.filename).toBe('luna-account-data-2026-10-18.zip');
      expect(prisma.dataExportJob.update).toHaveBeenCalledWith({
        where: { id: 'job-1' },
        data: { downloadedAt: now },
      });
      expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'account.data_export_downloaded',
          ip: '203.0.113.0/24',
        }),
      });
    });
  });

  it('maintenance deletes expired files and the link token', async () => {
    const { service, prisma } = makeService();
    const now = new Date('2026-10-20T00:00:00Z');
    await service.maintain(now);
    expect(prisma.dataExportJob.updateMany.mock.calls[0][0]).toEqual({
      where: {
        OR: [
          { status: 'ready', expiresAt: { lte: now } },
          { status: 'failed', contentEnc: { not: null } },
        ],
      },
      data: { status: 'expired', contentEnc: null, tokenHash: null },
    });
  });

  describe('what stays out (audit findings)', () => {
    it('assistant transcripts keep text and tool names, never tool inputs or outputs', async () => {
      const { transcriptParts } = await import('./data-export.service');
      expect(
        transcriptParts([
          { type: 'text', text: 'Who ordered most?' },
          {
            type: 'tool-list-customers',
            toolName: 'list-customers',
            input: { q: 'a' },
            output: [{ phone: '+919800000000' }],
          },
          {
            type: 'dynamic-tool',
            toolName: 'sales',
            input: {},
            output: { total: 1200 },
          },
          { type: 'step-start' },
        ]),
      ).toEqual([
        { type: 'text', text: 'Who ordered most?' },
        { type: 'tool', tool: 'list-customers', note: 'Business data omitted' },
        { type: 'tool', tool: 'sales', note: 'Business data omitted' },
      ]);
    });

    it('reads transcripts only of businesses the person still works at, and no order or payment amounts', async () => {
      const prisma = makePrisma();
      prisma.businessUser.findMany = jest.fn().mockResolvedValue([
        {
          id: 'bu-1',
          role: 'manager',
          status: 'active',
          business: { id: 'r-1', name: 'A' },
        },
        {
          id: 'bu-2',
          role: 'staff',
          status: 'removed',
          business: { id: 'r-2', name: 'B' },
        },
      ]);
      const { service } = makeService(prisma);
      await service.generateExport('u-1');
      expect(prisma.agentSession.findMany.mock.calls[0][0].where).toMatchObject(
        {
          userId: 'u-1',
          businessId: { in: ['r-1'] },
        },
      );
      expect(prisma.order.findMany.mock.calls[0][0].select).not.toHaveProperty(
        'pricing',
      );
      expect(
        prisma.payment.findMany.mock.calls[0][0].select,
      ).not.toHaveProperty('amount');
    });
  });
});
