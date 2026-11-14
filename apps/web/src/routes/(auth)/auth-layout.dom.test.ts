// @vitest-environment jsdom
import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$lib/env', () => ({
  publicEnv: () => ({ PUBLIC_APP_NAME: 'Luna', PUBLIC_LAUNCH_RETAIL: 'on' }),
}));
import AuthLayout from './+layout.svelte';

/**
 * CQ-17a (V-28): before sign-in the business type is unknown, so the sample
 * bill beside the form is a neutral counter bill (no dosa, table or guests)
 * and the tagline speaks plainly ("scan a barcode", not "scan tags").
 */
let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

describe('sign-in frame (CQ-17a)', () => {
  it('shows a neutral sample bill', () => {
    app = mount(AuthLayout, {
      target: document.body,
      props: {
        data: { apiDown: false },
        children: createRawSnippet(() => ({ render: () => '<p>form</p>' })),
      } as never,
    });
    flushSync();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Counter 1');
    expect(text).not.toMatch(/dosa|Paneer|Table 7|Dine-in|guests|scan tags/i);
    expect(text).toContain('scan a barcode');
  });
});
