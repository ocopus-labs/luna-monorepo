import manifest from '../assets/shots/manifest.json';

/**
 * Re-shot app screenshots (brief §8.2). `apps/web/e2e/marketing-shots.spec.ts`
 * captures them through the web app with the placeholder brand and a seeded
 * demo restaurant; `scripts/encode-shots.mjs` encodes AVIF + WebP widths into
 * public/shots and writes the manifest this reads.
 */

export interface ShotEntry {
  /** Intrinsic size of the master, CSS px. */
  readonly width: number;
  readonly height: number;
  /** Encoded widths available in public/shots. */
  readonly widths: readonly number[];
}

const SHOTS = manifest as Record<string, ShotEntry>;

export function shot(name: string): ShotEntry | null {
  return SHOTS[name] ?? null;
}

export function srcset(name: string, entry: ShotEntry, ext: 'avif' | 'webp'): string {
  return entry.widths.map((w) => `/shots/${name}-${w}.${ext} ${w}w`).join(', ');
}
