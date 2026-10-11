import {
  allowanceTimezone,
  nextLocalMidnight,
  periodFor,
  personLimitOf,
} from './allowance-period';
import { endedByCeiling, turnTokens, turnTooLargeParts } from './turn-ceiling';

const paid = (aiMessages = 1000) => ({
  entitled: 'paid' as const,
  subscriptionId: 'sub-1',
  trialEndsAt: null,
  limits: { aiMessages },
});

describe('allowance period (BE-AI-05)', () => {
  it('resets on the 1st at local midnight in the business timezone', () => {
    // 1 Nov 00:10 IST = 31 Oct 18:40 UTC: already November locally.
    const p = periodFor(
      paid(),
      'Asia/Kolkata',
      new Date('2026-10-31T18:40:00Z'),
    );
    expect(p.key).toBe('2026-11');
    expect(p.start.toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(p.end.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(p.planLimit).toBe(1000);
  });

  it('a minute before local midnight is still the old month', () => {
    const p = periodFor(
      paid(),
      'Asia/Kolkata',
      new Date('2026-10-31T18:29:00Z'),
    );
    expect(p.key).toBe('2026-10');
    expect(p.end.toISOString()).toBe('2026-10-31T18:30:00.000Z');
  });

  it('rolls December into January', () => {
    const p = periodFor(
      paid(),
      'Asia/Kolkata',
      new Date('2026-12-15T06:00:00Z'),
    );
    expect(p.key).toBe('2026-12');
    expect(p.end.toISOString()).toBe('2026-12-31T18:30:00.000Z');
  });

  it('a trial is one period ending with the trial', () => {
    const trialEndsAt = new Date('2026-10-20T10:00:00Z');
    const p = periodFor(
      {
        entitled: 'trial',
        subscriptionId: 'sub-t',
        trialEndsAt,
        limits: { aiMessages: 150 },
      },
      'Asia/Kolkata',
      new Date('2026-10-11T06:00:00Z'),
    );
    expect(p).toMatchObject({
      key: 'trial:sub-t',
      planLimit: 150,
      end: trialEndsAt,
    });
  });

  it('a trial without a usable end keeps its own key and ends with the month', () => {
    const p = periodFor(
      {
        entitled: 'trial',
        subscriptionId: 'sub-t',
        trialEndsAt: null,
        limits: { aiMessages: 150 },
      },
      'Asia/Kolkata',
      new Date('2026-10-11T06:00:00Z'),
    );
    expect(p.key).toBe('trial:sub-t');
    expect(p.end.toISOString()).toBe('2026-10-31T18:30:00.000Z');
  });

  it('falls back to IST for no zone, the UTC column default, or an invalid zone', () => {
    expect(allowanceTimezone(null)).toBe('Asia/Kolkata');
    expect(allowanceTimezone('UTC')).toBe('Asia/Kolkata');
    expect(allowanceTimezone('Mars/Olympus')).toBe('Asia/Kolkata');
    expect(allowanceTimezone('Asia/Dubai')).toBe('Asia/Dubai');
  });

  it('uses the business zone when it has one', () => {
    // 1 Nov 00:10 in Dubai (UTC+4) = 31 Oct 20:10 UTC.
    const p = periodFor(paid(), 'Asia/Dubai', new Date('2026-10-31T20:10:00Z'));
    expect(p.key).toBe('2026-11');
  });

  it('the person limit is the tighter of owner and platform', () => {
    expect(personLimitOf(100, null)).toBe(100);
    expect(personLimitOf(null, 50)).toBe(50);
    expect(personLimitOf(100, 50)).toBe(50);
    expect(personLimitOf(null, null)).toBeNull();
  });

  it('the person limit resets at the next local midnight', () => {
    expect(
      nextLocalMidnight(
        new Date('2026-10-11T20:00:00Z'),
        'Asia/Kolkata',
      ).toISOString(),
    ).toBe('2026-10-12T18:30:00.000Z');
  });
});

describe('per-turn token ceiling (BE-AI-07)', () => {
  it('sums the steps, preferring the reported total', () => {
    expect(
      turnTokens([
        { usage: { totalTokens: 25_000 } },
        { usage: { inputTokens: 20_000, outputTokens: 500 } },
        {},
      ]),
    ).toBe(45_500);
  });

  it('marks only a run the ceiling ended', () => {
    expect(
      endedByCeiling({
        ceilingHit: true,
        approvalPending: false,
        aborted: false,
      }),
    ).toBe(true);
    expect(
      endedByCeiling({
        ceilingHit: false,
        approvalPending: false,
        aborted: false,
      }),
    ).toBe(false);
    // Paused for an approval: the turn is waiting, not too large.
    expect(
      endedByCeiling({
        ceilingHit: true,
        approvalPending: true,
        aborted: false,
      }),
    ).toBe(false);
    // Stopped by the operator.
    expect(
      endedByCeiling({
        ceilingHit: true,
        approvalPending: false,
        aborted: true,
      }),
    ).toBe(false);
  });

  it('emits a persisted data part and a coded error', () => {
    const { dataPart, errorText } = turnTooLargeParts();
    expect(dataPart.type).toBe('data-turn-error');
    expect(dataPart.data.code).toBe('TURN_TOO_LARGE');
    expect(JSON.parse(errorText)).toMatchObject({ code: 'TURN_TOO_LARGE' });
  });
});
