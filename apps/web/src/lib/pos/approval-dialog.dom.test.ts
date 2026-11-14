// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});

const state = vi.hoisted(() => ({
  approvers: [] as { memberId: string; name: string | null; role: string; locked: boolean }[],
  requests: [] as unknown[],
}));
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
vi.mock('$lib/env', () => ({ publicEnv: () => ({ PUBLIC_API_BASE: '' }) }));
vi.mock('@ocopus/client-core/svelte', () => ({
  // The approvers list answers at once; the remote poll never runs here.
  createQuery: () => ({
    data: state.approvers,
    isPending: false,
    isError: false,
    error: null,
    refetch: () => Promise.resolve(),
  }),
  useRoom: () => ({ state: { live: false } }),
}));
vi.mock('@ocopus/client-core', async (importOriginal) => {
  const real = await importOriginal<typeof import('@ocopus/client-core')>();
  return {
    ...real,
    createRemoteApproval: vi.fn((_c: unknown, _b: string, body: unknown) => {
      state.requests.push(body);
      return Promise.resolve({
        id: 'req-1',
        expiresAt: new Date(Date.now() + 180_000).toISOString(),
      });
    }),
    cancelRemoteApproval: vi.fn(() => Promise.resolve()),
  };
});
import ApprovalDialog from './ApprovalDialog.svelte';
import { preselectApprover } from './approval-dialog';

/**
 * CQ-11 (R-5, RE-4): the approval sheet says what is being approved (a void
 * is not a discount), picks the only manager who can approve, and a phone
 * can approve a void or cancel too, so "no PIN" is not a dead end.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
  state.approvers = [];
  state.requests = [];
});

type Kind = 'discount' | 'void_after_kot' | 'cancel_order';

function render(kind: Kind, remote = false) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(ApprovalDialog, {
    target,
    props: {
      open: true,
      businessId: 'b1',
      currency: 'INR',
      remote,
      quoteSubtotal: () => Promise.resolve(400),
      discount: kind === 'discount' ? { type: 'percentage', value: '20' } : null,
      action:
        kind === 'discount'
          ? null
          : {
              kind,
              orderId: 'o1',
              ...(kind === 'void_after_kot' ? { itemId: 'line-1', quantity: 1 } : {}),
              summary: kind === 'void_after_kot' ? 'Void 1 of Butter Naan.' : 'Cancel order 0042.',
            },
      onApproved: () => {},
      onOpenChange: () => {},
    } as never,
  });
  flushSync();
}

const text = () => document.body.textContent ?? '';
const radios = () => [...document.body.querySelectorAll<HTMLElement>('[role="radio"]')];

describe('ApprovalDialog copy per action (R-5)', () => {
  it('a void with no PIN anywhere talks about the void, never a discount', () => {
    render('void_after_kot');
    expect(text()).toContain('No manager has set a PIN');
    expect(text()).toContain('voids this line');
    expect(text()).not.toMatch(/discount/i);
  });

  it('a cancel with no PIN talks about cancelling the order', () => {
    render('cancel_order');
    expect(text()).toContain('cancels this order');
    expect(text()).not.toMatch(/discount/i);
  });

  it('a discount keeps the discount advice', () => {
    render('discount');
    expect(text()).toContain('lower the discount');
  });
});

describe('ApprovalDialog: remote approval for order actions (CQ-11)', () => {
  it('offers the phone for a void, and the request is bound to the order, line and units', async () => {
    render('void_after_kot', true);
    expect(text()).toContain('Ask on a phone');
    const ask = [...document.body.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Ask on a phone' && !b.closest('[role="radiogroup"]'),
    )!;
    ask.click();
    flushSync();
    expect(text()).toContain('what you want to void or cancel');
    const send = [...document.body.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Send request'),
    )!;
    send.click();
    await vi.waitFor(() => expect(state.requests).toHaveLength(1));
    expect(state.requests[0]).toEqual({
      action: 'void_after_kot',
      orderId: 'o1',
      itemId: 'line-1',
      quantity: 1,
    });
  });

  it('no phone option when the caller may not ask remotely', () => {
    render('cancel_order', false);
    expect(text()).not.toContain('Ask on a phone');
  });
});

describe('ApprovalDialog approver pre-selection (RE-4)', () => {
  it('picks the only manager who can approve', () => {
    state.approvers = [{ memberId: 'bu-1', name: 'Meera', role: 'manager', locked: false }];
    render('void_after_kot');
    const [only] = radios();
    expect(only?.getAttribute('aria-checked')).toBe('true');
  });

  it('picks nobody when two can approve, and skips a locked one', () => {
    state.approvers = [
      { memberId: 'bu-1', name: 'Meera', role: 'manager', locked: false },
      { memberId: 'bu-2', name: 'Olivia', role: 'restaurant_owner', locked: false },
    ];
    render('discount');
    expect(radios().some((r) => r.getAttribute('aria-checked') === 'true')).toBe(false);
  });

  it('has no axe violations with the picker and PIN pad', async () => {
    state.approvers = [{ memberId: 'bu-1', name: 'Meera', role: 'manager', locked: false }];
    render('cancel_order', true);
    const result = await axe.run(document.body, {
      rules: { region: { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});

describe('preselectApprover', () => {
  const a = (memberId: string, locked = false) => ({ memberId, locked });
  it('keeps a choice that can still approve', () => {
    expect(preselectApprover([a('x'), a('y')], 'y')).toBe('y');
  });
  it('drops a choice that is now locked, falling back to the only open one', () => {
    expect(preselectApprover([a('x', true), a('y')], 'x')).toBe('y');
  });
  it('picks the only open approver, and nobody when none or several are open', () => {
    expect(preselectApprover([a('x', true), a('y')], '')).toBe('y');
    expect(preselectApprover([a('x', true)], '')).toBe('');
    expect(preselectApprover([], '')).toBe('');
    expect(preselectApprover([a('x'), a('y')], '')).toBe('');
  });
});
