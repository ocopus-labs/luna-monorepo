import { describe, expect, it } from 'vitest';
import {
  ordinal,
  parseWaitlistTracker,
  waitlistClock,
  waitlistDetail,
  waitlistEnded,
  waitlistHeadline,
  waitlistPollMs,
} from '../src/tables/waitlist-tracker';

const tracker = (entry: Record<string, unknown> = {}, business: Record<string, unknown> = {}) =>
  parseWaitlistTracker({
    entry: {
      status: 'waiting',
      position: 3,
      partySize: 4,
      estimatedWaitMinutes: 15,
      joinedAt: '2026-10-11T14:42:00.000Z',
      notifiedAt: null,
      seatedAt: null,
      ...entry,
    },
    business: { name: 'Chai Point', slug: 'chai-point', logo: null, palette: 'graphite', timezone: 'Asia/Kolkata', ...business },
  });

describe('waitlist tracker (brief §5.2)', () => {
  it('parses the BE-PUB-09 shape and keeps nothing else', () => {
    const t = parseWaitlistTracker({
      entry: { status: 'waiting', position: 2, partySize: 3, joinedAt: '2026-10-11T14:42:00.000Z', customerName: 'Ravi' },
      business: { name: 'Chai Point', slug: 'cp', palette: 'nope', timezone: '' },
    });
    expect(t.entry).toEqual({
      status: 'waiting',
      position: 2,
      partySize: 3,
      estimatedWaitMinutes: null,
      joinedAt: '2026-10-11T14:42:00.000Z',
      notifiedAt: null,
      seatedAt: null,
    });
    expect(t.business.palette).toBe('ledger');
    expect(t.business.timezone).toBe('Asia/Kolkata');
    expect(JSON.stringify(t)).not.toContain('Ravi');
  });

  it('ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ]);
  });

  it('headline and detail per state', () => {
    expect(waitlistHeadline(tracker())).toBe('You’re 3rd in line');
    expect(waitlistDetail(tracker())).toBe('About 15 min · party of 4');
    expect(waitlistDetail(tracker({ estimatedWaitMinutes: null }))).toBe('Party of 4');
    expect(waitlistHeadline(tracker({ position: 1 }))).toBe('You’re next');
    expect(waitlistDetail(tracker({ position: 1 }))).toContain('stay close to the entrance');
    expect(waitlistHeadline(tracker({ status: 'notified' }))).toBe('Your table is ready');
    expect(waitlistHeadline(tracker({ status: 'seated' }))).toBe('You’re seated. Enjoy your meal');
    for (const status of ['cancelled', 'no_show']) {
      expect(waitlistHeadline(tracker({ status }))).toBe('This waitlist spot has ended');
    }
  });

  it('times in the business zone', () => {
    // 14:42 UTC = 8:12 pm IST.
    expect(waitlistClock('2026-10-11T14:42:00.000Z', 'Asia/Kolkata')).toBe('8:12 pm');
  });

  it('polls 15 s, 30 s hidden until notified, never once ended (D12)', () => {
    expect(waitlistPollMs(tracker(), false)).toBe(15_000);
    expect(waitlistPollMs(tracker(), true)).toBe(30_000);
    expect(waitlistPollMs(tracker({ status: 'notified' }), false)).toBe(15_000);
    expect(waitlistPollMs(tracker({ status: 'notified' }), true)).toBeNull();
    for (const status of ['seated', 'cancelled', 'no_show']) {
      expect(waitlistEnded(tracker({ status }))).toBe(true);
      expect(waitlistPollMs(tracker({ status }), false)).toBeNull();
    }
  });
});
