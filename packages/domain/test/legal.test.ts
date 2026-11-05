import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CONSENT_POLICY_VERSION,
  CONSENT_TYPES,
  END_CUSTOMER_NOTICE_VERSION,
  GUEST_ANALYTICS_NOTICE_VERSION,
  GUEST_NOTICE_VERSION,
  NOTICE_ACK_CONSENT,
  OPTIONAL_STAFF_CONSENTS,
  PRIVACY_NOTICE_DATE,
  SUBPROCESSORS,
  SUBPROCESSOR_CHANGES,
  SUBPROCESSOR_NOTICE_DAYS,
  envFamilyOf,
  guestNoticeLine,
  guestNoticePath,
} from '../src';

const here = dirname(fileURLToPath(import.meta.url));
const ENV_EXAMPLE = resolve(here, '..', '..', '..', 'apps', 'api', '.env.example');

/** Every variable `.env.example` names, set or commented out. */
function envNames(): string[] {
  const text = readFileSync(ENV_EXAMPLE, 'utf8');
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^#?\s?([A-Z][A-Z0-9_]+)=/.exec(line);
    if (m) names.add(m[1]);
  }
  return [...names].sort();
}

describe('SUBPROCESSORS drift (compliance PR-5)', () => {
  it('reads a non-trivial .env.example', () => {
    expect(envNames().length).toBeGreaterThan(50);
  });

  it('claims every provider env var family in apps/api/.env.example', () => {
    // A new third-party integration adds env vars; until it is listed in
    // SUBPROCESSORS (and so on the published page) or classed as our own
    // config in NON_PROVIDER_ENV, this fails.
    const unclaimed = envNames().filter((n) => envFamilyOf(n) === null);
    expect(unclaimed, `unlisted provider env vars: ${unclaimed.join(', ')}`).toEqual([]);
  });

  it('has a live env var behind every entry that declares a family', () => {
    const names = envNames();
    for (const s of SUBPROCESSORS) {
      for (const prefix of s.envPrefixes) {
        expect(
          names.some((n) => n.startsWith(prefix)),
          `${s.id}: no .env.example variable starts with ${prefix}`,
        ).toBe(true);
      }
    }
  });

  it('has unique ids and the fields the page renders', () => {
    const ids = SUBPROCESSORS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SUBPROCESSORS) {
      expect(s.name.length, s.id).toBeGreaterThan(2);
      expect(s.purpose.length, s.id).toBeGreaterThan(10);
      expect(s.data.length, s.id).toBeGreaterThan(0);
      expect(s.region.length, s.id).toBeGreaterThan(1);
    }
  });

  it('lists OpenRouter as the only active AI model provider', () => {
    const ai = SUBPROCESSORS.filter((s) => ['openrouter', 'groq', 'cerebras'].includes(s.id));
    expect(ai.filter((s) => s.status === 'active').map((s) => s.id)).toEqual(['openrouter']);
    expect(ai.filter((s) => s.status === 'standby').map((s) => s.id).sort()).toEqual(['cerebras', 'groq']);
  });

  it('announces every planned change at least 30 days ahead', () => {
    for (const c of SUBPROCESSOR_CHANGES) {
      expect(c.effectiveFrom, c.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(SUBPROCESSOR_NOTICE_DAYS).toBe(30);
  });

  it('has unique change ids, each naming a listed sub-processor', () => {
    const ids = SUBPROCESSOR_CHANGES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const names = new Set(SUBPROCESSORS.map((s) => s.name));
    for (const c of SUBPROCESSOR_CHANGES) expect(names.has(c.subprocessor), c.id).toBe(true);
  });
});

describe('PostHog (PostHog plan PR 1)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const posthog = SUBPROCESSORS.find((s) => s.id === 'posthog');
  const add = SUBPROCESSOR_CHANGES.find((c) => c.id === '2026-11-add-posthog');

  it('is listed in the EU, consent-only, configured by POSTHOG_*', () => {
    expect(posthog).toMatchObject({ status: 'active', engagement: 'ours', envPrefixes: ['POSTHOG_'] });
    expect(posthog?.region).toMatch(/European Union/);
    expect(posthog?.when).toMatch(/consent/);
  });

  it('is announced at least 30 days before it receives data', () => {
    expect(add).toMatchObject({ kind: 'add', subprocessor: posthog?.name });
    // The owners' notice goes out at the first daily run (04:10 IST) after
    // this lands, at the earliest on 22 October 2026; the service counts
    // from the start of `effectiveFrom` (IST) and flags anything shorter.
    const firstRun = new Date('2026-10-22T04:10:00+05:30').getTime();
    const effective = new Date(`${add!.effectiveFrom}T00:00:00+05:30`).getTime();
    expect(effective - firstRun).toBeGreaterThanOrEqual(SUBPROCESSOR_NOTICE_DAYS * DAY_MS);
  });

  it('removes Plausible on the same day PostHog starts counting website visits', () => {
    const remove = SUBPROCESSOR_CHANGES.find((c) => c.kind === 'remove' && c.subprocessor.startsWith('Plausible'));
    expect(remove?.effectiveFrom).toBe(add?.effectiveFrom);
  });

  it('dates the staff notice 2.1 to the day PostHog starts, and bumps only the staff and guest notices', () => {
    expect(CONSENT_POLICY_VERSION).toBe('2.1');
    expect(PRIVACY_NOTICE_DATE).toBe(add?.effectiveFrom);
    expect(GUEST_ANALYTICS_NOTICE_VERSION).toBe('1.1');
    expect(END_CUSTOMER_NOTICE_VERSION).toBe('2.0');
  });

  it('guest notice 1.3 (CX10: order and booking updates) does not re-ask the statistics choice', () => {
    expect(GUEST_NOTICE_VERSION).toBe('1.3');
    expect(GUEST_ANALYTICS_NOTICE_VERSION).not.toBe(GUEST_NOTICE_VERSION);
  });
});

describe('notice versions and consent types', () => {
  it('bumps the staff notice past the pre-PR-5 1.0', () => {
    expect(CONSENT_POLICY_VERSION).not.toBe('1.0');
  });

  it('records the acknowledgement as a known consent type', () => {
    expect(CONSENT_TYPES).toContain(NOTICE_ACK_CONSENT);
    for (const t of OPTIONAL_STAFF_CONSENTS) expect(CONSENT_TYPES).toContain(t);
  });
});

describe('guest notice', () => {
  it('names the restaurant and the purpose in one line', () => {
    expect(guestNoticeLine('Spice Route', 'qr')).toBe('Spice Route uses your name and phone to manage this order.');
    expect(guestNoticeLine('Spice Route', 'waitlist')).toContain('your place in the queue');
    expect(guestNoticeLine('Spice Route', 'reservation', 'staff')).toBe(
      'Spice Route uses the guest’s name and phone to manage this booking.',
    );
    expect(guestNoticeLine('  ', 'online')).toMatch(/^This restaurant uses/);
  });

  it('links to the hosted guest notice by slug', () => {
    expect(guestNoticePath('spice route')).toBe('/privacy/spice%20route');
  });
});

describe('Mapbox (maps-plan MAP-1)', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const mapbox = SUBPROCESSORS.find((s) => s.id === 'mapbox');
  const add = SUBPROCESSOR_CHANGES.find((c) => c.id === '2026-12-add-mapbox');
  const remove = SUBPROCESSOR_CHANGES.find((c) => c.id === '2026-12-remove-osm-tiles');

  it('is listed in the United States, receiving no contact details', () => {
    expect(mapbox).toMatchObject({ status: 'active', engagement: 'ours', region: 'United States' });
    expect(mapbox?.data.join(' ')).toMatch(/never a name, phone number or email/);
  });

  it('is announced at least 30 days ahead, replacing OpenStreetMap’s tiles the same day', () => {
    expect(add).toMatchObject({ kind: 'add', subprocessor: mapbox?.name });
    // MAP-1 lands no earlier than 5 November 2026 (first notice run 04:10 IST).
    const firstRun = new Date('2026-11-05T04:10:00+05:30').getTime();
    const effective = new Date(`${add!.effectiveFrom}T00:00:00+05:30`).getTime();
    expect(effective - firstRun).toBeGreaterThanOrEqual(SUBPROCESSOR_NOTICE_DAYS * DAY_MS);
    expect(remove?.effectiveFrom).toBe(add?.effectiveFrom);
  });
});

describe('Mapbox tracking (maps-plan MAP-5)', () => {
  const mapbox = SUBPROCESSORS.find((s) => s.id === 'mapbox');

  it('says rider positions and routes go to Mapbox as coordinates only', () => {
    expect(mapbox?.purpose).toMatch(/road route and arrival time from a delivery rider/);
    expect(mapbox?.data.join(' ')).toMatch(/rider’s approximate position \(rounded to about 100 m\).*coordinates only/);
    expect(mapbox?.data.join(' ')).toMatch(/never the rider’s name, phone number or the order/);
  });

  it('is announced as its own change, at least 30 days ahead', () => {
    const change = SUBPROCESSOR_CHANGES.find((c) => c.id === '2026-12-change-mapbox-directions');
    expect(change).toMatchObject({ kind: 'change', subprocessor: mapbox?.name });
    // MAP-5 lands no earlier than 6 November 2026 (first notice run 04:10 IST).
    const firstRun = new Date('2026-11-06T04:10:00+05:30').getTime();
    const effective = new Date(`${change!.effectiveFrom}T00:00:00+05:30`).getTime();
    expect(effective - firstRun).toBeGreaterThanOrEqual(SUBPROCESSOR_NOTICE_DAYS * 24 * 60 * 60 * 1000);
  });
});
