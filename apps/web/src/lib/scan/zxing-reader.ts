import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
// Served from our own origin (never the library's CDN default): works offline
// in the apps and needs no third-party connect-src.
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

/**
 * RX-19: the camera fallback decoder (zxing-cpp compiled to wasm), for
 * browsers without the native `BarcodeDetector` (Windows Chromium, Firefox,
 * older Android WebViews). Only `camera-scan.ts` imports this file, and only
 * through a dynamic `import()`, so it and the wasm stay out of every
 * first-render chunk (`scripts/check-lazy-vendors.mjs` fails the build
 * otherwise).
 */
export const ZXING_FORMATS = [
  'EAN13',
  'EAN8',
  'UPCA',
  'UPCE',
  'Code128',
  'Code39',
  'QRCode',
] as const;

let ready: Promise<unknown> | null = null;

function prepare(): Promise<unknown> {
  ready ??= prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm') ? wasmUrl : prefix + path,
    },
    fireImmediately: true,
  }).catch((e: unknown) => {
    ready = null;
    throw e;
  });
  return ready;
}

/** The first valid code in a frame, or null. */
export async function readFrame(image: ImageData): Promise<string | null> {
  await prepare();
  const results = await readBarcodes(image, {
    formats: [...ZXING_FORMATS],
    tryHarder: true,
    maxNumberOfSymbols: 1,
  });
  const hit = results.find((r) => r.isValid && r.text);
  return hit ? hit.text : null;
}
