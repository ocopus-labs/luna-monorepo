// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.example.in/restaurant/rohit-cafe/pos" }
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
// posthog-js keeps the `fetch` it finds when it loads: import it only after the stub.

/**
 * PR 4 on the real posthog-js 1.438 slim bundle: the `defaults` snapshot
 * is the one we pinned and every explicit override still wins over it, and
 * the SDK starts opted out and is opted in at once for the consented person
 * (so a consented person's events flow exactly as before), including after
 * `reset()`, which clears the stored opt-in.
 */

const urls: string[] = [];
beforeAll(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      urls.push(String(url));
      return new Response('{"status":1}', { status: 200 });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());

describe('posthog init: defaults, overrides and opt-in', () => {
  it('builds on defaults 2026-05-30 with our overrides winning', async () => {
    const { default: posthog } = await import('posthog-js/dist/module.slim.no-external');
    const { createPostHogTransport, POSTHOG_DEFAULTS } = await import('./posthog-client');
    expect(POSTHOG_DEFAULTS).toBe('2026-05-30');
    const t = createPostHogTransport({
      key: 'phc_testkey1234',
      apiHost: 'https://p.rohitk06.in',
      uiHost: 'https://eu.posthog.com',
      userId: 'user_1',
      sanitize: { online: () => true, origin: 'https://app.example.in', allowed: () => true },
    });
    const c = posthog.config;
    expect(c.defaults).toBe('2026-05-30');
    // What the snapshot itself brings in (so we know it applied)…
    expect(c.persistence_save_debounce_ms).toBe(250);
    // …and what it must not change.
    expect(c.autocapture).toBe(false);
    expect(c.capture_pageview).toBe(false);
    expect(c.capture_pageleave).toBe(false);
    expect(c.rageclick).toBe(false);
    expect(c.capture_dead_clicks).toBe(false);
    expect(c.capture_heatmaps).toBe(false);
    expect(c.capture_exceptions).toBe(false);
    expect(c.capture_performance).toBe(false);
    expect(c.disable_session_recording).toBe(true);
    expect(c.enable_recording_console_log).toBe(false);
    expect(c.disable_surveys).toBe(true);
    expect(c.advanced_disable_flags).toBe(true);
    expect(c.disable_external_dependency_loading).toBe(true);
    expect(c.persistence).toBe('localStorage');
    expect(c.person_profiles).toBe('identified_only');
    expect(c.save_referrer).toBe(false);
    expect(c.mask_all_text).toBe(true);
    expect(c.opt_out_capturing_by_default).toBe(true);
    expect(c.api_host).toBe('https://p.rohitk06.in');
    expect(c.ui_host).toBe('https://eu.posthog.com');
    expect(c.session_recording).toMatchObject({
      maskAllInputs: true,
      maskTextSelector: '*',
      recordHeaders: false,
      recordBody: false,
      streamNetworkBody: false,
      captureJsonLd: false,
      recordCrossOriginIframes: false,
    });
    expect(c.session_recording.blockSelector).toContain('[data-private]');

    // Opted out by default, opted in for the consented person at once.
    expect(posthog.has_opted_in_capturing()).toBe(true);
    t.identify('user_1', { platform: 'web', distribution: 'web', locale: 'en' });
    t.capture('kds_ticket_bumped', {}, new Date());
    // Another person on the device: reset() clears the opt-in; identify opts in again.
    t.identify('user_2', { platform: 'web', distribution: 'web', locale: 'en' });
    expect(posthog.has_opted_in_capturing()).toBe(true);
    expect(posthog.get_distinct_id()).toBe('user_2');
    t.reset();
    expect(posthog.has_opted_in_capturing()).toBe(false);
    t.identify('user_3', { platform: 'web', distribution: 'web', locale: 'en' });
    expect(posthog.has_opted_in_capturing()).toBe(true);

    await new Promise((r) => setTimeout(r, 3_500));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toMatch(/^https:\/\/p\.rohitk06\.in\/(e|i\/v0\/e|batch)\//);
    // A session that wasn't sampled has no replay at all.
    expect(posthog.sessionRecording).toBeUndefined();
    expect(
      (globalThis as { __PosthogExtensions__?: { rrweb?: unknown } }).__PosthogExtensions__?.rrweb,
    ).toBeUndefined();
  }, 20_000);
});
