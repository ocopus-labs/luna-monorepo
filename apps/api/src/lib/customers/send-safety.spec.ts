/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import {
  campaignSettingsError,
  DEFAULT_CAMPAIGN_SETTINGS,
  isInsideSendWindow,
  nextSendWindowStart,
  parseBusinessWallClock,
  readCampaignSettings,
  recipientExclusion,
  scheduleRefusal,
  sendDayKey,
} from './send-safety';

/**
 * Send safety (customers-brief D14, §10): the business-time send window, the
 * frequency cap, the daily-cap day key and the schedule rules.
 */
const TZ = 'Asia/Kolkata';
const W = { start: '10:00', end: '21:00' };
/** `HH:mm` IST on 12 Oct 2026 as a UTC instant (IST = UTC+5:30). */
const ist = (hhmm: string, day = '2026-10-12') =>
  new Date(`${day}T${hhmm}:00+05:30`);

describe('send window (business time)', () => {
  it('is inside from the start up to, not including, the end', () => {
    expect(isInsideSendWindow(ist('09:59'), TZ, W)).toBe(false);
    expect(isInsideSendWindow(ist('10:00'), TZ, W)).toBe(true);
    expect(isInsideSendWindow(ist('20:59'), TZ, W)).toBe(true);
    expect(isInsideSendWindow(ist('21:00'), TZ, W)).toBe(false);
    expect(isInsideSendWindow(ist('22:00'), TZ, W)).toBe(false);
  });

  it('reads the wall clock in the business timezone, not the server', () => {
    // 05:00 UTC is 10:30 in Kolkata but 01:00 in New York.
    const at = new Date('2026-10-12T05:00:00Z');
    expect(isInsideSendWindow(at, TZ, W)).toBe(true);
    expect(isInsideSendWindow(at, 'America/New_York', W)).toBe(false);
  });

  it('the next window start is now inside, today before it, tomorrow after it', () => {
    const inside = ist('12:00');
    expect(nextSendWindowStart(inside, TZ, W)).toBe(inside);
    expect(nextSendWindowStart(ist('07:15'), TZ, W).toISOString()).toBe(
      ist('10:00').toISOString(),
    );
    expect(nextSendWindowStart(ist('22:30'), TZ, W).toISOString()).toBe(
      ist('10:00', '2026-10-13').toISOString(),
    );
  });

  it('counts the daily cap on the business-time day', () => {
    // 23:30 IST on the 12th is 18:00 UTC on the 12th; 00:30 IST on the 13th
    // is still the 12th in UTC but the 13th for the business.
    expect(sendDayKey(ist('23:30'), TZ)).toBe('2026-10-12');
    expect(sendDayKey(ist('00:30', '2026-10-13'), TZ)).toBe('2026-10-13');
  });
});

describe('schedule input', () => {
  const now = ist('09:00');

  it('parses a business wall clock to the right instant', () => {
    expect(parseBusinessWallClock('2026-10-12T18:00', TZ)?.toISOString()).toBe(
      '2026-10-12T12:30:00.000Z',
    );
  });

  it('refuses malformed input', () => {
    expect(parseBusinessWallClock('2026-10-12 18:00', TZ)).toBeNull();
    expect(parseBusinessWallClock('2026-13-01T18:00', TZ)).toBeNull();
    expect(parseBusinessWallClock('2026-10-12T25:00', TZ)).toBeNull();
  });

  it('refuses a time that does not exist (DST gap)', () => {
    // US spring-forward 2027-03-14: 02:30 never happens in New York.
    expect(
      parseBusinessWallClock('2027-03-14T02:30', 'America/New_York'),
    ).toBeNull();
  });

  it('a 22:00 schedule is refused with CAMPAIGN_OUTSIDE_SEND_WINDOW', () => {
    const at = parseBusinessWallClock('2026-10-12T22:00', TZ);
    expect(scheduleRefusal(at, now, TZ, W)).toBe(
      'CAMPAIGN_OUTSIDE_SEND_WINDOW',
    );
  });

  it('18:00 later today is fine; the past and > 90 days ahead are not', () => {
    expect(
      scheduleRefusal(
        parseBusinessWallClock('2026-10-12T18:00', TZ),
        now,
        TZ,
        W,
      ),
    ).toBeNull();
    expect(
      scheduleRefusal(
        parseBusinessWallClock('2026-10-11T18:00', TZ),
        now,
        TZ,
        W,
      ),
    ).toBe('CAMPAIGN_SCHEDULE_INVALID');
    expect(
      scheduleRefusal(
        parseBusinessWallClock('2027-02-01T12:00', TZ),
        now,
        TZ,
        W,
      ),
    ).toBe('CAMPAIGN_SCHEDULE_INVALID');
    expect(scheduleRefusal(null, now, TZ, W)).toBe('CAMPAIGN_SCHEDULE_INVALID');
  });
});

describe('campaign settings bounds (can tighten, never remove)', () => {
  const ok = { ...DEFAULT_CAMPAIGN_SETTINGS };

  it('accepts the defaults and the widest email window 08:00-22:00', () => {
    expect(campaignSettingsError(ok)).toBeNull();
    expect(
      campaignSettingsError({
        ...ok,
        sendWindow: { start: '08:00', end: '22:00' },
      }),
    ).toBeNull();
  });

  it('refuses a window outside 08:00-22:00, inverted, or under an hour', () => {
    expect(
      campaignSettingsError({
        ...ok,
        sendWindow: { start: '07:00', end: '21:00' },
      }),
    ).toBe('sendWindow');
    expect(
      campaignSettingsError({
        ...ok,
        sendWindow: { start: '10:00', end: '23:00' },
      }),
    ).toBe('sendWindow');
    expect(
      campaignSettingsError({
        ...ok,
        sendWindow: { start: '18:00', end: '10:00' },
      }),
    ).toBe('sendWindow');
    expect(
      campaignSettingsError({
        ...ok,
        sendWindow: { start: '10:00', end: '10:30' },
      }),
    ).toBe('sendWindow');
  });

  it('refuses a looser frequency cap or daily cap', () => {
    expect(
      campaignSettingsError({ ...ok, frequencyCap: { count: 3, days: 7 } }),
    ).toBe('frequencyCap.count');
    expect(
      campaignSettingsError({ ...ok, frequencyCap: { count: 2, days: 3 } }),
    ).toBe('frequencyCap.days');
    expect(
      campaignSettingsError({ ...ok, frequencyCap: { count: 1, days: 14 } }),
    ).toBeNull();
    expect(campaignSettingsError({ ...ok, dailyCap: 2001 })).toBe('dailyCap');
    expect(campaignSettingsError({ ...ok, dailyCap: 0 })).toBe('dailyCap');
    expect(campaignSettingsError({ ...ok, dailyCap: 500 })).toBeNull();
  });

  it('a hand-edited stored row cannot widen anything: out-of-bounds values fall back', () => {
    const s = readCampaignSettings({
      campaigns: {
        sendWindow: { start: '00:00', end: '23:59' },
        frequencyCap: { count: 50, days: 1 },
        dailyCap: 1e6,
      },
    });
    expect(s.sendWindow).toEqual({ start: '10:00', end: '21:00' });
    expect(s.frequencyCap).toEqual({ count: 2, days: 7 });
  });

  it('missing settings read as the D14 defaults', () => {
    expect(readCampaignSettings({})).toEqual(DEFAULT_CAMPAIGN_SETTINGS);
    expect(readCampaignSettings(null).dailyCap).toBe(2000);
  });
});

describe('recipient eligibility at send time', () => {
  const live = {
    status: 'active',
    erasedAt: null,
    mergedIntoId: null,
    hasEmail: true,
  };
  const base = {
    customer: live,
    consentState: 'granted',
    recentSends: 0,
    frequencyCap: 2,
  };

  it('sends to a live customer with an email and granted consent', () => {
    expect(recipientExclusion(base)).toBeNull();
  });

  it('only granted consent receives marketing', () => {
    expect(recipientExclusion({ ...base, consentState: null })).toBe(
      'no_consent',
    );
    expect(recipientExclusion({ ...base, consentState: 'withdrawn' })).toBe(
      'no_consent',
    );
    expect(recipientExclusion({ ...base, consentState: 'unsubscribed' })).toBe(
      'unsubscribed',
    );
  });

  it('no email, erased, merged or inactive customers are excluded', () => {
    expect(
      recipientExclusion({ ...base, customer: { ...live, hasEmail: false } }),
    ).toBe('no_email');
    expect(
      recipientExclusion({
        ...base,
        customer: { ...live, erasedAt: new Date() },
      }),
    ).toBe('inactive');
    expect(
      recipientExclusion({ ...base, customer: { ...live, mergedIntoId: 'x' } }),
    ).toBe('inactive');
    expect(
      recipientExclusion({
        ...base,
        customer: { ...live, status: 'inactive' },
      }),
    ).toBe('inactive');
    expect(recipientExclusion({ ...base, customer: null })).toBe('inactive');
  });

  it('the frequency cap stops the third message in the window', () => {
    expect(recipientExclusion({ ...base, recentSends: 1 })).toBeNull();
    expect(recipientExclusion({ ...base, recentSends: 2 })).toBe(
      'frequency_cap',
    );
  });
});
