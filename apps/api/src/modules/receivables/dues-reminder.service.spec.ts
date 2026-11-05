/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built prisma/tx mocks are untyped */
jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('./receivables.service', () => ({ ReceivablesService: class {} }));
jest.mock('./statement-link.service', () => ({
  StatementLinkService: class {},
}));
jest.mock('./dues-reminder-sender', () => ({ DuesReminderSender: class {} }));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES, type DuesReminderChannel } from '@ocopus/domain';
import { DuesReminderService, type DuesRun } from './dues-reminder.service';

/**
 * RX-69 dues reminder service on hand-built mocks. Contracts:
 * - by hand: STAFF refused; 1–100 customers; nothing owed / reminded in the
 *   last hour / no contact are skipped with nothing written;
 * - the link and the `pending` row are written in ONE transaction, the send
 *   happens only after that transaction returned (never a network call
 *   inside it), then the row records `sent` / `suppressed` and the channels;
 * - the row quotes `summariesOf` to the paisa; the audit row carries ids;
 * - scheduled: a P2002 on the weekly claim sends nothing; an unreachable
 *   customer gets one `no_contact` / `opted_out` row with the week key;
 * - settings: MANAGER+ only, optimistic version, audit without PII.
 */

const B = 'biz-A';
const MGR = {
  userId: 'u-1',
  role: USER_ROLES.MANAGER,
  context: { ipAddress: '10.0.0.1', userAgent: 'jest' },
};
const D = (v: string) => new Prisma.Decimal(v);
const summary = (balance: string, overdue = '0') =>
  ({ balance: D(balance), overdue: D(overdue) }) as any;

const PHONE = '+919876543210';
const EMAIL = 'priya@example.test';
const NAME = 'Kapda House';

const target = (o: Record<string, unknown> = {}) => ({
  businessName: NAME,
  timeZone: 'Asia/Kolkata',
  locale: 'en',
  phone: PHONE,
  phoneLast4: '3210',
  email: EMAIL,
  optedOut: new Set<string>(),
  ...o,
});

interface Opts {
  summaries?: Record<string, any>;
  last?: Record<string, Date>;
  recipient?: Record<string, any> | null | ((id: string) => any);
  routes?: Array<{ channel: DuesReminderChannel; to: string }>;
  outcome?: {
    channels: DuesReminderChannel[];
    suppressed: boolean;
    failed: DuesReminderChannel[];
  };
  settingsRow?: Record<string, unknown> | null;
  txThrows?: unknown;
  createThrows?: unknown;
  updateCount?: number;
}

type Log = string[];

/** The transaction client: the claim's row lock, the reminder row, the schedule. */
function makeTx(o: Opts, log: Log) {
  return {
    // The claim locks the customer's row (FOR UPDATE) first.
    $queryRaw: jest.fn(async (..._a: any[]) => [
      { id: 'c-1', status: 'active', credit_limit: null, credit_days: 0 },
    ]),
    receivableReminder: {
      count: jest.fn(async (..._a: any[]) => 0),
      create: jest.fn(async (..._a: any[]) => {
        log.push('tx:reminder.create');
        return { id: 'rem-1' };
      }),
    },
    receivableReminderSettings: {
      findUnique: jest.fn(async (..._a: any[]) =>
        o.settingsRow === undefined || o.settingsRow === null
          ? null
          : { version: o.settingsRow.version },
      ),
      create: jest.fn(async (..._a: any[]) => ({})),
      updateMany: jest.fn(async (..._a: any[]) => ({
        count: o.updateCount ?? 1,
      })),
    },
    auditLog: { create: jest.fn(async (..._a: any[]) => ({})) },
  };
}

type Tx = ReturnType<typeof makeTx>;

function makePrisma(o: Opts, log: Log, tx: Tx) {
  return {
    receivableReminderSettings: {
      findUnique: jest.fn(async (..._a: any[]) => o.settingsRow ?? null),
    },
    receivableReminder: {
      groupBy: jest.fn(async (..._a: any[]) =>
        Object.entries(o.last ?? {}).map(([customerId, createdAt]) => ({
          customerId,
          _max: { createdAt },
        })),
      ),
      create: jest.fn(async (..._a: any[]) => {
        if (o.createThrows) throw o.createThrows;
        return { id: 'rem-x' };
      }),
      updateMany: jest.fn(async (..._a: any[]) => {
        log.push('prisma:reminder.updateMany');
        return { count: 1 };
      }),
    },
    auditLog: { create: jest.fn(async (..._a: any[]) => ({})) },
    $transaction: jest.fn(async (cb: (t: Tx) => unknown) => {
      log.push('tx:begin');
      if (o.txThrows) throw o.txThrows;
      const r = await cb(tx);
      log.push('tx:end');
      return r;
    }),
  };
}

function makeReceivables(o: Opts) {
  return {
    summariesOf: jest.fn(async (_b: string, ids: string[] | null) => ({
      summaries: new Map(
        Object.entries(
          o.summaries ??
            Object.fromEntries(
              (ids ?? []).map((id) => [id, summary('1250.50', '800.25')]),
            ),
        ),
      ),
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      today: '2026-11-05',
    })),
  };
}

function makeLinks(log: Log, tx: Tx) {
  return {
    issue: jest.fn(async (t: unknown, _p: any) => {
      log.push(t === tx ? 'tx:link.issue' : 'NOT-TX:link.issue');
      return {
        id: 'link-1',
        token: 'tok'.padEnd(43, 'x'),
        expiresAt: new Date('2026-11-19T00:00:00Z'),
      };
    }),
  };
}

function makeSender(o: Opts, log: Log) {
  return {
    recipient: jest.fn(async (_b: string, id: string) => {
      if (typeof o.recipient === 'function') return o.recipient(id);
      return o.recipient === null ? null : target(o.recipient ?? {});
    }),
    routes: jest.fn(
      (..._a: any[]) =>
        o.routes ?? [{ channel: 'email', to: 'p•••@example.test' }],
    ),
    send: jest.fn(async (..._a: any[]) => {
      log.push('send');
      return (
        o.outcome ?? { channels: ['email'], suppressed: false, failed: [] }
      );
    }),
    channelAvailable: jest.fn((c: string) => c === 'email'),
  };
}

function setup(o: Opts = {}) {
  const log: Log = [];
  const tx = makeTx(o, log);
  const prisma = makePrisma(o, log, tx);
  const receivables = makeReceivables(o);
  const links = makeLinks(log, tx);
  const sender = makeSender(o, log);
  const service = new DuesReminderService(
    prisma as any,
    receivables as any,
    links as any,
    sender as any,
  );
  return { service, prisma, tx, receivables, links, sender, log };
}

describe('DuesReminderService.sendManual: guards', () => {
  it('refuses STAFF before reading anything', async () => {
    const { service, receivables } = setup();
    await expect(
      service.sendManual(B, ['c-1'], {
        userId: 'u-2',
        role: USER_ROLES.STAFF,
      } as any),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(receivables.summariesOf).not.toHaveBeenCalled();
  });

  it('lets an ACCOUNTANT send', async () => {
    const { service } = setup();
    const r = await service.sendManual(B, ['c-1'], {
      userId: 'u-3',
      role: USER_ROLES.ACCOUNTANT,
    });
    expect(r.sent).toBe(1);
  });

  it.each([
    ['empty', []],
    ['101 distinct ids', Array.from({ length: 101 }, (_, i) => `c-${i}`)],
  ])('%s selection → DUES_REMINDER_SELECTION_INVALID', async (_n, ids) => {
    const { service } = setup();
    const err = await service.sendManual(B, ids, MGR).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: 'DUES_REMINDER_SELECTION_INVALID',
    });
  });

  it('100 ids (with duplicates collapsing) is allowed', async () => {
    const { service } = setup();
    const ids = [
      ...Array.from({ length: 100 }, (_, i) => `c-${i}`),
      'c-0',
      'c-1',
    ];
    const r = await service.sendManual(B, ids, MGR);
    expect(r.results).toHaveLength(100);
  });
});

describe('DuesReminderService.sendManual: skips write nothing', () => {
  const expectNothingWritten = (s: ReturnType<typeof setup>) => {
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
    expect(s.links.issue).not.toHaveBeenCalled();
    expect(s.prisma.receivableReminder.create).not.toHaveBeenCalled();
    expect(s.prisma.receivableReminder.updateMany).not.toHaveBeenCalled();
    expect(s.prisma.auditLog.create).not.toHaveBeenCalled();
    expect(s.sender.send).not.toHaveBeenCalled();
  };

  it.each(['0.00', '-50.00'])('balance %s → nothing_owed', async (bal) => {
    const s = setup({ summaries: { 'c-1': summary(bal) } });
    const r = await s.service.sendManual(B, ['c-1'], MGR);
    expect(r.results[0]).toEqual({
      customerId: 'c-1',
      status: 'skipped',
      channels: [],
      skip: 'nothing_owed',
    });
    expect(r).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
    expectNothingWritten(s);
  });

  it('reminded 59 minutes ago → recent; 61 minutes ago goes', async () => {
    const recent = setup({
      last: { 'c-1': new Date(Date.now() - 59 * 60_000) },
    });
    const r = await recent.service.sendManual(B, ['c-1'], MGR);
    expect(r.results[0].skip).toBe('recent');
    expectNothingWritten(recent);
    // The cooldown read is scoped and counts only reminded statuses.
    const where =
      recent.prisma.receivableReminder.groupBy.mock.calls[0][0].where;
    expect(where.businessId).toBe(B);
    expect(where.status).toEqual({ in: ['pending', 'sent', 'suppressed'] });

    const older = setup({
      last: { 'c-1': new Date(Date.now() - 61 * 60_000) },
    });
    expect(
      (await older.service.sendManual(B, ['c-1'], MGR)).results[0].status,
    ).toBe('sent');
  });

  it('no route and no contact → no_contact', async () => {
    const s = setup({ routes: [], recipient: { phone: null, email: null } });
    const r = await s.service.sendManual(B, ['c-1'], MGR);
    expect(r.results[0].skip).toBe('no_contact');
    expectNothingWritten(s);
  });

  it('no route with a contact the customer unsubscribed → opted_out', async () => {
    const s = setup({
      routes: [],
      recipient: { optedOut: new Set(['email']) },
    });
    const r = await s.service.sendManual(B, ['c-1'], MGR);
    expect(r.results[0].skip).toBe('opted_out');
    expectNothingWritten(s);
  });

  it('customer not reachable at all (erased / merged) → not_found', async () => {
    const s = setup({ recipient: null });
    expect((await s.service.sendManual(B, ['c-1'], MGR)).results[0].skip).toBe(
      'not_found',
    );
    expectNothingWritten(s);
  });
});

describe('DuesReminderService.sendManual: happy path', () => {
  it('a send racing another for the same customer re-checks under the row lock: skipped `recent`, nothing sent', async () => {
    const s = setup({ summaries: { 'c-1': summary('1250.50', '800.25') } });
    s.tx.receivableReminder.count.mockResolvedValueOnce(1);
    const r = await s.service.sendManual(B, ['c-1'], MGR);
    expect(s.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(s.links.issue).not.toHaveBeenCalled();
    expect(s.log).not.toContain('send');
    expect(r.results[0]).toMatchObject({ status: 'skipped', skip: 'recent' });
  });

  it('link + pending row in ONE transaction, send after it returned, then `sent`', async () => {
    const s = setup({ summaries: { 'c-1': summary('1250.50', '800.25') } });
    const r = await s.service.sendManual(B, ['c-1'], MGR);

    expect(s.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(s.log).toEqual([
      'tx:begin',
      'tx:link.issue',
      'tx:reminder.create',
      'tx:end',
      'send',
      'prisma:reminder.updateMany',
    ]);

    expect(s.links.issue.mock.calls[0][1]).toMatchObject({
      businessId: B,
      customerId: 'c-1',
      days: 14,
      createdBy: 'u-1',
    });
    const row = s.tx.receivableReminder.create.mock.calls[0][0].data;
    expect(row).toEqual({
      businessId: B,
      customerId: 'c-1',
      linkId: 'link-1',
      trigger: 'manual',
      sentBy: 'u-1',
      status: 'pending',
      balance: '1250.50',
      overdue: '800.25',
      currency: 'INR',
      weekKey: null,
    });
    // Nothing written through the top-level client before the send.
    expect(s.prisma.receivableReminder.create).not.toHaveBeenCalled();

    const msg = s.sender.send.mock.calls[0][3];
    expect(msg).toMatchObject({
      reminderId: 'rem-1',
      balance: '1250.50',
      overdue: '800.25',
      currency: 'INR',
    });

    const upd = s.prisma.receivableReminder.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 'rem-1', businessId: B });
    expect(upd.data.status).toBe('sent');
    expect(upd.data.channels).toEqual(['email']);
    expect(upd.data.sentAt).toBeInstanceOf(Date);

    expect(r).toMatchObject({ sent: 1, skipped: 0, failed: 0 });
    expect(r.results[0]).toEqual({
      customerId: 'c-1',
      status: 'sent',
      channels: ['email'],
      skip: null,
    });
  });

  it('quotes the summary to the paisa (1250.5 → "1250.50", 0.1+0.2 exact)', async () => {
    const s = setup({
      summaries: {
        'c-1': {
          balance: D('0.1').add(D('0.2')).add(D('1250.2')),
          overdue: D('0.005').add(D('0.005')),
        },
      },
    });
    await s.service.sendManual(B, ['c-1'], MGR);
    const row = s.tx.receivableReminder.create.mock.calls[0][0].data;
    expect(row.balance).toBe('1250.50');
    expect(row.overdue).toBe('0.01');
  });

  it('audit row carries ids, status and channels only (no name, phone or email)', async () => {
    const s = setup();
    await s.service.sendManual(B, ['c-1'], MGR);
    expect(s.prisma.auditLog.create).toHaveBeenCalledTimes(1);
    const data = s.prisma.auditLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: B,
      userId: 'u-1',
      action: 'receivables.reminder_sent',
      resource: 'customer',
      resourceId: 'c-1',
      ipAddress: '10.0.0.1',
    });
    expect(data.details).toEqual({
      reminderId: 'rem-1',
      status: 'sent',
      channels: ['email'],
    });
    const json = JSON.stringify(data);
    for (const pii of [PHONE, '9876543210', EMAIL, NAME, '3210'])
      expect(json).not.toContain(pii);
  });

  it('a suppressed email (MAIL_DELIVERY off) → status `suppressed`, counted as sent', async () => {
    const s = setup({
      outcome: { channels: ['email'], suppressed: true, failed: [] },
    });
    const r = await s.service.sendManual(B, ['c-1'], MGR);
    expect(
      s.prisma.receivableReminder.updateMany.mock.calls[0][0].data.status,
    ).toBe('suppressed');
    expect(r.results[0].status).toBe('suppressed');
    expect(r.sent).toBe(1);
  });

  it('every channel failing → `failed`, sentAt null', async () => {
    const s = setup({
      outcome: { channels: [], suppressed: false, failed: ['email'] },
    });
    const r = await s.service.sendManual(B, ['c-1'], MGR);
    const data = s.prisma.receivableReminder.updateMany.mock.calls[0][0].data;
    expect(data).toEqual({ status: 'failed', channels: [], sentAt: null });
    expect(r).toMatchObject({ sent: 0, failed: 1 });
  });
});

describe('DuesReminderService.remindOne (scheduled)', () => {
  const run = (): DuesRun => ({
    businessId: B,
    currency: 'INR',
    settings: {
      enabled: true,
      overdueDays: 7,
      quietStart: '21:00',
      quietEnd: '09:00',
      channels: ['email'],
      linkDays: 14,
    },
    trigger: 'scheduled',
    actor: null,
    weekKey: '2026-W45',
    now: new Date('2026-11-05T06:00:00Z'),
  });

  it('a P2002 on the weekly claim → skipped `already`, nothing sent', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      {
        code: 'P2002',
        clientVersion: 'test',
      },
    );
    const s = setup({ txThrows: p2002 });
    const r = await s.service.remindOne(run(), {
      customerId: 'c-1',
      summary: summary('500', '500'),
    });
    expect(r).toEqual({
      customerId: 'c-1',
      status: 'skipped',
      channels: [],
      skip: 'already',
    });
    expect(s.sender.send).not.toHaveBeenCalled();
    expect(s.prisma.receivableReminder.updateMany).not.toHaveBeenCalled();
  });

  it('any other error on the claim is not swallowed', async () => {
    const s = setup({ txThrows: new Error('db down') });
    await expect(
      s.service.remindOne(run(), {
        customerId: 'c-1',
        summary: summary('500', '500'),
      }),
    ).rejects.toThrow('db down');
    expect(s.sender.send).not.toHaveBeenCalled();
  });

  it('a scheduled send records the week key and no sender, and writes no audit row', async () => {
    const s = setup();
    await s.service.remindOne(run(), {
      customerId: 'c-1',
      summary: summary('500', '500'),
    });
    const row = s.tx.receivableReminder.create.mock.calls[0][0].data;
    expect(row).toMatchObject({
      trigger: 'scheduled',
      sentBy: null,
      weekKey: '2026-W45',
    });
    expect(s.links.issue.mock.calls[0][1].createdBy).toBeNull();
    expect(s.prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it.each([
    ['no_contact', { phone: null, email: null }],
    ['opted_out', { optedOut: new Set(['email']) }],
  ])(
    'unreachable → one `%s` row with the week key, nothing sent',
    async (status, rec) => {
      const s = setup({ routes: [], recipient: rec });
      const r = await s.service.remindOne(run(), {
        customerId: 'c-1',
        summary: summary('500.5', '200'),
      });
      expect(r.skip).toBe(status);
      expect(s.prisma.receivableReminder.create).toHaveBeenCalledTimes(1);
      expect(s.prisma.receivableReminder.create.mock.calls[0][0].data).toEqual({
        businessId: B,
        customerId: 'c-1',
        trigger: 'scheduled',
        status,
        balance: '500.50',
        overdue: '200.00',
        currency: 'INR',
        weekKey: '2026-W45',
      });
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
      expect(s.sender.send).not.toHaveBeenCalled();
    },
  );

  it('a duplicate unreachable row this week (P2002) is ignored', async () => {
    const p2002 = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'test',
    });
    const s = setup({
      routes: [],
      recipient: { phone: null, email: null },
      createThrows: p2002,
    });
    await expect(
      s.service.remindOne(run(), {
        customerId: 'c-1',
        summary: summary('1', '1'),
      }),
    ).resolves.toMatchObject({ skip: 'no_contact' });
  });
});

describe('DuesReminderService.updateSettings', () => {
  const dto = (extra: Record<string, unknown> = {}) =>
    ({
      enabled: true,
      overdueDays: 10,
      quietStart: '21:00',
      quietEnd: '09:00',
      channels: ['sms', 'email', 'email'],
      linkDays: 14,
      ...extra,
    }) as any;

  it('refuses an ACCOUNTANT (and STAFF)', async () => {
    for (const role of [USER_ROLES.ACCOUNTANT, USER_ROLES.STAFF]) {
      const s = setup();
      await expect(
        s.service.updateSettings(B, dto(), { userId: 'u-3', role } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(s.prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('a stale expectedVersion → ConflictException SETTINGS_CONFLICT, nothing written', async () => {
    const s = setup({ settingsRow: { version: 3 } });
    const err = await s.service
      .updateSettings(B, dto({ expectedVersion: 2 }), MGR)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'SETTINGS_CONFLICT',
      details: { currentVersion: 3 },
    });
    expect(s.tx.receivableReminderSettings.updateMany).not.toHaveBeenCalled();
    expect(s.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('the first save creates version 1 inside the transaction', async () => {
    const s = setup({ settingsRow: null });
    await s.service.updateSettings(B, dto({ expectedVersion: 0 }), MGR);
    expect(s.tx.receivableReminderSettings.create).toHaveBeenCalledTimes(1);
    const data = s.tx.receivableReminderSettings.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: B,
      version: 1,
      enabled: true,
      overdueDays: 10,
      updatedBy: 'u-1',
    });
    // Canonical order, no duplicates.
    expect(data.channels).toEqual(['email', 'sms']);
    expect(s.tx.receivableReminderSettings.updateMany).not.toHaveBeenCalled();
  });

  it('a later save is a compare-and-set on the current version (bump)', async () => {
    const s = setup({ settingsRow: { version: 4 } });
    await s.service.updateSettings(B, dto({ expectedVersion: 4 }), MGR);
    const call = s.tx.receivableReminderSettings.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ businessId: B, version: 4 });
    expect(call.data.version).toBe(5);
    expect(s.tx.receivableReminderSettings.create).not.toHaveBeenCalled();
  });

  it('a lost race (count 0) is a conflict too', async () => {
    const s = setup({ settingsRow: { version: 4 }, updateCount: 0 });
    await expect(
      s.service.updateSettings(B, dto(), MGR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('audit (through tx) carries the schedule only, no PII', async () => {
    const s = setup({ settingsRow: { version: 1 } });
    await s.service.updateSettings(B, dto(), MGR);
    expect(s.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(s.prisma.auditLog.create).not.toHaveBeenCalled();
    const data = s.tx.auditLog.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      businessId: B,
      action: 'receivables.reminder_settings',
      resourceId: B,
    });
    expect(Object.keys(data.details).sort()).toEqual(
      [
        'channels',
        'enabled',
        'linkDays',
        'overdueDays',
        'quietEnd',
        'quietStart',
      ].sort(),
    );
    const json = JSON.stringify(data);
    for (const pii of [PHONE, EMAIL, NAME]) expect(json).not.toContain(pii);
  });
});
