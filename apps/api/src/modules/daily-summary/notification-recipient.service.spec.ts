/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/mail/mail.service', () => ({
  MailService: class MailService {},
}));
jest.mock('src/lib/billing', () => ({
  resolveEntitlement: jest.fn().mockResolvedValue({ tier: 'STARTER' }),
}));
const membership = jest.fn();
jest.mock('src/lib/common/utils/business-membership.util', () => ({
  resolveBusinessMembership: (...a: unknown[]) => membership(...a),
}));

import { NotificationRecipientService } from './notification-recipient.service';

/** WA-03: who may receive it, the plan caps, the code step and masking. */

const owner = {
  userId: 'owner-1',
  role: 'restaurant_owner',
  tier: 'STARTER' as const,
};
/** The member themselves, signed in (self-enrolment). */
const member = { userId: 'user-1', role: 'manager', tier: 'STARTER' as const };

function setup(
  opts: {
    used?: number;
    pending?: number;
    existing?: unknown;
    send?: unknown;
  } = {},
) {
  const rows = new Map<string, any>();
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    notificationRecipient: {
      findUnique: jest.fn().mockResolvedValue(opts.existing ?? null),
      findFirst: jest.fn().mockResolvedValue(opts.existing ?? null),
      count: jest.fn(({ where }: any) =>
        Promise.resolve(
          where.status === 'pending' ? (opts.pending ?? 0) : (opts.used ?? 0),
        ),
      ),
      create: jest.fn(({ data }: any) => {
        const row = { id: 'rec-1', ...data };
        rows.set(row.id, row);
        return Promise.resolve({
          id: row.id,
          restaurant: { name: 'Apla Adda' },
        });
      }),
      update: jest.fn(({ where, data }: any) => {
        rows.set(where.id, { ...rows.get(where.id), ...data });
        return Promise.resolve({ id: where.id });
      }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((cb: any) =>
      typeof cb === 'function' ? cb(tx) : Promise.all(cb),
    ),
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ email: 'Ravi@Example.com', name: 'Ravi' }),
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'owner-1', name: 'Asha', email: 'a@x.in' }]),
    },
    businessUser: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ userId: 'user-1', role: 'manager' }]),
    },
    notificationRecipient: {
      ...tx.notificationRecipient,
      findFirst: jest.fn(({ where }: any) => {
        const r = rows.get(where.id);
        return Promise.resolve(
          r
            ? {
                ...r,
                user: { name: 'Ravi', email: 'ravi@example.com' },
                deliveries: [],
              }
            : null,
        );
      }),
      updateMany: jest.fn(({ where, data }: any) => {
        const r = rows.get(where.id);
        if (!r) return Promise.resolve({ count: 0 });
        const inc = data.codeAttempts?.increment;
        rows.set(where.id, {
          ...r,
          ...data,
          ...(inc !== undefined && { codeAttempts: r.codeAttempts + inc }),
        });
        return Promise.resolve({ count: 1 });
      }),
      deleteMany: jest.fn(({ where }: any) => {
        rows.delete(where.id);
        return Promise.resolve({ count: 1 });
      }),
    },
  };
  const sent: any[] = [];
  const whatsapp = {
    name: 'fake',
    enabled: true,
    sendTemplate: jest.fn((m: any) => {
      sent.push(m);
      return Promise.resolve(opts.send ?? { ok: true, messageId: 'wamid.1' });
    }),
  };
  const mail = {
    sendNotification: jest.fn().mockResolvedValue({ success: true }),
  };
  return {
    mail,
    service: new NotificationRecipientService(
      prisma as never,
      whatsapp as never,
      mail as never,
    ),
    prisma,
    tx,
    rows,
    sent,
    whatsapp,
  };
}

beforeEach(() => {
  membership.mockReset();
  membership.mockResolvedValue({ role: 'manager' });
});

const addWhatsapp = {
  userId: 'user-1',
  channel: 'whatsapp' as const,
  address: '98765 43210',
};

describe('NotificationRecipientService.create', () => {
  it('refuses STAFF (money figures), with RECIPIENT_ROLE_NOT_ALLOWED', async () => {
    membership.mockResolvedValue({ role: 'staff' });
    const { service, whatsapp } = setup();
    await expect(
      service.create('biz-1', addWhatsapp, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_ROLE_NOT_ALLOWED' },
    });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
  });

  it('refuses a non-member', async () => {
    membership.mockResolvedValue(null);
    const { service } = setup();
    await expect(
      service.create('biz-1', addWhatsapp, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_ROLE_NOT_ALLOWED' },
    });
  });

  it('keeps WhatsApp to Starter and up (Free: email only)', async () => {
    const { service } = setup();
    await expect(
      service.create('biz-1', addWhatsapp, { ...member, tier: 'FREE' }),
    ).rejects.toMatchObject({
      response: { code: 'FEATURE_NOT_IN_PLAN', feature: 'daily-summary' },
    });
  });

  it('rejects a number that is not a phone number', async () => {
    const { service } = setup();
    await expect(
      service.create('biz-1', { ...addWhatsapp, address: '12' }, member),
    ).rejects.toMatchObject({ response: { code: 'RECIPIENT_PHONE_INVALID' } });
  });

  it('enforces the plan cap (Starter 2)', async () => {
    const { service } = setup({ used: 2 });
    await expect(
      service.create('biz-1', addWhatsapp, member),
    ).rejects.toMatchObject({
      response: {
        code: 'RECIPIENT_LIMIT_REACHED',
        details: { limit: 2, kind: 'plan' },
      },
    });
  });

  it('allows 5 on Growth and at most 5 waiting for a code', async () => {
    const { service } = setup({ used: 4, pending: 5 });
    await expect(
      service.create('biz-1', addWhatsapp, { ...member, tier: 'GROWTH' }),
    ).rejects.toMatchObject({
      response: { details: { kind: 'pending', limit: 5 } },
    });
  });

  it("won't let an admin override a member's email Stop", async () => {
    const { service } = setup({ existing: { id: 'x', status: 'stopped' } });
    await expect(
      service.create('biz-1', { userId: 'user-1', channel: 'email' }, owner),
    ).rejects.toMatchObject({ response: { code: 'RECIPIENT_STOPPED' } });
  });

  it('refuses a number already on the list', async () => {
    const { service } = setup({ existing: { id: 'x', status: 'active' } });
    await expect(
      service.create('biz-1', addWhatsapp, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_EXISTS' },
    });
  });

  it('stores the number encrypted + hashed, sends a 6-digit code, masks the view', async () => {
    const { service, rows, sent } = setup();
    const view = await service.create('biz-1', addWhatsapp, member);
    const row = rows.get('rec-1');
    expect(row.status).toBe('pending');
    expect(row.addressHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.addressLast4).toBe('3210');
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sent[0]).toMatchObject({
      to: '+919876543210',
      template: 'recipient_verify_v1',
    });
    expect(sent[0].bodyParams[0]).toMatch(/^\d{6}$/);
    // The code is never stored, only its hash.
    expect(JSON.stringify(row)).not.toContain(`"${sent[0].bodyParams[0]}"`);
    expect(view.maskedAddress).toBe('+91 98•••• 3210');
    expect(view.status).toBe('pending');
    // Added by themselves: no "Added by" line.
    expect(view.addedBy).toBeNull();
  });

  it('undoes the add when WhatsApp refuses the code', async () => {
    const { service, rows } = setup({
      send: {
        ok: false,
        reason: 'invalid_recipient',
        retryable: false,
        detail: 'x',
      },
    });
    await expect(
      service.create('biz-1', addWhatsapp, member),
    ).rejects.toMatchObject({
      response: {
        code: 'WHATSAPP_SEND_FAILED',
        details: { reason: 'invalid_recipient' },
      },
    });
    expect(rows.size).toBe(0);
  });

  it('adds an email recipient active at once, on the member’s own account email', async () => {
    const { service, rows, whatsapp } = setup();
    const view = await service.create(
      'biz-1',
      { userId: 'user-1', channel: 'email', address: 'someone-else@evil.test' },
      { ...owner, tier: 'FREE' },
    );
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(rows.get('rec-1').status).toBe('active');
    expect(view.maskedAddress).toBe('r•••@example.com');
  });
});

describe('someone else’s WhatsApp: the member verifies their own number', () => {
  it('an owner adding a manager creates an invite, sends no code and emails the member', async () => {
    const { service, rows, whatsapp, mail } = setup();
    const view = await service.create(
      'biz-1',
      { userId: 'user-1', channel: 'whatsapp', address: '+91 98765 43210' },
      owner,
    );
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    const row = rows.get('rec-1');
    expect(row).toMatchObject({
      status: 'invited',
      userId: 'user-1',
      createdById: 'owner-1',
    });
    // The number the owner typed is ignored: none is stored.
    expect(row.addressEnc).toBeUndefined();
    expect(view.maskedAddress).toBe('');
    expect(view.addedBy).toBe('you');
    expect(mail.sendNotification).toHaveBeenCalledWith(
      'Ravi@Example.com',
      expect.objectContaining({ actionText: 'Add my number' }),
    );
  });

  it('the code is rejected from another user’s session', async () => {
    const s = setup();
    await s.service.create('biz-1', addWhatsapp, member);
    const code = s.sent[0].bodyParams[0] as string;
    await expect(
      s.service.verify('biz-1', 'rec-1', code, owner),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_VERIFY_SELF_ONLY' },
    });
    await expect(
      s.service.resend('biz-1', 'rec-1', owner),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_VERIFY_SELF_ONLY' },
    });
    expect(s.rows.get('rec-1').status).toBe('pending');
  });

  it('the member self-enrols from their account: number, code, active', async () => {
    const s = setup();
    await s.service.create(
      'biz-1',
      { userId: 'user-1', channel: 'whatsapp' },
      owner,
    );
    s.rows.set('rec-1', {
      ...s.rows.get('rec-1'),
      restaurantId: 'biz-1',
      channel: 'whatsapp',
    });
    (s.prisma as any).notificationRecipient.findFirst.mockImplementation(
      ({ where }: any) => {
        const r = s.rows.get(where.id);
        if (!r || (where.userId && r.userId !== where.userId))
          return Promise.resolve(null);
        return Promise.resolve({
          ...r,
          user: { name: 'Ravi', email: 'ravi@example.com' },
          deliveries: [],
        });
      },
    );
    (s.tx as any).notificationRecipient.findFirst.mockResolvedValue(null);
    (s.tx as any).notificationRecipient.updateMany = (
      s.prisma as any
    ).notificationRecipient.updateMany;
    (s.tx as any).notificationRecipient.deleteMany = (
      s.prisma as any
    ).notificationRecipient.deleteMany;
    (s.prisma as any).notificationRecipient.findMany = jest.fn(() =>
      Promise.resolve(
        [...s.rows.values()].map((r) => ({
          ...r,
          restaurant: {
            id: 'biz-1',
            name: 'Apla Adda',
            timezone: 'Asia/Kolkata',
            settings: {},
            status: 'active',
          },
        })),
      ),
    );
    // Someone else can't add a number to Ravi's invite.
    await expect(
      s.service.addMyNumber('owner-1', 'rec-1', '+91 98765 43210'),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_NOT_FOUND' },
    });
    const pending = await s.service.addMyNumber(
      'user-1',
      'rec-1',
      '98765 43210',
    );
    expect(pending.status).toBe('pending');
    expect(pending.maskedAddress).toBe('+91 98•••• 3210');
    const code = s.sent[0].bodyParams[0] as string;
    const done = await s.service.verifyMine('user-1', 'rec-1', code);
    expect(done.status).toBe('active');
    expect(s.rows.get('rec-1').noticeVersion).toBe('ds-whatsapp-2026-10-12');
  });
});

describe('NotificationRecipientService.verify', () => {
  async function pending() {
    const s = setup();
    await s.service.create('biz-1', addWhatsapp, member);
    return { ...s, code: s.sent[0].bodyParams[0] as string };
  }

  it('activates with the right code and records the opt-in', async () => {
    const { service, rows, code } = await pending();
    const view = await service.verify('biz-1', 'rec-1', code, member);
    expect(view.status).toBe('active');
    expect(rows.get('rec-1')).toMatchObject({
      status: 'active',
      noticeVersion: 'ds-whatsapp-2026-10-12',
      codeHash: null,
    });
    expect(rows.get('rec-1').optInAt).toBeInstanceOf(Date);
  });

  it('counts wrong tries down, then expires the code', async () => {
    const { service, code } = await pending();
    const wrong = code === '000000' ? '111111' : '000000';
    await expect(
      service.verify('biz-1', 'rec-1', wrong, member),
    ).rejects.toMatchObject({
      response: {
        code: 'RECIPIENT_CODE_INVALID',
        details: { attemptsLeft: 4 },
      },
    });
    for (let i = 0; i < 3; i++) {
      await service
        .verify('biz-1', 'rec-1', wrong, member)
        .catch(() => undefined);
    }
    await expect(
      service.verify('biz-1', 'rec-1', wrong, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_CODE_EXPIRED' },
    });
    // Even the right code is dead now.
    await expect(
      service.verify('biz-1', 'rec-1', code, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_CODE_EXPIRED' },
    });
  });

  it('expires after 10 minutes', async () => {
    const { service, rows, code } = await pending();
    rows.set('rec-1', {
      ...rows.get('rec-1'),
      codeExpiresAt: new Date(Date.now() - 1),
    });
    await expect(
      service.verify('biz-1', 'rec-1', code, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_CODE_EXPIRED' },
    });
  });

  it('refuses the opt-in when the member was demoted meanwhile', async () => {
    const { service, code } = await pending();
    membership.mockResolvedValue({ role: 'staff' });
    await expect(
      service.verify('biz-1', 'rec-1', code, member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_ROLE_NOT_ALLOWED' },
    });
  });
});

describe('NotificationRecipientService.resend', () => {
  it('allows 3 codes an hour', async () => {
    const s = setup();
    await s.service.create('biz-1', addWhatsapp, member);
    await s.service.resend('biz-1', 'rec-1', member);
    await s.service.resend('biz-1', 'rec-1', member);
    await expect(
      s.service.resend('biz-1', 'rec-1', member),
    ).rejects.toMatchObject({
      response: { code: 'RECIPIENT_RESEND_LIMIT' },
    });
    expect(s.sent).toHaveLength(3);
  });
});
