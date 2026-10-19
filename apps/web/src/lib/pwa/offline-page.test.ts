import { describe, expect, it } from 'vitest';
import { OFFLINE_COPY, offlinePage } from './offline-page';

describe('offline page in en, hi and mr (i18n PR 5)', () => {
  const html = offlinePage('Luna <Test>');

  it('renders English first, with the escaped app name', () => {
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(`<h1 id="t">You're offline</h1>`);
    expect(html).toContain("Luna &#60;Test&#62; can't reach the internet.");
    expect(html).not.toContain('Luna <Test>');
  });

  it('carries the Hindi and Marathi words for the device language', () => {
    for (const l of ['hi', 'mr'] as const) {
      expect(html).toContain(OFFLINE_COPY[l].title);
      expect(html).toContain(OFFLINE_COPY[l].retry);
    }
    // Same storage keys as app.html's bootstrap.
    expect(html).toContain("localStorage.getItem('ocopus:device-locale')");
    expect(html).toContain("localStorage.getItem('ocopus:business-locale')");
  });

  it('applies the stored language when run', () => {
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    const nodes = {
      t: { innerHTML: '' },
      b: { innerHTML: '' },
      r: { innerHTML: '' },
    };
    const doc = {
      documentElement: { lang: 'en' },
      title: "You're offline · Luna",
      getElementById: (id: string) => nodes[id as keyof typeof nodes],
    };
    const store = { getItem: (k: string) => (k === 'ocopus:locale' ? 'mr' : null) };
    new Function('document', 'localStorage', 'addEventListener', script)(doc, store, () => {});
    expect(doc.documentElement.lang).toBe('mr');
    expect(nodes.t.innerHTML).toBe(OFFLINE_COPY.mr.title);
    expect(nodes.b.innerHTML).toContain('Luna &#60;Test&#62; इंटरनेटशी');
    expect(nodes.r.innerHTML).toBe(OFFLINE_COPY.mr.retry);
    expect(doc.title).toBe(`${OFFLINE_COPY.mr.title} · Luna`);
  });
});
