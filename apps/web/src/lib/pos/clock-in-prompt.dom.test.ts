import axe from 'axe-core';
import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@ocopus/client-core';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});

// CQ-22 (V-26): the optional "clock in before the first sale" prompt.

const net = vi.hoisted(() => ({ shift: null as unknown, posts: [] as string[] }));
vi.mock('$lib/session/staff', async () => {
  const { createStaffClient } = await import('@ocopus/client-core');
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const fetch = async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (req.method === 'POST' && path.endsWith('/team/shifts/clock-in')) {
      net.posts.push(path);
      net.shift = { id: 's-1', clockInAt: '2026-11-15T04:30:00.000Z', status: 'active' };
      return json({ shift: net.shift });
    }
    return json({ shift: net.shift, autoClosedNotice: null });
  };
  const client = createStaffClient({ baseUrl: 'https://api.test', fetch: fetch as never });
  return { browserStaffClient: () => client };
});

import Harness from './test/ClockInPromptHarness.svelte';

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  net.shift = null;
  net.posts = [];
});

async function render(enabled: boolean) {
  let gate: ((a: () => void) => boolean) | null = null;
  app = mount(Harness, {
    target: document.body,
    props: { client: createQueryClient(), enabled, onReady: (g: typeof gate) => (gate = g) },
  });
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 10));
  flushSync();
  return { gate: (a: () => void) => gate!(a) };
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 10));
  await tick();
  flushSync();
};

describe('ClockInPrompt', () => {
  it('off: never holds a sale', async () => {
    const prompt = await render(false);
    expect(prompt.gate(() => {})).toBe(false);
    expect(document.querySelector('[role=alertdialog]')).toBeNull();
  });

  it('on and clocked out: asks, clocks in, then carries on with the sale', async () => {
    const prompt = await render(true);
    const sale = vi.fn();
    expect(prompt.gate(sale)).toBe(true);
    await settle();
    const dialog = document.querySelector('[role=alertdialog]')!;
    expect(dialog.textContent).toMatch(/clock in/i);
    const results = await axe.run(dialog as Element, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
    const confirm = [...dialog.querySelectorAll('button')].find((b) =>
      /clock in and continue/i.test(b.textContent ?? ''),
    )!;
    confirm.click();
    await settle();
    expect(document.querySelector('[role=alertdialog]')?.textContent ?? 'closed').toBe('closed');
    expect(net.posts).toHaveLength(1);
    expect(sale).toHaveBeenCalledTimes(1);
  });

  it('on and already clocked in: no prompt', async () => {
    net.shift = { id: 's-1', clockInAt: '2026-11-15T04:30:00.000Z', status: 'active' };
    const prompt = await render(true);
    expect(prompt.gate(() => {})).toBe(false);
  });
});
