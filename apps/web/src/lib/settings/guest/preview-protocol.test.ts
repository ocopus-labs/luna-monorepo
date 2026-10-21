import { describe, expect, it } from 'vitest';
import { PREVIEW_MESSAGE, parsePreviewMessage } from './preview-protocol';

describe('parsePreviewMessage', () => {
  it('ignores anything that is not a preview message', () => {
    expect(parsePreviewMessage(null)).toBeNull();
    expect(parsePreviewMessage({ type: 'other', payload: {} })).toBeNull();
    expect(parsePreviewMessage('luna:guest-preview')).toBeNull();
  });

  it('re-checks the slice like a guest page does', () => {
    const p = parsePreviewMessage({
      type: PREVIEW_MESSAGE,
      payload: {
        surface: 'table',
        dark: true,
        palette: 'stone',
        name: 'Rasoi',
        logo: 'javascript:alert(1)',
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
        status: 'Table 4 · Dine in',
        hours: [{ day: 'Monday', open: '11:00', close: '23:00' }, { day: 'Funday', open: 'x' }],
        menu: {
          categories: [
            { id: 'c1', name: 'Mains', items: [{ id: 'i1', name: 'Dal', price: 220, isAvailable: true }, { bad: 1 }] },
            { name: 'no id' },
          ],
        },
        storefront: {
          theme: { mode: 'dark', font: 'serif', basePalette: 'stone', accent: null },
          social: [
            { platform: 'instagram', url: 'https://www.instagram.com/rasoi/' },
            { platform: 'instagram', url: 'javascript:alert(1)' },
          ],
          links: [{ label: 'Menu', url: 'http://insecure.example', kind: 'menu' }],
          configured: true,
        },
      },
    });
    expect(p).not.toBeNull();
    expect(p!.surface).toBe('table');
    expect(p!.dark).toBe(true);
    expect(p!.palette).toBe('stone');
    expect(p!.logo).toBeNull();
    expect(p!.hours).toEqual([{ day: 'Monday', open: '11:00', close: '23:00' }]);
    expect(p!.menu.categories).toHaveLength(1);
    expect(p!.menu.categories[0]!.items.map((i) => i.id)).toEqual(['i1']);
    expect(p!.storefront.social).toEqual([{ platform: 'instagram', url: 'https://www.instagram.com/rasoi/' }]);
    expect(p!.storefront.links).toEqual([]);
    expect(p!.storefront.theme.font).toBe('serif');
  });

  it('falls back to safe defaults for a malformed payload', () => {
    const p = parsePreviewMessage({ type: PREVIEW_MESSAGE, payload: { palette: 'neon', surface: 'kiosk' } });
    expect(p!.palette).toBe('luna');
    expect(p!.surface).toBe('online');
    expect(p!.menu.categories).toEqual([]);
    expect(p!.hours).toBeNull();
  });

  it('reads the home view (CX2): known actions only, menu by default', () => {
    const home = parsePreviewMessage({
      type: PREVIEW_MESSAGE,
      payload: { surface: 'online', page: 'home', homeActions: ['order', 'nope', 'call'], storefront: {} },
    });
    expect(home?.page).toBe('home');
    expect(home?.homeActions).toEqual(['order', 'call']);
    const menu = parsePreviewMessage({ type: PREVIEW_MESSAGE, payload: { surface: 'online', storefront: {} } });
    expect(menu?.page).toBe('menu');
    expect(menu?.homeActions).toEqual([]);
  });
});
