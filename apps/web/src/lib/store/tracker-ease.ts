import type { LatLng } from '@ocopus/ui/maps';

/**
 * The rider's glide between two pings (MAP-5): a short ease-in-out on
 * `requestAnimationFrame`. A hidden tab gets no frames, so the glide simply
 * waits; the tracker jumps instead in a hidden tab or with reduced motion.
 */
export interface RiderEase {
  cancel(): void;
}

/** How long a glide takes (ms): short, so the dot never lags the next ping. */
export const RIDER_EASE_MS = 1_200;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The point `t` (0–1) of the way from `a` to `b`. */
export function between(a: LatLng, b: LatLng, t: number): LatLng {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

export function easeRider(
  from: LatLng,
  to: LatLng,
  onFrame: (p: LatLng) => void,
  { duration = RIDER_EASE_MS, raf = globalThis.requestAnimationFrame, caf = globalThis.cancelAnimationFrame } = {},
): RiderEase {
  if (!raf) {
    onFrame(to);
    return { cancel: () => undefined };
  }
  let start: number | null = null;
  let id = 0;
  let done = false;
  const step = (now: number) => {
    if (done) return;
    start ??= now;
    const t = Math.min(1, (now - start) / duration);
    onFrame(t >= 1 ? to : between(from, to, easeInOut(t)));
    if (t < 1) id = raf(step);
    else done = true;
  };
  id = raf(step);
  return {
    cancel() {
      done = true;
      caf?.(id);
    },
  };
}

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** The box around some points. */
export function boundsOf(points: readonly LatLng[]): Bounds {
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  return {
    west: Math.min(...lngs),
    south: Math.min(...lats),
    east: Math.max(...lngs),
    north: Math.max(...lats),
  };
}
