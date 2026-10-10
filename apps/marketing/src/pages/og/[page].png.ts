import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRoute, GetStaticPaths } from 'astro';
import { BRAND } from '../../lib/config';
import { DISPLAY_TTF, TEXT_TTF, readFont, wordmark } from '../../lib/wordmark';

/**
 * OG images, 1200 × 630, generated at build with Satori + resvg from one
 * template (brief §5, D13): the wordmark, the page's line in the display
 * face, a KOT, and the paper colours. They follow a brand change on the next
 * build. If Satori or resvg fail (or `OG_STATIC=1`), the committed
 * brand-neutral PNG in src/assets/og/fallback.png ships instead.
 */

const PAGES = {
  home: { kicker: 'Restaurant POS for India', line: 'Bills, kitchen tickets and tables. One screen.' },
  pricing: { kicker: 'Pricing', line: 'Prices in rupees, per outlet, per month.' },
  contact: { kicker: 'Contact', line: 'Talk to a person.' },
  privacy: { kicker: 'Privacy', line: 'What we keep, and your rights over it.' },
  terms: { kicker: 'Terms', line: 'The terms for using the service.' },
} as const;

export const getStaticPaths: GetStaticPaths = () => Object.keys(PAGES).map((page) => ({ params: { page } }));

const PAPER = '#f8f4ea';
const INK = '#17251e';
const MUTED = '#5a6660';
const ACCENT = '#1f5b40';

type Node = { type: string; props: Record<string, unknown> & { children?: unknown } };
const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style, children, ...extra },
});

async function render(page: keyof typeof PAGES): Promise<Uint8Array> {
  const [{ default: satori }, { Resvg }] = await Promise.all([import('satori'), import('@resvg/resvg-js')]);
  const { kicker, line } = PAGES[page];
  const w = wordmark(BRAND.name, 64);
  const mark = h(
    'svg',
    { width: Math.round((w.width / w.height) * 44), height: 44 },
    h('path', {}, undefined, { d: w.d, fill: INK }),
    { viewBox: `0 0 ${w.width} ${w.height}` },
  );
  const kot = h(
    'div',
    {
      display: 'flex',
      flexDirection: 'column',
      width: 300,
      padding: '28px 26px',
      background: '#fffdf7',
      border: `1px solid #e3dccb`,
      borderRadius: 6,
      fontFamily: 'Text',
      fontSize: 22,
      color: INK,
      gap: 10,
    },
    [
      h('div', { display: 'flex', justifyContent: 'space-between', fontWeight: 700 }, [h('span', {}, 'KOT #0042'), h('span', {}, 'T4')]),
      h('div', { display: 'flex', borderTop: `2px dashed ${MUTED}`, marginTop: 4, marginBottom: 4 }),
      h('span', {}, '2 × Masala dosa'),
      h('span', {}, '1 × Filter coffee'),
      h('span', { fontSize: 18, color: MUTED }, '— less sugar'),
      h('div', { display: 'flex', borderTop: `2px dashed ${MUTED}`, marginTop: 4, marginBottom: 4 }),
      h('span', { fontSize: 18, letterSpacing: 1 }, 'SENT TO: KITCHEN'),
    ],
  );
  const tree = h(
    'div',
    { width: 1200, height: 630, display: 'flex', background: PAPER, padding: 72, fontFamily: 'Text', color: INK },
    [
      h('div', { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', flex: 1, paddingRight: 48 }, [
        mark,
        h('div', { display: 'flex', flexDirection: 'column', gap: 20 }, [
          h('span', { fontSize: 24, letterSpacing: 3, color: ACCENT, textTransform: 'uppercase' }, kicker),
          h('span', { fontFamily: 'Display', fontSize: 76, lineHeight: 0.98, letterSpacing: -2.5 }, line),
        ]),
        h('span', { fontSize: 22, color: MUTED }, 'For restaurants, cafés, bars and food trucks in India'),
      ]),
      h('div', { display: 'flex', alignItems: 'center' }, kot),
    ],
  );
  const svg = await satori(tree as never, {
    width: 1200,
    height: 630,
    fonts: [
      { name: 'Display', data: readFont(DISPLAY_TTF), weight: 700, style: 'normal' },
      { name: 'Text', data: readFont(TEXT_TTF), weight: 500, style: 'normal' },
    ],
  });
  return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
}

export const GET: APIRoute = async ({ params }) => {
  const page = (params.page ?? 'home') as keyof typeof PAGES;
  let png: Uint8Array;
  try {
    if (process.env.OG_STATIC === '1') throw new Error('OG_STATIC=1');
    png = await render(page);
  } catch (e) {
    console.warn(`[og] ${page}: static fallback (${e instanceof Error ? e.message : String(e)})`);
    png = readFileSync(join(process.cwd(), 'src/assets/og/fallback.png'));
  }
  return new Response(png as BodyInit, { headers: { 'content-type': 'image/png' } });
};
