import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { financeKeys } from '@ocopus/client-core';
import { drawerBannerShown, drawerStatusQuery } from './drawer-status';

/**
 * CQ-3 (QA RE-5): the till says "Drawer not open" before Charge, so a
 * takeaway order isn't created (and its KOT sent) only for its cash to be
 * refused at the payment screen.
 */
describe('drawerBannerShown (CQ-3)', () => {
  const base = { status: { open: false, required: true }, cashOffered: true, online: true };

  it('shows while cash is a tender, a drawer is required and none is open', () => {
    expect(drawerBannerShown(base)).toBe(true);
  });

  it('hides when open, optional, cash not offered, offline or unknown', () => {
    expect(drawerBannerShown({ ...base, status: { open: true, required: true } })).toBe(false);
    expect(drawerBannerShown({ ...base, status: { open: false, required: false } })).toBe(false);
    expect(drawerBannerShown({ ...base, cashOffered: false })).toBe(false);
    expect(drawerBannerShown({ ...base, online: false })).toBe(false);
    expect(drawerBannerShown({ ...base, status: undefined })).toBe(false);
  });
});

describe('drawerStatusQuery (CQ-3)', () => {
  it('lives under the drawer key, so opening or closing a drawer refreshes it', () => {
    const q = drawerStatusQuery({} as never, 'b-1', true);
    expect(q.queryKey.slice(0, 4)).toEqual([...financeKeys.drawer('b-1')]);
    expect(q.enabled).toBe(true);
    expect(drawerStatusQuery({} as never, 'b-1', false).enabled).toBe(false);
  });
});
