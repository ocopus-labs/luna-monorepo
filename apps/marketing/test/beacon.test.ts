import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHOICE_KEY, COOKIELESS, beacon, readChoice } from '../src/scripts/beacon';

/**
 * The site's PostHog beacon and its question (PostHog plan PR 5):
 * cookieless until the visitor allows more, then the random id the
 * question kept; the page path and allowlisted UTM keys only; a
 * CORS-simple `sendBeacon`; the question's script under 0.5 KB.
 */

const PAGE = {
  utm_source: 'news',
  $current_url: 'https://example.in/pricing',
  $host: 'example.in',
  $pathname: '/pricing',
  $referring_domain: 'www.google.com',
  $raw_user_agent: 'Mozilla/5.0 Test',
  $process_person_profile: false,
};

function stubs(stored?: string) {
  const sendBeacon = vi.fn(() => true);
  const data: Record<string, string> = stored === undefined ? {} : { [CHOICE_KEY]: stored };
  vi.stubGlobal('navigator', { sendBeacon });
  vi.stubGlobal('localStorage', data);
  const sent = () =>
    (sendBeacon.mock.calls as unknown as [string, string][]).map(([url, body]) => ({
      url,
      json: JSON.parse(body),
    }));
  return { sendBeacon, data, sent };
}

afterEach(() => vi.unstubAllGlobals());

describe('marketing beacon', () => {
  it('sends nothing without a key', () => {
    const { sendBeacon } = stubs();
    beacon(undefined, 'https://p.example.in/i/v0/e/', undefined, PAGE)('$pageview');
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it('is cookieless without an id: the sentinel, no person, the page properties', () => {
    const { sent } = stubs();
    beacon('phc_site', 'https://p.example.in/i/v0/e/', false, PAGE)('cta_click', {
      placement: 'hero',
      plan: 'pro',
    });
    const { url, json } = sent()[0]!;
    expect(url).toBe('https://p.example.in/i/v0/e/');
    expect(json).toEqual({
      token: 'phc_site',
      event: 'cta_click',
      distinct_id: COOKIELESS,
      properties: { placement: 'hero', plan: 'pro', ...PAGE, $cookieless_mode: true },
    });
  });

  it('with the kept id: that id, still no person profile, not cookieless', () => {
    const { sent } = stubs();
    beacon('phc_site', 'https://p.example.in/i/v0/e/', 'a1b2', PAGE)('faq_open', { id: 'gst' });
    const { json } = sent()[0]!;
    expect(json.distinct_id).toBe('a1b2');
    expect(json.properties.$process_person_profile).toBe(false);
    expect(json.properties.$cookieless_mode).toBe(false);
  });

  it('reads a stored, broken, missing or blocked choice', () => {
    stubs(JSON.stringify({ v: '2.1', granted: true, id: 'x' }));
    expect(readChoice()).toEqual({ v: '2.1', granted: true, id: 'x' });
    stubs('{nope');
    expect(readChoice()).toBeNull();
    stubs();
    expect(readChoice()).toBeNull();
    vi.stubGlobal('localStorage', undefined);
    expect(readChoice()).toBeNull();
  });
});

describe('the site script wires it (src/scripts/site.ts)', () => {
  const site = readFileSync(new URL('../src/scripts/site.ts', import.meta.url), 'utf8');
  it('uses the kept id only for the current notice version, and asks only without an answer', () => {
    expect(site).toContain('choice?.granted && choice.v === phV && choice.id');
    expect(site).toContain("(choice?.v !== phV || location.hash == '#choice')");
    expect(site).toContain("'/choice.js'");
    // The path only: the query never leaves the page except the allowlisted UTM keys.
    expect(site).toContain('$current_url: here.origin + here.pathname');
    expect(site).not.toMatch(/plausible/i);
  });
});

describe('the question script (public/choice.js)', () => {
  const file = readFileSync(new URL('../public/choice.js', import.meta.url));

  function run(choice: 'allow' | 'decline') {
    const stored: Record<string, string> = {};
    const strip = {
      hidden: true,
      onclick: null as null | ((e: unknown) => void),
    };
    const main = { focus: vi.fn() };
    const doc = {
      getElementById: (id: string) => (id === 'analytics-prompt' ? strip : id === 'main' ? main : null),
      documentElement: { dataset: { phV: '2.1' } },
    };
    new Function('document', 'localStorage', 'crypto', file.toString())(doc, stored, {
      randomUUID: () => 'uuid-1',
    });
    expect(strip.hidden).toBe(false);
    const button = { dataset: { choice } };
    strip.onclick!({ target: { closest: () => button } });
    return { stored, strip, main };
  }

  it('is under 0.5 KB gz', () => {
    expect(gzipSync(file, { level: 9 }).length).toBeLessThan(512);
  });

  it('Allow keeps a random id under this notice version and hides the strip', () => {
    const { stored, strip, main } = run('allow');
    expect(JSON.parse(stored[CHOICE_KEY]!)).toEqual({ v: '2.1', granted: true, id: 'uuid-1' });
    expect(strip.hidden).toBe(true);
    expect(main.focus).toHaveBeenCalled();
  });

  it('No thanks keeps the answer and no id', () => {
    const { stored } = run('decline');
    expect(JSON.parse(stored[CHOICE_KEY]!)).toEqual({ v: '2.1', granted: false });
  });
});
