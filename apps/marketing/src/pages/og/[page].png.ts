import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection } from 'astro:content';
import { brand } from '../../lib/content';
import { BRAND } from '../../lib/config';
import { MEDIUM_TTF, REGULAR_TTF, brandAsset, readFont, wordmark } from '../../lib/wordmark';

/**
 * OG images, 1200 × 630, generated at build with Satori + resvg from one
 * template (brief §5, D13): the logo, an eyebrow and the page's line in
 * Inter. With a brand palette (`BRAND.colors`) the card is the brand's: Ink
 * ground, Chalk text, the Lime mark and a Lime eyebrow (14:1 on Ink);
 * otherwise the site's white canvas and the generated wordmark. They follow a brand change on the next
 * build. If Satori or resvg fail (or `OG_STATIC=1`), the committed
 * brand-neutral PNG in src/assets/og/fallback.png ships instead.
 */

const PAGES = {
  home: { kicker: 'Restaurant POS and billing', line: 'Billing, kitchen and tables for restaurants in India' },
  pricing: { kicker: 'Pricing', line: 'Prices in rupees, per outlet, per month.' },
  contact: { kicker: 'Contact', line: 'Talk to a person.' },
  privacy: { kicker: 'Privacy', line: 'What we keep, and your rights over it.' },
  terms: { kicker: 'Terms', line: 'The terms for using the service.' },
  dpa: { kicker: 'Data processing', line: 'How we process your guests’ data for you.' },
  security: { kicker: 'Security', line: 'How we protect your data.' },
  subprocessors: { kicker: 'Sub-processors', line: 'The services that handle data for us.' },
  credits: { kicker: 'Credits', line: 'The icons and typefaces we build with.' },
  features: { kicker: 'Features', line: 'What the app does, one module at a time' },
  for: { kicker: 'Business types', line: 'Set up for the way your place runs' },
  compare: { kicker: 'Compare', line: 'Comparisons, with dates and sources' },
  guides: { kicker: 'Guides', line: 'Guides for running a restaurant in India' },
  glossary: { kicker: 'Glossary', line: 'Restaurant glossary' },
  faq: { kicker: 'FAQ', line: 'Questions and answers' },
} as const satisfies Record<string, { kicker: string; line: string }>;

type Card = { kicker: string; line: string };

/** The fixed pages plus one card per content entry (features-<id>, guides-<id>…). */
export const getStaticPaths: GetStaticPaths = async () => {
  const cards: Record<string, Card> = { ...PAGES };
  for (const e of await getCollection('features')) cards[`features-${e.id}`] = { kicker: e.data.label, line: brand(e.data.h1) };
  for (const e of await getCollection('useCases')) cards[`for-${e.id}`] = { kicker: e.data.label, line: brand(e.data.h1) };
  for (const e of await getCollection('compare')) cards[`compare-${e.id}`] = { kicker: 'Compare', line: brand(e.data.h1) };
  for (const e of await getCollection('guides')) cards[`guides-${e.id}`] = { kicker: 'Guide', line: brand(e.data.title) };
  return Object.entries(cards).map(([page, card]) => ({ params: { page }, props: { card } }));
};

const PAPER = '#ffffff';
const C = BRAND.colors;
const GROUND = C ? C.ink.hex : PAPER;
const INK = C ? C.chalk.hex : '#181716';
const MUTED = C ? '#a7acb1' : '#6e6d6c'; // 8.4:1 on Ink
const ACCENT = C ? C.lime.hex : INK;

type Node = { type: string; props: Record<string, unknown> & { children?: unknown } };
const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style, children, ...extra },
});

/** The name set in the site face (brands without logo files). */
function textMark(): Node {
  const w = wordmark(BRAND.name, 64);
  return h(
    'svg',
    { width: Math.round((w.width / w.height) * 44), height: 44 },
    h('path', {}, undefined, { d: w.d, fill: INK }),
    { viewBox: `0 0 ${w.width} ${w.height}` },
  );
}

/** The brand's dark lockup (`logo-horizontal-dark.svg`), as an image. */
function lockup(): Node {
  const a = brandAsset('logo-horizontal-dark.svg');
  const height = 56;
  const width = Math.round((a.width / a.height) * height);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${a.width} ${a.height}" width="${width}" height="${height}">${a.svg}</svg>`;
  return h('img', { width, height }, undefined, {
    src: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    width,
    height,
  });
}

async function render(card: Card): Promise<Uint8Array> {
  const [{ default: satori }, { Resvg }] = await Promise.all([import('satori'), import('@resvg/resvg-js')]);
  const { kicker, line } = card;
  const size = line.length > 64 ? 52 : line.length > 44 ? 60 : 68;
  const mark = C ? lockup() : textMark();
  const tree = h(
    'div',
    { width: 1200, height: 630, display: 'flex', background: GROUND, padding: 72, fontFamily: 'Text', color: INK },
    [
      h('div', { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', width: 1056, height: 486 }, [
        mark,
        h('div', { display: 'flex', flexDirection: 'column', gap: 20 }, [
          h('span', { fontSize: 26, color: ACCENT }, kicker),
          h('span', { fontFamily: 'Display', fontSize: size, lineHeight: 1.08, letterSpacing: -2, maxWidth: 1056 }, line),
        ]),
        h('span', { fontSize: 22, color: MUTED }, 'For restaurants, cafés, bars and food trucks'),
      ]),
    ],
  );
  const svg = await satori(tree as never, {
    width: 1200,
    height: 630,
    fonts: [
      { name: 'Display', data: readFont(MEDIUM_TTF), weight: 500, style: 'normal' },
      { name: 'Text', data: readFont(REGULAR_TTF), weight: 400, style: 'normal' },
    ],
  });
  return new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
}

export const GET: APIRoute = async ({ params, props }) => {
  const page = params.page ?? 'home';
  const card = (props as { card?: Card }).card ?? PAGES.home;
  let png: Uint8Array;
  try {
    if (process.env.OG_STATIC === '1') throw new Error('OG_STATIC=1');
    png = await render(card);
  } catch (e) {
    console.warn(`[og] ${page}: static fallback (${e instanceof Error ? e.message : String(e)})`);
    png = readFileSync(join(process.cwd(), 'src/assets/og/fallback.png'));
  }
  return new Response(png as BodyInit, { headers: { 'content-type': 'image/png' } });
};
