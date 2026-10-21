import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PALETTE_HEX } from './colors.generated';
import {
  APPLE_TOUCH_ICON,
  ICONS,
  MANIFEST_ID,
  SHORTCUTS,
  buildManifest,
  buildGuestManifest,
  GUEST_MANIFEST_ID,
  themeColorFor,
} from './manifest';
import { offlinePage } from './offline-page';

const staticDir = fileURLToPath(new URL('../../../static', import.meta.url));

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path: string): [number, number] {
  const buf = readFileSync(`${staticDir}${path}`);
  expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

describe('staff manifest (pwa-brief §4.2)', () => {
  const m = buildManifest('Product name');

  it('has a fixed identity, the runtime name and standalone display', () => {
    expect(m.id).toBe(MANIFEST_ID);
    expect(m.id.startsWith('/')).toBe(true);
    expect(m.name).toBe('Product name');
    expect(m.short_name).toBe('Product name');
    expect(m.start_url).toBe('/launch?source=pwa');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toBe(PALETTE_HEX.luna.light.background);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('lists any, maskable and monochrome icons at the sizes the files really are', () => {
    for (const purpose of ['any', 'maskable'] as const) {
      for (const size of ['192x192', '512x512']) {
        expect(
          m.icons.some((i) => i.purpose === purpose && i.sizes === size),
          `${purpose} ${size}`,
        ).toBe(true);
      }
    }
    expect(m.icons.some((i) => i.purpose === 'monochrome')).toBe(true);
    for (const icon of ICONS) {
      const [w, h] = pngSize(icon.src);
      expect(`${w}x${h}`, icon.src).toBe(icon.sizes);
    }
    expect(pngSize(APPLE_TOUCH_ICON)).toEqual([180, 180]);
  });

  it('has three shortcuts through /launch, with 96 px icons', () => {
    expect(m.shortcuts.map((s) => s.url)).toEqual(['/launch/pos', '/launch/orders', '/launch/kds']);
    for (const s of SHORTCUTS) expect(pngSize(s.icon)).toEqual([96, 96]);
  });

  it('keeps the app.html theme-color metas in step with the token script', () => {
    const html = readFileSync(fileURLToPath(new URL('../../app.html', import.meta.url)), 'utf8');
    expect(html).toContain(
      `media="(prefers-color-scheme: light)" content="${PALETTE_HEX.luna.light.background}"`,
    );
    expect(html).toContain(
      `media="(prefers-color-scheme: dark)" content="${PALETTE_HEX.luna.dark.background}"`,
    );
  });

  it('colours the title bar from the active palette and mode', () => {
    expect(themeColorFor('graphite', true)).toBe(PALETTE_HEX.graphite.dark.background);
    expect(themeColorFor('nope', false)).toBe(PALETTE_HEX.luna.light.background);
    expect(themeColorFor(undefined, false)).toBe(PALETTE_HEX.luna.light.background);
  });
});

describe('/offline.html (pwa-brief §4.7, §5.5)', () => {
  it('is self-contained, data-free and escapes the app name', () => {
    const html = offlinePage('Chai & <Co>');
    expect(html).toContain("You're offline");
    expect(html).toContain('Chai &#38; &#60;Co&#62;');
    expect(html).not.toContain('<Co>');
    // Nothing to fetch: no src or href, and one tiny inline script.
    expect(html).not.toMatch(/\s(src|href)=/);
    expect(html.match(/<script>/g)?.length).toBe(1);
    expect(html).toContain("addEventListener('online'");
    expect(html).toContain(PALETTE_HEX.luna.dark.background);
  });
});

describe('guest manifest (CX3, per-host)', () => {
  const g = buildGuestManifest('Luna');

  it('is its own app, opening the hub, standalone, installable icons', () => {
    expect(g.id).toBe(GUEST_MANIFEST_ID);
    expect(g.id).not.toBe(MANIFEST_ID);
    expect(g.start_url).toBe('/?source=pwa');
    expect(g.scope).toBe('/');
    expect(g.display).toBe('standalone');
    expect(g.name).toBe('Luna');
    for (const size of ['192x192', '512x512']) {
      expect(g.icons.some((i) => i.purpose === 'any' && i.sizes === size)).toBe(true);
    }
    // Nothing in it points at the staff app.
    expect(JSON.stringify(g)).not.toMatch(/\/launch|\/pos|kds/);
  });
});
