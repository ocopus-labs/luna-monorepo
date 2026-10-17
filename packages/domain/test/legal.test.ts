import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CONSENT_POLICY_VERSION,
  CONSENT_TYPES,
  INTERIM_RETENTION,
  NOTICE_ACK_CONSENT,
  OPTIONAL_STAFF_CONSENTS,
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

describe('interim retention table', () => {
  it('has rows the privacy page can render', () => {
    expect(INTERIM_RETENTION.length).toBeGreaterThan(8);
    for (const r of INTERIM_RETENTION) {
      expect(r.data.length).toBeGreaterThan(3);
      expect(r.rule.length).toBeGreaterThan(1);
    }
  });
});
