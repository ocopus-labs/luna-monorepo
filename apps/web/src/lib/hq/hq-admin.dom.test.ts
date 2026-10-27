// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { ApiError, type BrandOutlet } from '@ocopus/client-core';
import HqPlanNotice from './HqPlanNotice.svelte';
import RoleOutletFields from './RoleOutletFields.svelte';
import { activityLabel, hqWriteFailure } from './admin';

/**
 * RX-42 HQ admin building blocks: the owner role is offered to the founder
 * only, an area manager's outlets appear only for that role, the plan
 * notice offers plans to owners only, the RX-36 refusal is told apart from
 * other errors, and no axe violations.
 */

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render<P extends Record<string, unknown>>(C: Component<P>, props: P): HTMLElement {
  const target = document.createElement('main');
  document.body.appendChild(target);
  app = mount(C, { target, props });
  flushSync();
  return target;
}

async function noAxeViolations(root: HTMLElement) {
  const result = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const outlet = (id: string, name: string): BrandOutlet => ({
  id,
  name,
  slug: id,
  type: 'retail',
  status: 'active',
  kind: 'store',
  relation: 'company',
  hqAccess: 'manager',
  joinedAt: null,
  coverage: 'covered',
  graceUntil: null,
});

describe('RoleOutletFields', () => {
  it('offers the owner role to the founder only', async () => {
    const co = render(RoleOutletFields as unknown as Component<Record<string, unknown>>, {
      role: 'viewer',
      businessIds: [],
      outlets: [],
      founder: false,
    });
    expect(co.textContent).not.toContain('Brand owner');
    await noAxeViolations(co);
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    const founder = render(RoleOutletFields as unknown as Component<Record<string, unknown>>, {
      role: 'viewer',
      businessIds: [],
      outlets: [],
      founder: true,
    });
    expect(founder.textContent).toContain('Brand owner');
  });

  it('lists outlets to pick only for an area manager', async () => {
    const root = render(RoleOutletFields as unknown as Component<Record<string, unknown>>, {
      role: 'area_manager',
      businessIds: ['b1'],
      outlets: [outlet('b1', 'Andheri'), outlet('b2', 'Bandra')],
      founder: false,
    });
    expect(root.textContent).toContain('Andheri');
    expect(root.textContent).toContain('Bandra');
    const boxes = root.querySelectorAll('[role="checkbox"]');
    expect(boxes).toHaveLength(2);
    expect(boxes[0]?.getAttribute('aria-checked')).toBe('true');
    expect(boxes[1]?.getAttribute('aria-checked')).toBe('false');
    await noAxeViolations(root);
  });
});

describe('HqPlanNotice', () => {
  it('shows See plans to owners only', async () => {
    const root = render(HqPlanNotice, { owner: true });
    expect(root.querySelector('a[href="/dashboard/billing"]')).not.toBeNull();
    await noAxeViolations(root);
    unmount(app!);
    app = null;
    document.body.innerHTML = '';
    const member = render(HqPlanNotice, { owner: false });
    expect(member.querySelector('a[href="/dashboard/billing"]')).toBeNull();
  });
});

describe('HQ admin rules', () => {
  it('reads FEATURE_NOT_IN_PLAN as the plan gate, anything else as an error', () => {
    const plan = new ApiError({
      status: 403,
      code: 'FEATURE_NOT_IN_PLAN',
      message: 'needs enterprise',
    });
    expect(hqWriteFailure(plan).plan).toBe(true);
    const other = new ApiError({ status: 403, code: 'ROLE_REQUIRED', message: 'no' } as never);
    expect(hqWriteFailure(other).plan).toBe(false);
  });

  it('words known activity and never prints a raw action', () => {
    expect(activityLabel('franchise.member_added')).toBe('joined HQ');
    expect(activityLabel('franchise.invite_created', 'outlet')).toBe('created a join code');
    expect(activityLabel('franchise.invite_created', 'member')).toBe('invited a person to HQ');
    expect(activityLabel('franchise.something_new')).toBe('made a change');
    // QA HQ-4: one outlet per publish row, named in its detail line.
    expect(activityLabel('franchise.brand_published', undefined, 'published')).toBe(
      'published the brand catalog',
    );
    expect(activityLabel('franchise.brand_published', undefined, 'skipped')).toBe(
      'skipped an outlet while publishing the brand catalog',
    );
    expect(activityLabel('franchise.brand_published')).toBe(
      'published the brand catalog to outlets',
    );
  });
});
