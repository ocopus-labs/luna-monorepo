import { describe, expect, it } from 'vitest';
import { imageRef, parseCloudinaryUrl } from '../src/media/cloudinary';

const CLOUD = 'ocopus-test';
const ORIGINAL = `https://res.cloudinary.com/${CLOUD}/image/upload/v1760000000/catalog-images/abc123.jpg`;

describe('Cloudinary URL builder (READ-01)', () => {
  it('inserts the canonical preset after /upload/ and keeps the version', () => {
    expect(imageRef(ORIGINAL, 'tile', { cloud: CLOUD })).toEqual({
      src: `https://res.cloudinary.com/${CLOUD}/image/upload/ar_4:3,c_fill,g_auto,w_240/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg`,
      srcset:
        `https://res.cloudinary.com/${CLOUD}/image/upload/ar_4:3,c_fill,g_auto,w_240/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg 1x, ` +
        `https://res.cloudinary.com/${CLOUD}/image/upload/ar_4:3,c_fill,g_auto,w_480/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg 2x`,
      width: 240,
      height: 180,
      cacheable: true,
      original: ORIGINAL,
    });
  });

  it('snapshots every preset at 1x (one string per preset, never dpr_auto/w_auto)', () => {
    const presets = ['thumb', 'tile', 'hero', 'logo', 'avatar', 'print', 'floor', 'row'] as const;
    const out = Object.fromEntries(
      presets.map((p) => [p, imageRef(ORIGINAL, p, { cloud: CLOUD })!.src.split('/upload/')[1]]),
    );
    expect(out).toEqual({
      thumb: 'c_fill,g_auto,h_64,w_64/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
      tile: 'ar_4:3,c_fill,g_auto,w_240/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
      hero: 'c_fill,g_auto,h_320,w_320/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
      logo: 'c_pad,b_transparent,h_64,w_64/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
      avatar: 'c_fill,g_face,h_64,w_64/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
      print: 'c_fit,w_256/e_grayscale/f_png,q_auto/v1760000000/catalog-images/abc123.jpg',
      floor: 'c_limit,w_1600/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
      row: 'c_fill,g_auto,h_112,w_112/f_auto,q_auto/v1760000000/catalog-images/abc123.jpg',
    });
    for (const p of presets) {
      const ref = imageRef(ORIGINAL, p, { cloud: CLOUD })!;
      expect(ref.src + (ref.srcset ?? '')).not.toMatch(/dpr_auto|w_auto/);
    }
    // Print has one size only: no srcset.
    expect(imageRef(ORIGINAL, 'print', { cloud: CLOUD })!.srcset).toBeUndefined();
  });

  it('replaces transformations already in the stored URL', () => {
    const stored = `https://res.cloudinary.com/${CLOUD}/image/upload/c_limit,w_1600/q_auto/v17/business-logos/l.png`;
    expect(imageRef(stored, 'logo', { cloud: CLOUD })!.src).toBe(
      `https://res.cloudinary.com/${CLOUD}/image/upload/c_pad,b_transparent,h_64,w_64/f_auto,q_auto/v17/business-logos/l.png`,
    );
  });

  it('passes foreign, unversioned and non-Cloudinary URLs through untouched', () => {
    for (const src of [
      `https://res.cloudinary.com/someone-else/image/upload/v1/x.jpg`,
      `https://res.cloudinary.com/${CLOUD}/image/upload/catalog-images/no-version.jpg`,
      `https://res.cloudinary.com/${CLOUD}/video/upload/v1/x.mp4`,
      `http://res.cloudinary.com/${CLOUD}/image/upload/v1/x.jpg`,
      `https://res.cloudinary.com/${CLOUD}/image/upload/v1/x.jpg?sig=1`,
      'https://lh3.googleusercontent.com/a/photo.jpg',
      'data:image/png;base64,iVBORw0KGgo=',
      '/local/logo.png',
    ]) {
      const ref = imageRef(src, 'thumb', { cloud: CLOUD })!;
      expect(ref.src, src).toBe(src);
      expect(ref.srcset, src).toBeUndefined();
      expect(ref.cacheable, src).toBe(false);
      expect(ref.original, src).toBe(src);
    }
  });

  it('without a configured cloud nothing is transformed', () => {
    expect(imageRef(ORIGINAL, 'tile')!.src).toBe(ORIGINAL);
    expect(imageRef(ORIGINAL, 'tile', { cloud: '  ' })!.cacheable).toBe(false);
  });

  it('null or empty src → null (the caller renders the initial)', () => {
    expect(imageRef(null, 'thumb', { cloud: CLOUD })).toBeNull();
    expect(imageRef('', 'thumb', { cloud: CLOUD })).toBeNull();
    expect(imageRef(undefined, 'thumb', { cloud: CLOUD })).toBeNull();
  });

  it('parses only versioned image delivery paths', () => {
    expect(parseCloudinaryUrl(ORIGINAL)).toEqual({
      cloud: CLOUD,
      tail: 'v1760000000/catalog-images/abc123.jpg',
    });
    expect(parseCloudinaryUrl('not a url')).toBeNull();
    expect(parseCloudinaryUrl(`https://res.cloudinary.com/${CLOUD}/image/upload/v1`)).toBeNull();
  });
});
