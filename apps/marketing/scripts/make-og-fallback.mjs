/**
 * One-off: the static OG image the build ships if Satori or resvg fail (D13).
 * No product name on it, so it never goes stale on a rename. With a brand
 * palette (`BRAND.colors`) it is the same card as the generated ones (Ink
 * ground, Chalk text, a Lime eyebrow); otherwise the site's white canvas.
 * Rerun after a palette change. Writes src/assets/og/fallback.png.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';
import { BRAND } from '@ocopus/brand';

const font = (p) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const C = BRAND.colors;
const GROUND = C ? C.ink.hex : '#ffffff';
const INK = C ? C.chalk.hex : '#181716';
const MUTED = C ? '#a7acb1' : '#6e6d6c'; // 8.4:1 on Ink
const ACCENT = C ? C.lime.hex : '#181716';

const h = (type, style, children) => ({ type, props: { style, children } });
const tree = h(
  'div',
  { width: 1200, height: 630, display: 'flex', flexDirection: 'column', justifyContent: 'center', background: GROUND, padding: 72, color: INK, fontFamily: 'Inter' },
  [
    h('span', { fontSize: 26, color: ACCENT }, 'Restaurant POS and billing'),
    h('span', { fontSize: 68, fontWeight: 500, lineHeight: 1.08, letterSpacing: -2, marginTop: 20, maxWidth: 1056 }, 'Billing, kitchen and tables for restaurants in India'),
    h('span', { fontSize: 22, color: MUTED, marginTop: 40 }, 'For restaurants, cafés, bars and food trucks'),
  ],
);
const svg = await satori(tree, {
  width: 1200,
  height: 630,
  fonts: [
    { name: 'Inter', data: font('src/assets/fonts/sans-500.ttf'), weight: 500, style: 'normal' },
    { name: 'Inter', data: font('src/assets/fonts/sans-400.ttf'), weight: 400, style: 'normal' },
  ],
});
mkdirSync('src/assets/og', { recursive: true });
writeFileSync('src/assets/og/fallback.png', new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng());
console.log('wrote src/assets/og/fallback.png');
