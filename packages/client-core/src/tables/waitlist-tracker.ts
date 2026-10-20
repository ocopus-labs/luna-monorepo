import { unwrap } from '@ocopus/contract';
import { DEFAULT_BUSINESS_PALETTE, isBusinessPalette, type BusinessPalette } from '@ocopus/domain/browser';
import { formatUserTime } from '../format/date';
import type { PolicyClient } from '../http/clients';

/**
 * The guest's waitlist tracker (`/waitlist/track/:token`, PRD 19 PUB-FR-26,
 * public-display-tracking-brief §5.2). The API answers with the spot and the
 * business's public identity only (BE-PUB-09): never the guest's name, phone
 * or the staff notes. Pure helpers, so the copy and the polling are unit
 * tested.
 */

export type WaitlistTrackStatus = 'waiting' | 'notified' | 'seated' | 'cancelled' | 'no_show';

export interface WaitlistTracker {
  readonly entry: {
    readonly status: WaitlistTrackStatus;
    readonly position: number;
    readonly partySize: number;
    readonly estimatedWaitMinutes: number | null;
    readonly joinedAt: string;
    readonly notifiedAt: string | null;
    readonly seatedAt: string | null;
  };
  readonly business: {
    readonly name: string;
    readonly slug: string;
    readonly logo: string | null;
    readonly palette: BusinessPalette;
    readonly timezone: string;
  };
}

const STATUSES: readonly WaitlistTrackStatus[] = ['waiting', 'notified', 'seated', 'cancelled', 'no_show'];

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const int = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;

export function parseWaitlistTracker(raw: unknown): WaitlistTracker {
  const r = rec(raw);
  const e = rec(r.entry);
  const b = rec(r.business);
  const status = STATUSES.includes(e.status as WaitlistTrackStatus)
    ? (e.status as WaitlistTrackStatus)
    : 'waiting';
  const wait = e.estimatedWaitMinutes;
  return {
    entry: {
      status,
      position: Math.max(1, int(e.position, 1)),
      partySize: Math.max(1, int(e.partySize, 1)),
      estimatedWaitMinutes: typeof wait === 'number' && wait > 0 ? Math.round(wait) : null,
      joinedAt: typeof e.joinedAt === 'string' ? e.joinedAt : new Date(0).toISOString(),
      notifiedAt: strOrNull(e.notifiedAt),
      seatedAt: strOrNull(e.seatedAt),
    },
    business: {
      name: typeof b.name === 'string' ? b.name : '',
      slug: typeof b.slug === 'string' ? b.slug : '',
      logo: strOrNull(b.logo),
      palette: isBusinessPalette(b.palette) ? b.palette : DEFAULT_BUSINESS_PALETTE,
      timezone: typeof b.timezone === 'string' && b.timezone ? b.timezone : 'Asia/Kolkata',
    },
  };
}

/**
 * Reads `public/waitlist/:token` (CX1): the same tracker as the older
 * `waitlist/track/:token`, under `public/` so the guest host's API proxy
 * forwards it when the page is served there (`/w/<token>`).
 */
export async function fetchWaitlistTracker(c: PolicyClient, token: string): Promise<WaitlistTracker> {
  return parseWaitlistTracker(
    await unwrap(c.api.GET('/api/v1/public/waitlist/{token}', { params: { path: { token } } })),
  );
}

/** `1st`, `2nd`, `3rd`, `4th` … `11th`, `12th`, `13th`, `21st`. */
export function ordinal(n: number): string {
  const v = Math.abs(Math.trunc(n));
  const teen = v % 100;
  if (teen >= 11 && teen <= 13) return `${v}th`;
  switch (v % 10) {
    case 1:
      return `${v}st`;
    case 2:
      return `${v}nd`;
    case 3:
      return `${v}rd`;
    default:
      return `${v}th`;
  }
}

/** The spot has ended: the tracker stops polling. */
export function waitlistEnded(t: Pick<WaitlistTracker, 'entry'>): boolean {
  return t.entry.status === 'seated' || t.entry.status === 'cancelled' || t.entry.status === 'no_show';
}

/** The H1: one sentence about the spot (brief §5.2). */
export function waitlistHeadline(t: Pick<WaitlistTracker, 'entry'>): string {
  switch (t.entry.status) {
    case 'notified':
      return 'Your table is ready';
    case 'seated':
      return 'You’re seated. Enjoy your meal';
    case 'cancelled':
    case 'no_show':
      return 'This waitlist spot has ended';
    default:
      return t.entry.position <= 1 ? 'You’re next' : `You’re ${ordinal(t.entry.position)} in line`;
  }
}

/** `8:12 pm` in the business's zone. */
export function waitlistClock(iso: string, timeZone: string): string {
  return formatUserTime(iso, { timeZone, dateFormat: 'DD/MM/YYYY', timeFormat: '12h' });
}

/** The line under the headline. */
export function waitlistDetail(t: WaitlistTracker): string {
  const party = `party of ${t.entry.partySize}`;
  switch (t.entry.status) {
    case 'notified':
      return 'Please come to the host stand.';
    case 'seated':
      return '';
    case 'cancelled':
    case 'no_show':
      return 'Ask the host if you’d like to join again.';
    default:
      if (t.entry.position <= 1) return `Please stay close to the entrance · ${party}`;
      return t.entry.estimatedWaitMinutes
        ? `About ${t.entry.estimatedWaitMinutes} min · ${party}`
        : `Party of ${t.entry.partySize}`;
  }
}

/**
 * How often the tracker polls (brief §5.2, D12): 15 s while the guest waits;
 * 30 s in a hidden tab until the table is ready, so the alert can fire on
 * return; paused while hidden once notified (resumed on return); never once
 * the spot has ended.
 */
export function waitlistPollMs(t: Pick<WaitlistTracker, 'entry'> | null, hidden: boolean): number | null {
  if (!t) return hidden ? 30_000 : 15_000;
  if (waitlistEnded(t)) return null;
  if (hidden) return t.entry.status === 'notified' ? null : 30_000;
  return 15_000;
}
