// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('./guest-notice', () => ({ guestNoticeHref: (slug: string) => `/privacy/${slug}` }));
vi.mock('$lib/env', () => ({ publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna' }) }));

import GuestAnalyticsPrompt from './GuestAnalyticsPrompt.svelte';
import { GuestAnalytics, readGuestChoice } from './guest-analytics.svelte';

/**
 * The guest analytics question (PostHog plan PR 5): two equal buttons and a
 * link to the notice, no serious axe violation, and an answer that is kept.
 */

async function expectAccessible(node: Element): Promise<void> {
  const result = await axe.run(node, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  const serious = result.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(serious.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

function gate(): GuestAnalytics {
  localStorage.clear();
  const g = new GuestAnalytics();
  g.configure({ start: () => new Promise(() => undefined) });
  return g;
}

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
  const target = document.createElement('main');
  document.body.append(target);
  app = mount(GuestAnalyticsPrompt, { target, props: props as never });
  flushSync();
  return target;
}

describe('GuestAnalyticsPrompt', () => {
  it('asks with two equal buttons and a link to the notice, accessibly', async () => {
    const g = gate();
    const el = render({ slug: 'rohit-cafe', gate: g });
    const buttons = [...el.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Allow', 'No thanks']);
    expect(buttons[0]!.className).toBe(buttons[1]!.className);
    expect(el.querySelector('a')?.getAttribute('href')).toBe('/privacy/rohit-cafe#analytics');
    expect(el.textContent).toContain('names, numbers and amounts hidden');
    expect(el.querySelector('[role="dialog"], [aria-modal]')).toBeNull();
    await expectAccessible(el);
  });

  it('keeps the answer, says so and moves focus to it', async () => {
    const g = gate();
    const el = render({ slug: 'rohit-cafe', gate: g });
    el.querySelectorAll('button')[1]!.click();
    flushSync();
    await new Promise((r) => setTimeout(r, 0));
    expect(g.choice).toBe('denied');
    expect(readGuestChoice()).toBe('denied');
    const status = el.querySelector('[role="status"]')!;
    expect(status.textContent).toContain('without cookies');
    expect(document.activeElement).toBe(status);
    await expectAccessible(el);
  });

  it('lets the guest change the choice on the notice', async () => {
    const g = gate();
    const el = render({ slug: 'rohit-cafe', gate: g, variant: 'settings' });
    expect(el.textContent).toContain('Not chosen yet');
    el.querySelectorAll('button')[0]!.click();
    flushSync();
    expect(readGuestChoice()).toBe('granted');
    expect(el.textContent).toContain('Allowed');
    expect(el.querySelectorAll('button')[0]!.getAttribute('aria-pressed')).toBe('true');
    await expectAccessible(el);
  });
});
