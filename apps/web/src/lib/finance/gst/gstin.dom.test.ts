// @vitest-environment jsdom
import axe from 'axe-core';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import { ApiError } from '@ocopus/client-core';
import GstinMissing from './GstinMissing.svelte';
import { isNoGstinError } from './gstin';

/** UI-0: a business with GST on but no GSTIN gets a setup step, not an error. */

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

describe('GSTR pages without a GSTIN', () => {
  it('recognises the API’s typed 409 and nothing else', () => {
    expect(
      isNoGstinError(new ApiError({ status: 409, code: 'GSTR1_NO_GSTIN', message: 'x' })),
    ).toBe(true);
    expect(isNoGstinError(new ApiError({ status: 409, code: 'OTHER', message: 'x' }))).toBe(false);
    expect(isNoGstinError(new ApiError({ status: 500, message: 'x' }))).toBe(false);
    expect(isNoGstinError(new Error('x'))).toBe(false);
    expect(isNoGstinError(null)).toBe(false);
  });

  it('MANAGER+: "Add your GSTIN first" with a link to Settings › Tax; no Retry', async () => {
    const target = document.createElement('main');
    document.body.append(target);
    app = mount(GstinMissing, { target, props: { settingsHref: '/retail/esha/settings/tax' } });
    flushSync();
    expect(target.textContent).toContain('Add your GSTIN first');
    const link = target.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/retail/esha/settings/tax');
    expect(link?.textContent?.trim()).toBe('Add GSTIN');
    expect(
      [...target.querySelectorAll('button')].some((b) => /retry/i.test(b.textContent ?? '')),
    ).toBe(false);
    const r = await axe.run(target);
    expect(r.violations).toEqual([]);
  });

  it('without Settings access: who to ask, no link', () => {
    const target = document.createElement('main');
    document.body.append(target);
    app = mount(GstinMissing, { target, props: { settingsHref: null } });
    flushSync();
    expect(target.textContent).toContain('Ask the owner or a manager');
    expect(target.querySelector('a')).toBeNull();
  });
});
