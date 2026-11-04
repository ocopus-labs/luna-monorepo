import { describe, expect, it, vi } from 'vitest';
import { cameraProblemOf, createCodeReader, nativeFormats, openCamera } from './camera-scan';

// RX-19: the camera scan picks the browser's BarcodeDetector when it can read
// retail barcodes, else the lazy wasm decoder; and explains a camera that
// won't start in one of three ways.

function detector(supported: string[], hits: string[] = []) {
  const made: { formats: string[] }[] = [];
  class FakeDetector {
    static getSupportedFormats = vi.fn(async () => supported);
    constructor(options: { formats: string[] }) {
      made.push(options);
    }
    detect = vi.fn(async () => hits.map((rawValue) => ({ rawValue })));
  }
  return { FakeDetector, made };
}

vi.mock('./zxing-reader', () => ({ readFrame: vi.fn(async () => 'from-wasm') }));

describe('camera scan reader (RX-19)', () => {
  it('uses the native detector with the formats we read that it supports', async () => {
    const { FakeDetector, made } = detector(
      ['ean_13', 'code_128', 'qr_code', 'aztec'],
      ['2900000000011'],
    );
    const reader = await createCodeReader({ BarcodeDetector: FakeDetector });
    expect(reader.kind).toBe('native');
    expect(made[0]!.formats).toEqual(['ean_13', 'code_128', 'qr_code']);
    expect(await reader.read({} as HTMLVideoElement)).toBe('2900000000011');
  });

  it('a frame with nothing in it reads null', async () => {
    const { FakeDetector } = detector(['ean_13', 'code_128']);
    const reader = await createCodeReader({ BarcodeDetector: FakeDetector });
    expect(await reader.read({} as HTMLVideoElement)).toBeNull();
  });

  it('falls back to the wasm decoder without a detector, or one that cannot read retail codes', async () => {
    expect((await createCodeReader({})).kind).toBe('zxing');
    const { FakeDetector } = detector(['qr_code']);
    expect((await createCodeReader({ BarcodeDetector: FakeDetector })).kind).toBe('zxing');
  });

  it('a detector that throws on getSupportedFormats is not used', async () => {
    class Broken {
      static getSupportedFormats = async () => {
        throw new Error('nope');
      };
    }
    expect(await nativeFormats(Broken as never)).toEqual([]);
  });

  it('asks for the back camera, video only', async () => {
    const getUserMedia = vi.fn(async () => ({}) as MediaStream);
    await openCamera({ getUserMedia });
    expect(getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: false,
        video: expect.objectContaining({ facingMode: { ideal: 'environment' } }),
      }),
    );
  });

  it('names why the camera did not start', () => {
    expect(cameraProblemOf({ name: 'NotAllowedError' })).toBe('denied');
    expect(cameraProblemOf({ name: 'SecurityError' })).toBe('denied');
    expect(cameraProblemOf({ name: 'NotFoundError' })).toBe('none');
    expect(cameraProblemOf({ name: 'NotReadableError' })).toBe('unavailable');
    expect(cameraProblemOf(new Error('x'))).toBe('unavailable');
  });
});
