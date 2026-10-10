import {
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { CONSENT_NOTICE_VERSION, consentNoticeText } from '@ocopus/domain';
import {
  CustomerConsentService,
  mergedConsentState,
  noticeHash,
} from './customer-consent.service';

/**
 * Marketing consent (customers-brief §10, BE-CUS-06; DPDP §6). The state row
 * is current truth; the event log is the business's proof, so every real
 * change appends exactly one event carrying the notice hash and the actor, a
 * no-op change appends none, and a customer's own unsubscribe can't be undone
 * by an import. Merge keeps the most restrictive state; erase withdraws.
 *
 * `tx` keeps an in-memory consent table so "same state twice" is a real
 * second call against the first call's result, not a re-stubbed mock.
 */

type ConsentRow = {
  restaurantId: string;
  customerId: string;
  channel: string;
  purpose: string;
  state: string;
  source: string;
  noticeVersion: string;
  updatedBy: string | null;
};

const MANAGER = { userId: 'u-m', role: 'manager' };

function makeMocks(
  opts: {
    customer?: Record<string, unknown> | null;
    consents?: ConsentRow[];
  } = {},
) {
  const table: ConsentRow[] = [...(opts.consents ?? [])];
  const keyOf = (w: {
    restaurantId: string;
    customerId: string;
    channel: string;
    purpose: string;
  }) =>
    table.find(
      (r) =>
        r.restaurantId === w.restaurantId &&
        r.customerId === w.customerId &&
        r.channel === w.channel &&
        r.purpose === w.purpose,
    );
  const tx = {
    customerConsent: {
      findUnique: jest.fn(({ where }: any) =>
        Promise.resolve(
          keyOf(where.restaurantId_customerId_channel_purpose) ?? null,
        ),
      ),
      findMany: jest.fn(({ where }: any) =>
        Promise.resolve(
          table.filter(
            (r) =>
              r.restaurantId === where.restaurantId &&
              r.customerId === where.customerId &&
              (where.state === undefined || r.state === where.state),
          ),
        ),
      ),
      upsert: jest.fn(({ where, create, update }: any) => {
        const found = keyOf(where.restaurantId_customerId_channel_purpose);
        if (found) Object.assign(found, update);
        else table.push({ ...create });
        return Promise.resolve({});
      }),
    },
    customerConsentEvent: { create: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Chai Point' }),
    },
    customer: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          opts.customer === undefined
            ? {
                id: 'c-1',
                status: 'active',
                email: 'enc:email',
                emailIndex: 'idx',
              }
            : opts.customer,
        ),
    },
    customerConsent: { findMany: jest.fn().mockResolvedValue([]) },
    customerConsentEvent: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new CustomerConsentService(prisma as any);
  return { service, prisma, tx, table };
}

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

const consentRow = (over: Partial<ConsentRow>): ConsentRow => ({
  restaurantId: 'r-1',
  customerId: 'c-1',
  channel: 'email',
  purpose: 'marketing',
  state: 'granted',
  source: 'staff_in_person',
  noticeVersion: CONSENT_NOTICE_VERSION,
  updatedBy: 'u-x',
  ...over,
});

describe('noticeHash', () => {
  it('is the SHA-256 hex of the exact notice text', () => {
    const text = consentNoticeText('Chai Point');
    expect(noticeHash(text)).toBe(
      createHash('sha256').update(text, 'utf8').digest('hex'),
    );
    expect(noticeHash(text)).not.toBe(noticeHash(`${text} `));
  });
});

describe('mergedConsentState', () => {
  it.each([
    ['granted', 'unsubscribed', 'unsubscribed'],
    ['unsubscribed', 'granted', 'unsubscribed'],
    ['granted', 'withdrawn', 'withdrawn'],
    ['withdrawn', 'unsubscribed', 'unsubscribed'],
    ['granted', 'granted', 'granted'],
    // One-sided rows stand: no row restricts nothing.
    [null, 'granted', 'granted'],
    ['granted', null, 'granted'],
    [null, 'unsubscribed', 'unsubscribed'],
    [null, null, null],
  ] as const)('survivor %s + duplicate %s → %s', (s, d, out) => {
    expect(mergedConsentState(s, d)).toBe(out);
  });
});

describe('CustomerConsentService.record', () => {
  const grant = {
    channel: 'email',
    state: 'granted',
    attestation: true,
  } as const;

  it('sms → 422 CONSENT_CHANNEL_UNAVAILABLE, before any read', async () => {
    const { service, prisma } = makeMocks();
    const err = await rejectionOf(
      service.record(
        'r-1',
        'c-1',
        { ...grant, channel: 'sms' } as any,
        MANAGER,
      ),
    );
    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(err.getResponse()).toMatchObject({
      code: 'CONSENT_CHANNEL_UNAVAILABLE',
    });
    expect(prisma.customer.findFirst).not.toHaveBeenCalled();
  });

  it('grant without attestation → 422 CONSENT_ATTESTATION_REQUIRED, nothing written', async () => {
    const { service, prisma } = makeMocks();
    const err = await rejectionOf(
      service.record(
        'r-1',
        'c-1',
        { channel: 'email', state: 'granted' } as any,
        MANAGER,
      ),
    );
    expect(err.getStatus()).toBe(422);
    expect(err.getResponse()).toMatchObject({
      code: 'CONSENT_ATTESTATION_REQUIRED',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('grant for a customer with no email → 422 CONSENT_EMAIL_REQUIRED', async () => {
    const { service, prisma } = makeMocks({
      customer: { id: 'c-1', status: 'active', email: null },
    });
    const err = await rejectionOf(
      service.record('r-1', 'c-1', grant as any, MANAGER),
    );
    expect(err.getResponse()).toMatchObject({ code: 'CONSENT_EMAIL_REQUIRED' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('erased customer → CUSTOMER_ERASED', async () => {
    const { service } = makeMocks({
      customer: { id: 'c-1', status: 'erased', email: null },
    });
    const err = await rejectionOf(
      service.record('r-1', 'c-1', grant as any, MANAGER),
    );
    expect(err.getResponse()).toMatchObject({ code: 'CUSTOMER_ERASED' });
  });

  it('merged or other-tenant customer → 404, and the lookup is tenant-scoped', async () => {
    const { service, prisma } = makeMocks({ customer: null });
    const err = await rejectionOf(
      service.record('r-1', 'c-1', grant as any, MANAGER),
    );
    expect(err).toBeInstanceOf(NotFoundException);
    expect(prisma.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: 'c-1',
      restaurantId: 'r-1',
    });

    const merged = makeMocks({
      customer: { id: 'c-1', status: 'merged', email: 'x' },
    });
    await expect(
      merged.service.record('r-1', 'c-1', grant as any, MANAGER),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('grant → state row + one event with the notice hash and actor role, inside the transaction', async () => {
    const { service, tx, table } = makeMocks();

    const res = await service.record('r-1', 'c-1', grant as any, MANAGER, {
      ipAddress: '1.2.3.4',
    });

    expect(res.changed).toBe(true);
    expect(table).toEqual([
      expect.objectContaining({
        customerId: 'c-1',
        channel: 'email',
        state: 'granted',
        source: 'staff_in_person',
        updatedBy: 'u-m',
      }),
    ]);
    expect(tx.customerConsentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.customerConsentEvent.create.mock.calls[0][0].data).toMatchObject({
      restaurantId: 'r-1',
      customerId: 'c-1',
      channel: 'email',
      purpose: 'marketing',
      fromState: null,
      toState: 'granted',
      source: 'staff_in_person',
      noticeVersion: CONSENT_NOTICE_VERSION,
      noticeTextHash: noticeHash(consentNoticeText('Chai Point')),
      actorUserId: 'u-m',
      actorRole: 'manager',
    });
    // Audit holds state and channel, never the customer's contact.
    const audit = tx.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({
      action: 'customer.consent_grant',
      resourceId: 'c-1',
      restaurantId: 'r-1',
    });
    expect(audit.details).toEqual({
      channel: 'email',
      state: 'granted',
      source: 'staff_in_person',
    });
  });

  it('the same state twice → no second event and no audit', async () => {
    const { service, tx } = makeMocks();
    await service.record('r-1', 'c-1', grant as any, MANAGER);
    const second = await service.record('r-1', 'c-1', grant as any, MANAGER);

    expect(second.changed).toBe(false);
    expect(tx.customerConsentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.customerConsent.upsert).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
  });

  it('withdraw → state withdrawn + an event with no notice hash', async () => {
    const { service, tx, table } = makeMocks({ consents: [consentRow({})] });

    const res = await service.record(
      'r-1',
      'c-1',
      { channel: 'email', state: 'withdrawn' } as any,
      MANAGER,
    );

    expect(res.changed).toBe(true);
    expect(table[0].state).toBe('withdrawn');
    expect(tx.customerConsentEvent.create.mock.calls[0][0].data).toMatchObject({
      fromState: 'granted',
      toState: 'withdrawn',
      noticeTextHash: null,
    });
    expect(tx.auditLog.create.mock.calls[0][0].data.action).toBe(
      'customer.consent_withdraw',
    );
  });

  it('withdraw with no row → no-op (a legacy customer stays at "no consent")', async () => {
    const { service, tx, table } = makeMocks();
    const res = await service.record(
      'r-1',
      'c-1',
      { channel: 'email', state: 'withdrawn' } as any,
      MANAGER,
    );
    expect(res.changed).toBe(false);
    expect(table).toEqual([]);
    expect(tx.customerConsent.upsert).not.toHaveBeenCalled();
    expect(tx.customerConsentEvent.create).not.toHaveBeenCalled();
  });
});

describe('CustomerConsentService.applyChange', () => {
  const change = {
    restaurantId: 'r-1',
    customerId: 'c-1',
    channel: 'email' as const,
    noticeVersion: CONSENT_NOTICE_VERSION,
    noticeTextHash: 'h',
    actorUserId: null,
    actorRole: null,
  };

  it('unsubscribed → granted from an import → 422 CONSENT_REGRANT_REQUIRES_ATTESTATION', async () => {
    const { service, tx } = makeMocks({
      consents: [
        consentRow({ state: 'unsubscribed', source: 'unsubscribe_link' }),
      ],
    });
    const err = await rejectionOf(
      service.applyChange(tx as any, {
        ...change,
        to: 'granted',
        source: 'import',
      }),
    );
    expect(err.getStatus()).toBe(422);
    expect(err.getResponse()).toMatchObject({
      code: 'CONSENT_REGRANT_REQUIRES_ATTESTATION',
    });
    expect(tx.customerConsent.upsert).not.toHaveBeenCalled();
    expect(tx.customerConsentEvent.create).not.toHaveBeenCalled();
  });

  it('unsubscribed → granted by staff in person (fresh attestation) is allowed', async () => {
    const { service, tx, table } = makeMocks({
      consents: [consentRow({ state: 'unsubscribed' })],
    });
    await expect(
      service.applyChange(tx as any, {
        ...change,
        to: 'granted',
        source: 'staff_in_person',
      }),
    ).resolves.toBe(true);
    expect(table[0].state).toBe('granted');
  });

  it('online checkout grant records source online_checkout and the hash of the shown text', async () => {
    const { service, tx } = makeMocks();
    await service.grantFromCheckout(tx as any, {
      restaurantId: 'r-1',
      customerId: 'c-1',
      noticeText: 'notice',
      ipHash: 'iph',
    });
    expect(tx.customerConsentEvent.create.mock.calls[0][0].data).toMatchObject({
      source: 'online_checkout',
      noticeTextHash: noticeHash('notice'),
      ipHash: 'iph',
      actorUserId: null,
    });
  });
});

describe('CustomerConsentService.withdrawAllForErase', () => {
  it('every granted channel goes withdrawn with source erasure; events kept (appended)', async () => {
    const { service, tx, table } = makeMocks({
      consents: [
        consentRow({ channel: 'email', state: 'granted' }),
        consentRow({ channel: 'sms', state: 'granted' }),
        consentRow({ channel: 'whatsapp', state: 'unsubscribed' }),
      ],
    });

    const n = await service.withdrawAllForErase(
      tx as any,
      'r-1',
      'c-1',
      MANAGER,
    );

    expect(n).toBe(2);
    expect(tx.customerConsent.findMany).toHaveBeenCalledWith({
      where: { restaurantId: 'r-1', customerId: 'c-1', state: 'granted' },
    });
    expect(table.map((r) => [r.channel, r.state, r.source])).toEqual([
      ['email', 'withdrawn', 'erasure'],
      ['sms', 'withdrawn', 'erasure'],
      ['whatsapp', 'unsubscribed', 'staff_in_person'],
    ]);
    expect(tx.customerConsentEvent.create).toHaveBeenCalledTimes(2);
    for (const [arg] of tx.customerConsentEvent.create.mock.calls) {
      expect(arg.data).toMatchObject({
        toState: 'withdrawn',
        source: 'erasure',
        fromState: 'granted',
      });
    }
  });
});

describe('CustomerConsentService.mergeInto', () => {
  it('survivor granted + duplicate unsubscribed → survivor unsubscribed with a merge event', async () => {
    const { service, tx, table } = makeMocks({
      consents: [
        consentRow({ customerId: 's-1', state: 'granted' }),
        consentRow({
          customerId: 'd-1',
          state: 'unsubscribed',
          source: 'unsubscribe_link',
        }),
      ],
    });

    const out = await service.mergeInto(
      tx as any,
      'r-1',
      's-1',
      'd-1',
      MANAGER,
    );

    expect(out).toEqual([{ channel: 'email', state: 'unsubscribed' }]);
    expect(table.find((r) => r.customerId === 's-1')).toMatchObject({
      state: 'unsubscribed',
      source: 'merge',
    });
    expect(tx.customerConsentEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.customerConsentEvent.create.mock.calls[0][0].data).toMatchObject({
      restaurantId: 'r-1',
      customerId: 's-1',
      fromState: 'granted',
      toState: 'unsubscribed',
      source: 'merge',
      actorUserId: 'u-m',
    });
    // Both sides read within this business only.
    for (const [arg] of tx.customerConsent.findMany.mock.calls) {
      expect(arg.where.restaurantId).toBe('r-1');
    }
  });

  it('a one-sided row stands: survivor granted, no duplicate row → unchanged, no event', async () => {
    const { service, tx } = makeMocks({
      consents: [consentRow({ customerId: 's-1', state: 'granted' })],
    });
    const out = await service.mergeInto(
      tx as any,
      'r-1',
      's-1',
      'd-1',
      MANAGER,
    );
    expect(out).toEqual([{ channel: 'email', state: 'granted' }]);
    expect(tx.customerConsent.upsert).not.toHaveBeenCalled();
    expect(tx.customerConsentEvent.create).not.toHaveBeenCalled();
  });

  it('only the duplicate has a row → the survivor takes it, recorded as a merge', async () => {
    const { service, tx, table } = makeMocks({
      consents: [consentRow({ customerId: 'd-1', state: 'granted' })],
    });
    await service.mergeInto(tx as any, 'r-1', 's-1', 'd-1', MANAGER);
    expect(table.find((r) => r.customerId === 's-1')).toMatchObject({
      state: 'granted',
      source: 'merge',
    });
    expect(tx.customerConsentEvent.create.mock.calls[0][0].data).toMatchObject({
      fromState: null,
      toState: 'granted',
      source: 'merge',
    });
  });
});
