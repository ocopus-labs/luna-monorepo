/**
 * UI fragments for the v2 system (marketing-v2-brief §5.1): tight crops of
 * the real app screenshots in public/shots, used as the floating cards in the
 * hero and inside the bento tiles. Nothing is redrawn: each fragment is a
 * rectangle of a 1600 px master, re-encoded to AVIF + WebP in public/frags,
 * with its size written to src/assets/frags/manifest.json.
 *
 *   node scripts/crop-fragments.mjs
 *
 * Rectangles are in master pixels (1600 × 1000 for desktop shots, 780 wide
 * for phone shots). Re-run after `shots:encode` if the screenshots change.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';

/** id → [source shot, master width, left, top, width, height]. */
const FRAGMENTS = {
  'kds-ticket': ['kds-queue', 1600, 12, 66, 310, 290],
  'upi-qr': ['pos-payment-upi', 1600, 150, 385, 390, 420],
  'gst-payable': ['gst-month', 1600, 168, 188, 396, 132],
  'now-panel': ['dashboard-owner', 1600, 1118, 286, 398, 516],
  'inventory-variance': ['inventory-count', 1600, 168, 362, 760, 258],
  'customer-card': ['customer-profile', 1600, 986, 18, 594, 520],
  'team-rota': ['team-schedule', 1600, 168, 340, 880, 362],
  'drawer-close': ['drawer-close', 1600, 986, 132, 594, 252],
};

const OUT = 'public/frags';
mkdirSync(OUT, { recursive: true });
mkdirSync('src/assets/frags', { recursive: true });
const manifest = {};
for (const [id, [shot, master, left, top, width, height]] of Object.entries(FRAGMENTS)) {
  const src = `public/shots/${shot}-${master}.webp`;
  const img = sharp(src).extract({ left, top, width, height });
  await img.clone().avif({ quality: 62, effort: 6 }).toFile(`${OUT}/${id}.avif`);
  await img.clone().webp({ quality: 86 }).toFile(`${OUT}/${id}.webp`);
  manifest[id] = { width, height, from: shot };
  console.log(`${id}: ${width}×${height} from ${shot}`);
}
writeFileSync('src/assets/frags/manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
