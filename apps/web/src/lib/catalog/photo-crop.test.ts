import { describe, expect, it } from 'vitest';
import { CROP_MAX_ZOOM, cropRect, initialView, outputEdge, panned, zoomed } from './photo-crop';

const P = { width: 4000, height: 3000 };

describe('take photo: the square crop', () => {
  it('starts on the largest centred square', () => {
    expect(cropRect(P, initialView(P))).toEqual({ sx: 500, sy: 0, side: 3000 });
    expect(
      cropRect({ width: 1080, height: 1920 }, initialView({ width: 1080, height: 1920 })),
    ).toEqual({ sx: 0, sy: 420, side: 1080 });
  });

  it('zooms around the centre, between 1× and the cap', () => {
    let v = initialView(P);
    v = zoomed(P, v, 1);
    expect(cropRect(P, v)).toEqual({ sx: 800, sy: 300, side: 2400 });
    for (let i = 0; i < 20; i++) v = zoomed(P, v, 1);
    expect(v.zoom).toBe(CROP_MAX_ZOOM);
    for (let i = 0; i < 20; i++) v = zoomed(P, v, -1);
    expect(v.zoom).toBe(1);
  });

  it('pans with the finger and never leaves the picture', () => {
    const start = initialView(P);
    // Drag right by half the viewport: the square moves left by half its side.
    const moved = panned(P, start, { dx: 150, dy: 0 }, 300);
    expect(cropRect(P, moved).sx).toBe(0);
    const far = panned(P, start, { dx: -10_000, dy: -10_000 }, 300);
    expect(cropRect(P, far)).toEqual({ sx: 1000, sy: 0, side: 3000 });
  });

  it('never upscales and caps the output', () => {
    expect(outputEdge(3000)).toBe(1200);
    expect(outputEdge(640.4)).toBe(640);
  });
});
