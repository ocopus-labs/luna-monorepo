/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import { CampaignService } from './campaign.service';

/**
 * The send transition (BE-CUS-07, -42): one locked compare-and-set out of
 * draft/scheduled, keyed by the attempt key. Two concurrent sends → one 202
 * and one 409; a replay of the same key → the first result; the same key with
 * a different body → IDEMPOTENCY_KEY_REUSED. Schedules are business-time wall
 * clocks inside the window.
 */

const BIZ = '00000000-0000-4000-8000-0000000000b1';
const ID = '00000000-0000-4000-8000-0000000000c1';
/** 11:30 IST on 12 Oct 2026. */
const NOW = new Date('2026-10-12T06:00:00Z');
const VIEWER = { userId: 'u1', role: 'manager' };

function setup(
  opts: {
    status?: string;
    postalAddress?: string | null;
    willReceive?: number;
  } = {},
) {
  const row: Record<string, unknown> = {
    id: ID,
    businessId: BIZ,
    segmentId: null,
    audience: 'all',
    name: 'Diwali',
    channel: 'email',
    subject: 'Diwali thali',
    body: 'Hello',
    status: opts.status ?? 'draft',
    scheduledAt: null,
    sentAt: null,
    idempotencyKey: null,
    sendRequestHash: null,
    sendStartedAt: null,
    sendFinishedAt: null,
    pausedReason: null,
    resumeAt: null,
    audienceSnapshot: null,
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    segment: null,
  };
  const matches = (where: any) =>
    where.id === row.id &&
    where.businessId === row.businessId &&
    (!where.status ||
      (typeof where.status === 'string'
        ? row.status === where.status
        : where.status.in.includes(row.status)));
  const audit = jest.fn(async () => ({}));
  const prisma: any = {
    campaign: {
      findFirst: jest.fn(async ({ where }: any) =>
        matches(where) ? { ...row } : null,
      ),
      findFirstOrThrow: jest.fn(async () => ({ ...row })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!matches(where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
    campaignRecipient: {
      groupBy: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    user: { findMany: jest.fn(async () => []) },
    business: {
      findUnique: jest.fn(async () => ({
        name: 'Cafe Uno',
        timezone: 'Asia/Kolkata',
        enabledFeatures: ['campaigns'],
        logo: null,
        address: null,
        settings: {
          campaigns: {
            postalAddress:
              opts.postalAddress === undefined
                ? '12 MG Road'
                : opts.postalAddress,
          },
        },
      })),
    },
    auditLog: { create: audit },
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
  };
  const dispatch = {
    buildRecipients: jest.fn(async () => ({
      counts: {
        total: 3,
        willReceive: 2,
        excluded: {
          noEmail: 0,
          unsubscribed: 0,
          noConsent: 1,
          frequencyCap: 0,
        },
      },
      segmentName: null,
    })),
    enqueueRun: jest.fn(async () => undefined),
    removeScheduledRun: jest.fn(async () => undefined),
    membersSql: jest.fn(),
  };
  const service = new CampaignService(
    prisma,
    dispatch as never,
    { send: jest.fn() } as never,
  );
  jest.spyOn(service, 'audience').mockResolvedValue({
    total: 3,
    willReceive: opts.willReceive ?? 2,
    excluded: { noEmail: 0, unsubscribed: 0, noConsent: 1, frequencyCap: 0 },
    dailyCap: 2000,
    sentToday: 0,
    leftToday: 2000,
    segmentDeleted: false,
  });
  return { service, prisma, dispatch, row, audit };
}

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e: any) {
    return e?.response?.code;
  }
}

describe('CampaignService.sendCampaign', () => {
  beforeEach(() =>
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(NOW),
  );
  afterEach(() => jest.useRealTimers());

  it('two concurrent sends: one wins, the other gets CAMPAIGN_ALREADY_SENDING; recipients built once', async () => {
    const { service, dispatch, row } = setup();
    const results = await Promise.allSettled([
      service.sendCampaign(
        BIZ,
        ID,
        { idempotencyKey: 'attempt-one-1' },
        VIEWER,
      ),
      service.sendCampaign(
        BIZ,
        ID,
        { idempotencyKey: 'attempt-two-2' },
        VIEWER,
      ),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason.response.code).toBe('CAMPAIGN_ALREADY_SENDING');
    expect(dispatch.buildRecipients).toHaveBeenCalledTimes(1);
    expect(dispatch.enqueueRun).toHaveBeenCalledTimes(1);
    expect(row.status).toBe('sending');
  });

  it('a replay with the same key returns the first result without sending again', async () => {
    const { service, dispatch } = setup();
    const first = await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1' },
      VIEWER,
    );
    const again = await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1' },
      VIEWER,
    );
    expect(first.replayed).toBe(false);
    expect(again.replayed).toBe(true);
    expect(again.campaign.status).toBe('sending');
    expect(dispatch.buildRecipients).toHaveBeenCalledTimes(1);
    expect(dispatch.enqueueRun).toHaveBeenCalledTimes(1);
  });

  it('the same key with a different body is IDEMPOTENCY_KEY_REUSED', async () => {
    const { service } = setup();
    await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1', sendAt: '2026-10-12T18:00' },
      VIEWER,
    );
    expect(
      await codeOf(
        service.sendCampaign(
          BIZ,
          ID,
          { idempotencyKey: 'attempt-one-1', sendAt: '2026-10-12T19:00' },
          VIEWER,
        ),
      ),
    ).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('a sent campaign can never be sent again', async () => {
    const { service } = setup({ status: 'sent' });
    expect(
      await codeOf(
        service.sendCampaign(
          BIZ,
          ID,
          { idempotencyKey: 'attempt-new-1' },
          VIEWER,
        ),
      ),
    ).toBe('CAMPAIGN_ALREADY_SENDING');
  });

  it('schedule: business-time 18:00 → scheduled at 12:30 UTC, no recipients built yet', async () => {
    const { service, dispatch, row } = setup();
    const r = await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1', sendAt: '2026-10-12T18:00' },
      VIEWER,
    );
    expect(r.campaign.status).toBe('scheduled');
    expect((row.scheduledAt as Date).toISOString()).toBe(
      '2026-10-12T12:30:00.000Z',
    );
    expect(dispatch.buildRecipients).not.toHaveBeenCalled();
    expect(dispatch.enqueueRun).toHaveBeenCalledWith(ID, BIZ, row.scheduledAt);
  });

  it('a 22:00 schedule is refused with the window and the next start', async () => {
    const { service, row } = setup();
    let err: any;
    await service
      .sendCampaign(
        BIZ,
        ID,
        { idempotencyKey: 'attempt-one-1', sendAt: '2026-10-12T22:00' },
        VIEWER,
      )
      .catch((e) => (err = e));
    expect(err.response.code).toBe('CAMPAIGN_OUTSIDE_SEND_WINDOW');
    expect(err.response.details.window).toEqual({
      start: '10:00',
      end: '21:00',
    });
    expect(row.status).toBe('draft');
  });

  it('send now outside the window is refused (nothing moves)', async () => {
    jest.setSystemTime(new Date('2026-10-12T16:30:00Z')); // 22:00 IST
    const { service, row } = setup();
    expect(
      await codeOf(
        service.sendCampaign(
          BIZ,
          ID,
          { idempotencyKey: 'attempt-one-1' },
          VIEWER,
        ),
      ),
    ).toBe('CAMPAIGN_OUTSIDE_SEND_WINDOW');
    expect(row.status).toBe('draft');
  });

  it('re-scheduling a scheduled campaign moves its job', async () => {
    const { service, dispatch, row } = setup();
    await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1', sendAt: '2026-10-12T18:00' },
      VIEWER,
    );
    const first = row.scheduledAt as Date;
    await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-two-2', sendAt: '2026-10-12T19:00' },
      VIEWER,
    );
    expect(dispatch.removeScheduledRun).toHaveBeenCalledWith(ID, first);
    expect((row.scheduledAt as Date).toISOString()).toBe(
      '2026-10-12T13:30:00.000Z',
    );
  });

  it('no postal address → CAMPAIGN_SENDER_INCOMPLETE', async () => {
    const { service } = setup({ postalAddress: null });
    expect(
      await codeOf(
        service.sendCampaign(
          BIZ,
          ID,
          { idempotencyKey: 'attempt-one-1' },
          VIEWER,
        ),
      ),
    ).toBe('CAMPAIGN_SENDER_INCOMPLETE');
  });

  it('nobody reachable → CAMPAIGN_NO_RECIPIENTS with the exclusion counts', async () => {
    const { service } = setup({ willReceive: 0 });
    let err: any;
    await service
      .sendCampaign(BIZ, ID, { idempotencyKey: 'attempt-one-1' }, VIEWER)
      .catch((e) => (err = e));
    expect(err.response.code).toBe('CAMPAIGN_NO_RECIPIENTS');
    expect(err.response.details.excluded.noConsent).toBe(1);
  });

  it('the audit row carries counts and times, never contact details', async () => {
    const { service, audit } = setup();
    await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1' },
      VIEWER,
    );
    const rows = audit.mock.calls.map((c: any) => (c as any[])[0]?.data);
    expect(rows).toContainEqual(
      expect.objectContaining({
        action: 'campaign.send',
        details: { willReceive: 2, scheduledAt: null },
      }),
    );
    expect(JSON.stringify(rows)).not.toMatch(/@|\+91/);
  });
});

describe('CampaignService lifecycle', () => {
  beforeEach(() =>
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(NOW),
  );
  afterEach(() => jest.useRealTimers());

  it('unschedule → draft and the job is removed', async () => {
    const { service, dispatch, row } = setup();
    await service.sendCampaign(
      BIZ,
      ID,
      { idempotencyKey: 'attempt-one-1', sendAt: '2026-10-12T18:00' },
      VIEWER,
    );
    const at = row.scheduledAt;
    await service.unschedule(BIZ, ID, VIEWER);
    expect(row.status).toBe('draft');
    expect(row.idempotencyKey).toBeNull();
    expect(dispatch.removeScheduledRun).toHaveBeenCalledWith(ID, at);
  });

  it('resume after the feature was off: a never-fired schedule goes back to scheduled', async () => {
    const { service, row, dispatch } = setup({ status: 'paused' });
    row.pausedReason = 'FEATURE_DISABLED';
    row.scheduledAt = new Date('2026-10-12T12:30:00Z');
    await service.resume(BIZ, ID, VIEWER);
    expect(row).toMatchObject({ status: 'scheduled', pausedReason: null });
    expect(dispatch.enqueueRun).toHaveBeenCalledWith(
      ID,
      BIZ,
      row.scheduledAt,
      'run',
    );
  });

  it('resume of a campaign that is not paused is CAMPAIGN_NOT_EDITABLE', async () => {
    const { service } = setup({ status: 'sent' });
    expect(await codeOf(service.resume(BIZ, ID, VIEWER))).toBe(
      'CAMPAIGN_NOT_EDITABLE',
    );
  });

  it('a sending campaign cannot be deleted', async () => {
    const { service } = setup({ status: 'sending' });
    expect(await codeOf(service.deleteCampaign(BIZ, ID, 'u1'))).toBe(
      'CAMPAIGN_NOT_EDITABLE',
    );
  });

  it('only email campaigns can be created at launch', async () => {
    const { service } = setup();
    expect(
      await codeOf(
        service.createCampaign(
          BIZ,
          { name: 'x', subject: 's', body: 'b', channel: 'sms' },
          'u1',
        ),
      ),
    ).toBe('CAMPAIGN_CHANNEL_UNAVAILABLE');
  });

  it('settings that widen the window or lift a cap are refused', async () => {
    const { service } = setup();
    const base = {
      sendWindow: { start: '10:00', end: '21:00' },
      frequencyCap: { count: 2, days: 7 },
      dailyCap: 2000,
    };
    expect(
      await codeOf(
        service.updateSettings(
          BIZ,
          { ...base, sendWindow: { start: '06:00', end: '23:00' } },
          VIEWER,
        ),
      ),
    ).toBe('CAMPAIGN_SETTINGS_INVALID');
    expect(
      await codeOf(
        service.updateSettings(
          BIZ,
          { ...base, replyTo: 'not-an-email' },
          VIEWER,
        ),
      ),
    ).toBe('CAMPAIGN_SETTINGS_INVALID');
  });
});

describe('CampaignService.getCampaign: came back (UI-4e funnel)', () => {
  it('is null before sending started, with no return query', async () => {
    const { service, prisma } = setup();
    prisma.$queryRaw = jest.fn(async () => [{ customers: 9, open: false }]);
    const res = await service.getCampaign(BIZ, ID);
    expect(res.cameBack).toBeNull();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('after sending started, counts returns for this business and campaign', async () => {
    const { service, prisma, row } = setup({ status: 'sent' });
    row.sendStartedAt = new Date('2026-10-01T05:00:00Z');
    prisma.$queryRaw = jest.fn(async () => [{ customers: 4, open: true }]);
    const res = await service.getCampaign(BIZ, ID);
    expect(res.cameBack).toEqual({ days: 14, customers: 4, open: true });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const q = prisma.$queryRaw.mock.calls[0][0];
    expect(q.values.filter((v: unknown) => v === BIZ)).toHaveLength(2);
    expect(q.values).toContain(ID);
  });
});
