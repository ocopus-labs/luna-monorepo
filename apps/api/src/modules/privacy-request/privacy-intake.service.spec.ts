import { HttpException } from '@nestjs/common';
import { openText } from 'src/lib/crypto';
import {
  PRIVACY_REQUESTS_PER_EMAIL_PER_DAY,
  PrivacyIntakeService,
} from './privacy-intake.service';

/**
 * The public request form (compliance PR-4): email-verified with a one-time
 * code, throttled per address (plus the route's IP limits), sealed at rest,
 * and routed to the restaurant it names or to Luna's Grievance Officer once
 * the code is right; the clock starts then.
 */

const TEST_ENC_KEY = '00112233445566778899aabbccddeeff'.repeat(2);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

function make(
  opts: { recent?: number; business?: object | null; owners?: string[] } = {},
) {
  const store: { intake?: any; request?: any } = {};
  const prisma: Record<string, any> = {
    privacyRequestIntake: {
      count: jest.fn().mockResolvedValue(opts.recent ?? 0),
      create: jest.fn(async ({ data }: { data: any }) => {
        store.intake = { ...data, attempts: 0, verifiedAt: null };
        return store.intake;
      }),
      findUnique: jest.fn(async () =>
        store.intake ? { ...store.intake, request: store.request } : null,
      ),
      // The atomic claim of one try (attempts < max, code still live).
      updateMany: jest.fn(async ({ where }: { where: any }) => {
        const i = store.intake;
        const ok =
          i &&
          i.codeHash &&
          i.attempts < where.attempts.lt &&
          i.codeExpiresAt > where.codeExpiresAt.gt;
        if (ok) i.attempts += 1;
        return { count: ok ? 1 : 0 };
      }),
      update: jest.fn(async ({ data }: { data: any }) => {
        if (data.attempts?.increment)
          store.intake.attempts += data.attempts.increment;
        else Object.assign(store.intake, data);
        return store.intake;
      }),
    },
    dataSubjectRequest: {
      create: jest.fn(async ({ data }: { data: any }) => {
        store.request = { ...data };
        return store.request;
      }),
      update: jest.fn(async ({ data }: { data: any }) => {
        Object.assign(store.request, data);
        return store.request;
      }),
    },
    business: {
      findFirst: jest.fn().mockResolvedValue(opts.business ?? null),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  prisma.$transaction = jest.fn((cb: (t: unknown) => unknown) => cb(prisma));
  const mail = {
    sendBillingNotice: jest.fn().mockResolvedValue({ suppressed: true }),
  };
  const config = {
    get: jest.fn((k: string) =>
      k === 'GRIEVANCE_OFFICER_EMAIL' ? 'grievance@luna.test' : undefined,
    ),
  };
  const requests = {
    ownerEmails: jest
      .fn()
      .mockResolvedValue(opts.owners ?? ['owner@chai.test']),
    ownerUrl: jest
      .fn()
      .mockResolvedValue(
        'https://app.test/restaurant/chai-point/settings/privacy-requests?request=x',
      ),
  };
  const service = new PrivacyIntakeService(
    prisma as never,
    mail as never,
    config as never,
    requests as never,
  );
  /** The 6-digit code from the email the form sent. */
  const sentCode = () => {
    const notice = mail.sendBillingNotice.mock.calls[0][1];
    // The subject stays neutral (it is logged with MAIL_DELIVERY=off).
    expect(notice.subject).not.toMatch(/\d{6}/);
    return /(\d{6})/.exec(notice.paragraphs.join(' '))![1];
  };
  return { service, prisma, mail, requests, store, sentCode };
}

const FORM = {
  email: 'Meera@Example.test',
  name: 'Meera',
  kind: 'erasure' as const,
  message: 'Please erase what you hold about me.',
  // wire name: the public form's field (CreatePrivacyRequestDto)
  restaurant: 'chai-point',
};

describe('PrivacyIntakeService', () => {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
  };
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.BLIND_INDEX_KEY = TEST_INDEX_KEY;
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  describe('submit', () => {
    it('opens nothing yet: a pending request with no clock, the details sealed, a code emailed', async () => {
      const { service, store, mail, sentCode } = make();
      const now = new Date('2027-01-01T10:00:00Z');
      const res = await service.submit(FORM, now);

      expect(res.codeExpiresAt).toEqual(new Date('2027-01-01T10:30:00Z'));
      expect(store.request).toMatchObject({
        status: 'pending_verification',
        subjectKind: 'unknown',
        channel: 'web_form',
        kind: 'erasure',
        regime: 'dpdp',
        receivedAt: null,
        dueAt: null,
      });
      // Sealed at rest: nothing readable about the person in either row.
      const rows = JSON.stringify([store.request, store.intake]);
      expect(rows).not.toMatch(/meera|erase what|chai-point/i);
      expect(openText(store.intake.emailEnc)).toBe('meera@example.test');
      expect(openText(store.intake.restaurantHintEnc)).toBe('chai-point');
      expect(store.intake.codeHash).toMatch(/^[0-9a-f]{64}$/);
      expect(store.intake.codeHash).not.toContain(sentCode());
      expect(mail.sendBillingNotice.mock.calls[0][0]).toBe(
        'meera@example.test',
      );
    });

    it('caps requests per address per day (429 PRIVACY_REQUEST_LIMIT)', async () => {
      const { service, prisma } = make({
        recent: PRIVACY_REQUESTS_PER_EMAIL_PER_DAY,
      });
      const err = await rejectionOf(service.submit(FORM));
      expect(err.getStatus()).toBe(429);
      expect(err.getResponse()).toMatchObject({
        code: 'PRIVACY_REQUEST_LIMIT',
      });
      expect(prisma.dataSubjectRequest.create).not.toHaveBeenCalled();
      // Counted by the address's blind index, never the address itself.
      const where = prisma.privacyRequestIntake.count.mock.calls[0][0].where;
      expect(JSON.stringify(where)).not.toContain('meera');
    });

    it('a filled honeypot answers like a success and stores nothing', async () => {
      const { service, prisma, mail } = make();
      const res = await service.submit({
        ...FORM,
        website: 'http://spam.test',
      });
      expect(res.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(prisma.dataSubjectRequest.create).not.toHaveBeenCalled();
      expect(mail.sendBillingNotice).not.toHaveBeenCalled();
    });

    it('someone in the EU or UK gets the GDPR month', async () => {
      const { service, store } = make();
      await service.submit({ ...FORM, inEuOrUk: true });
      expect(store.request.regime).toBe('gdpr');
    });
  });

  describe('verify', () => {
    it('a wrong code costs a try and says how many are left; at five it is spent (410)', async () => {
      const { service, store } = make();
      await service.submit(FORM);
      const id = store.request.id;
      const first = await rejectionOf(service.verify(id, '000000'));
      expect(first.getStatus()).toBe(400);
      expect(first.getResponse()).toMatchObject({
        code: 'PRIVACY_CODE_INVALID',
        details: { attemptsLeft: 4 },
      });
      for (let i = 0; i < 4; i++)
        await rejectionOf(service.verify(id, '000000'));
      const spent = await rejectionOf(service.verify(id, '000000'));
      expect(spent.getStatus()).toBe(410);
      expect(spent.getResponse()).toMatchObject({
        code: 'PRIVACY_CODE_EXPIRED',
      });
    });

    it('an expired code is 410 even when right', async () => {
      const { service, store, sentCode } = make();
      await service.submit(FORM, new Date('2027-01-01T10:00:00Z'));
      const err = await rejectionOf(
        service.verify(
          store.request.id,
          sentCode(),
          new Date('2027-01-01T10:31:00Z'),
        ),
      );
      expect(err.getStatus()).toBe(410);
    });

    it('the right code starts the clock and routes a named restaurant to its owners', async () => {
      const { service, store, mail, sentCode } = make({
        business: { id: 'b-1', name: 'Chai Point' },
      });
      await service.submit(FORM, new Date('2027-01-01T10:00:00Z'));
      const code = sentCode();
      mail.sendBillingNotice.mockClear();
      const now = new Date('2027-01-01T10:05:00Z');
      const res = await service.verify(store.request.id, code, now);

      expect(res).toMatchObject({
        routedTo: 'restaurant',
        restaurantName: 'Chai Point',
      });
      expect(res.dueAt).toEqual(new Date('2027-04-01T10:05:00Z'));
      expect(store.request).toMatchObject({
        status: 'open',
        receivedAt: now,
        businessId: 'b-1',
        subjectKind: 'guest',
      });
      expect(store.intake).toMatchObject({ verifiedAt: now, codeHash: null });
      const to = mail.sendBillingNotice.mock.calls.map((c) => c[0]);
      // The owners, then a receipt to the person; not the grievance officer.
      expect(to).toEqual(['owner@chai.test', 'meera@example.test']);
      // The owners' email carries the reference and deadline, not the person's details.
      const owners = JSON.stringify(mail.sendBillingNotice.mock.calls[0][1]);
      expect(owners).toContain(res.reference);
      expect(owners).not.toMatch(/meera|erase what/i);
    });

    it('no matching restaurant (or one with no owner to email) goes to the grievance officer', async () => {
      const { service, store, mail, sentCode } = make({ business: null });
      await service.submit({ ...FORM, restaurant: 'Unknown Cafe' });
      const code = sentCode();
      mail.sendBillingNotice.mockClear();
      const res = await service.verify(store.request.id, code);
      expect(res.routedTo).toBe('luna');
      expect(store.request.businessId).toBeNull();
      expect(mail.sendBillingNotice.mock.calls[0][0]).toBe(
        'grievance@luna.test',
      );

      const orphan = make({
        business: { id: 'b-2', name: 'Lost Cafe' },
        owners: [],
      });
      await orphan.service.submit(FORM);
      const c2 = orphan.sentCode();
      orphan.mail.sendBillingNotice.mockClear();
      await orphan.service.verify(orphan.store.request.id, c2);
      expect(orphan.mail.sendBillingNotice.mock.calls[0][0]).toBe(
        'grievance@luna.test',
      );
    });

    it('a request that is not waiting for a code is 404', async () => {
      const { service, store, sentCode } = make();
      await service.submit(FORM);
      const code = sentCode();
      await service.verify(store.request.id, code);
      const again = await rejectionOf(service.verify(store.request.id, code));
      expect(again.getStatus()).toBe(404);
      expect(again.getResponse()).toMatchObject({
        code: 'PRIVACY_REQUEST_NOT_FOUND',
      });
    });
  });

  it('claims each try atomically before comparing, so parallel guesses cannot pass the cap', async () => {
    const { service, store, prisma } = make();
    await service.submit(FORM);
    await rejectionOf(service.verify(store.request.id, '000000'));
    expect(prisma.privacyRequestIntake.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        requestId: store.request.id,
        attempts: { lt: 5 },
        codeHash: { not: null },
      }),
      data: { attempts: { increment: 1 } },
    });
  });
});
