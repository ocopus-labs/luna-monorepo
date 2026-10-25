/**
 * RX-19 (retail-plan §2.2): read a barcode or QR code from the device camera.
 * The browser's own `BarcodeDetector` when it has one (Android, ChromeOS,
 * macOS Chromium); otherwise zxing-cpp as wasm, loaded on first use in its
 * own chunk (`./zxing-reader`). Nothing here runs until the cashier taps the
 * camera button, and nothing leaves the device: frames are decoded locally.
 */

/** What the till reads: retail barcodes, Code 128/39 (our receipts, tags) and QR (return credits). */
export const NATIVE_SCAN_FORMATS = [
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_128',
  'code_39',
  'qr_code',
] as const;

export interface CodeReader {
  readonly kind: 'native' | 'zxing';
  /** The first code in the current frame of `video`, or null. */
  read(video: HTMLVideoElement): Promise<string | null>;
}

interface NativeDetector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface NativeDetectorClass {
  new (options: { formats: string[] }): NativeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

/** The formats the native detector supports out of ours; empty = don't use it. */
export async function nativeFormats(
  Detector: NativeDetectorClass | undefined,
): Promise<string[]> {
  if (!Detector) return [];
  try {
    const supported = (await Detector.getSupportedFormats?.()) ?? [];
    return NATIVE_SCAN_FORMATS.filter((f) => supported.includes(f));
  } catch {
    return [];
  }
}

/** Longest side of a frame handed to the wasm decoder (speed over a 1080p frame). */
const ZXING_MAX_SIDE = 960;

/**
 * A reader for this browser: native when it supports at least the retail
 * barcodes we sell by (EAN-13 and Code 128), else the wasm decoder.
 */
export async function createCodeReader(
  scope: { BarcodeDetector?: unknown } = globalThis as { BarcodeDetector?: unknown },
): Promise<CodeReader> {
  const Detector = scope.BarcodeDetector as NativeDetectorClass | undefined;
  const formats = await nativeFormats(Detector);
  if (Detector && formats.includes('ean_13') && formats.includes('code_128')) {
    const detector = new Detector({ formats });
    return {
      kind: 'native',
      async read(video) {
        const found = await detector.detect(video);
        return found.find((f) => f.rawValue)?.rawValue ?? null;
      },
    };
  }
  const { readFrame } = await import('./zxing-reader');
  let canvas: HTMLCanvasElement | null = null;
  return {
    kind: 'zxing',
    async read(video) {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return null;
      const scale = Math.min(1, ZXING_MAX_SIDE / Math.max(w, h));
      canvas ??= document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return readFrame(ctx.getImageData(0, 0, canvas.width, canvas.height));
    },
  };
}

export type CameraProblem = 'denied' | 'none' | 'unavailable';

/** Why the camera didn't start, in the three ways the sheet explains. */
export function cameraProblemOf(error: unknown): CameraProblem {
  const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'none';
  return 'unavailable';
}

/** The back camera when there is one. */
export function openCamera(media: Pick<MediaDevices, 'getUserMedia'>): Promise<MediaStream> {
  return media.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
}
