/**
 * One-off: the brand-neutral static OG image the build ships if Satori or
 * resvg fail (D13). No product name on it, so it never goes stale on a brand
 * change. Writes src/assets/og/fallback.png.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import satori from 'satori';

const font = (p) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};
const h = (type, style, children) => ({ type, props: { style, children } });
const tree = h(
  'div',
  { width: 1200, height: 630, display: 'flex', flexDirection: 'column', justifyContent: 'center', background: '#ffffff', padding: 88, color: '#181716', fontFamily: 'Inter' },
  [
    h('span', { fontSize: 28, color: '#1f5b40' }, 'POS for restaurants in India'),
    h('span', { fontSize: 72, fontWeight: 500, lineHeight: 1.05, letterSpacing: -2, marginTop: 24 }, 'Billing, kitchen and tables for restaurants in India'),
    h('span', { fontSize: 26, color: '#6e6d6c', marginTop: 32 }, 'For restaurants, cafés, bars and food trucks'),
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
