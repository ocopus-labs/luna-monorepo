import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@ocopus/client-core';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});

// CQ-22 (V-25): the account home lists invitations waiting for this email.

const net = vi.hoisted(() => ({ invitations: [] as unknown[], accepted: [] as string[] }));
const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto }));
vi.mock('$lib/session/staff', async () => {
  const { createStaffClient } = await import('@ocopus/client-core');
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const fetch = async (req: Request) => {
    const path = new URL(req.url).pathname;
    if (req.method === 'POST') {
      net.accepted.push(path);
      return json({
        business: { id: 'b-1', name: 'Brew & Bite', slug: 'brew-bite', type: 'cafe' },
        member: {},
      });
    }
    return json({ invitations: net.invitations });
  };
  const client = createStaffClient({ baseUrl: 'https://api.test', fetch: fetch as never });
  return { browserStaffClient: () => client };
});

import QueryHarness from '$lib/returns/test/QueryHarness.svelte';
import PendingInvitations from './PendingInvitations.svelte';

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  net.invitations = [];
  net.accepted = [];
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 10));
  flushSync();
};

async function render() {
  app = mount(QueryHarness, {
    target: document.body,
    props: { client: createQueryClient(), component: PendingInvitations as never, props: {} },
  });
  await settle();
}

describe('PendingInvitations', () => {
  it('nothing waiting: renders nothing', async () => {
    await render();
    expect(document.querySelector('[data-pending-invitations]')).toBeNull();
  });

  it('lists the invitation and joins it into the business', async () => {
    net.invitations = [
      {
        id: '0b8f5f0e-4a51-4c34-9a8e-2f3f1d2c1a10',
        role: 'staff',
        roleLabel: 'Staff',
        business: { name: 'Brew & Bite', type: 'cafe', logo: null },
        inviterName: 'Ananya Rao',
        expiresAt: '2026-11-22T00:00:00.000Z',
      },
    ];
    await render();
    const section = document.querySelector('[data-pending-invitations]')!;
    expect(section.textContent).toContain('Brew & Bite invited you to join as Staff');
    expect(section.textContent).toContain('From Ananya Rao');
    expect((await axe.run(section as Element)).violations).toEqual([]);
    section.querySelector('button')!.click();
    await settle();
    expect(net.accepted).toEqual([
      '/api/v1/invitations/mine/0b8f5f0e-4a51-4c34-9a8e-2f3f1d2c1a10/accept',
    ]);
    expect(goto).toHaveBeenCalledWith('/cafe/brew-bite/dashboard', { invalidateAll: true });
  });
});
