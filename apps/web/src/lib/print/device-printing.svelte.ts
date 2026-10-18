import {
  EMPTY_PRINTER_CONFIG,
  browserStorage,
  createTillPrinter,
  detectRuntime,
  fetchStations,
  formatDateTime,
  ordersKeys,
  stationsSelect,
  readPrinterConfig,
  writePrinterConfig,
  type CreateCanvas,
  type DevicePrinterConfig,
  type KitchenStation,
  type NativePrintTransport,
  type PolicyClient,
  type TillPrinter,
} from '@ocopus/client-core';
import { i18n } from '$lib/i18n/locale.svelte';
import { IS_SPA } from '$lib/platform';
import { readCache } from '$lib/local/store';

/**
 * Printing on this device (TAURI-05 / NAT-05). The web build never prints
 * natively: it has no transport and keeps `window.print()` (tauri-offline-
 * brief B8). In the app build (SPA) the shell's transport is picked at
 * runtime: the Capacitor plugin on Android, the Rust commands in the Windows
 * desktop app (each its own lazy chunk), nothing in a plain browser.
 *
 * The printer config is device storage (`device-printers`), read once and
 * kept in this rune state so the setup screen and the till see the same.
 */

export type PrintRuntime = 'capacitor' | 'tauri' | 'preview' | null;

/**
 * Screenshot and e2e runs of the SPA in a desktop browser have no printer
 * plugin. A test injects a fake transport as `window.__ocopusPrintPreview`
 * (Playwright `addInitScript`); it's honoured only under automation
 * (`navigator.webdriver`), so a real browser or app never picks it up.
 */
function previewTransport(): NativePrintTransport | null {
  const w = window as unknown as { __ocopusPrintPreview?: NativePrintTransport };
  return navigator.webdriver && w.__ocopusPrintPreview ? w.__ocopusPrintPreview : null;
}

export function printRuntime(): PrintRuntime {
  if (!IS_SPA || typeof window === 'undefined') return null;
  if (previewTransport()) return 'preview';
  const runtime = detectRuntime();
  if (runtime === 'capacitor-android') return 'capacitor';
  if (runtime === 'tauri') return 'tauri';
  return null;
}

/** A browser canvas for raster (bitmap) printers and Hindi/Marathi lines. */
export const createCanvas: CreateCanvas = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas as unknown as ReturnType<CreateCanvas>;
};

let devanagari: Promise<void> | null = null;

/**
 * i18n PR 3: the bundled Noto Sans Devanagari (`$lib/i18n/devanagari.css`)
 * has a `unicode-range`, so an English screen never downloaded it. A canvas
 * doesn't trigger the download either, so load it (both weights the tickets
 * use) before the first Devanagari line is drawn, or it comes out in a
 * fallback face or as boxes. Once per app session; a failure retries next time.
 */
export function prepareDevanagari(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return Promise.resolve();
  devanagari ??= Promise.all([
    document.fonts.load('22px "Noto Sans Devanagari Variable"', 'क्ष'),
    document.fonts.load('bold 22px "Noto Sans Devanagari Variable"', 'क्ष'),
  ]).then(
    () => undefined,
    () => {
      devanagari = null;
    },
  );
  return devanagari;
}

/** The till printer over a transport, with this device's language, canvas and fonts. */
export function tillPrinterFor(
  transport: NativePrintTransport,
  config: () => DevicePrinterConfig,
  timezone?: string,
): TillPrinter {
  return createTillPrinter({
    transport,
    config,
    // KOTs in the printer's language, bills in English (client-core asks).
    formatTimestamp: (at, locale) =>
      formatDateTime(at, { locale, ...(timezone && { timeZone: timezone }) }),
    ...(timezone && { timeZone: timezone }),
    createCanvas,
    locale: () => i18n.locale,
    prepareFonts: prepareDevanagari,
  });
}

class DevicePrinting {
  config = $state.raw<DevicePrinterConfig>(EMPTY_PRINTER_CONFIG);
  #loaded = false;
  #transport: Promise<NativePrintTransport | null> | null = null;
  #stations = new Map<string, Promise<KitchenStation[]>>();

  /** Reads the stored config (app build only; the web build stays empty). */
  load(): DevicePrinterConfig {
    if (!this.#loaded && printRuntime()) {
      this.#loaded = true;
      this.config = readPrinterConfig(browserStorage());
    }
    return this.config;
  }

  save(next: DevicePrinterConfig): void {
    writePrinterConfig(browserStorage(), next);
    this.config = readPrinterConfig(browserStorage());
    this.#loaded = true;
  }

  /** The shell's transport, or null (web build, plain browser). */
  transport(): Promise<NativePrintTransport | null> {
    const runtime = printRuntime();
    const lazy = (load: () => Promise<NativePrintTransport>) =>
      load().catch(() => {
        this.#transport = null;
        return null;
      });
    this.#transport ??=
      runtime === 'capacitor'
        ? lazy(() => import('$lib/native/print').then((m) => m.capacitorPrintTransport()))
        : runtime === 'tauri'
          ? lazy(() => import('$lib/native/tauri').then((m) => m.printTransport()))
          : Promise.resolve(runtime === 'preview' ? previewTransport() : null);
    return this.#transport;
  }

  /** The till's printer when this device has printers set up, else null (use `window.print()`). */
  async till(timezone: string): Promise<TillPrinter | null> {
    if (this.load().printers.length === 0) return null;
    const transport = await this.transport();
    if (!transport) return null;
    return tillPrinterFor(transport, () => this.config, timezone);
  }

  /**
   * The business's kitchen stations for KOT routing, fetched once per
   * business per app session. No stations (or no access to them) means one
   * ticket on the KOT printer.
   */
  stations(client: PolicyClient, businessId: string, refresh = false): Promise<KitchenStation[]> {
    let p = refresh ? undefined : this.#stations.get(businessId);
    if (!p) {
      p = fetchStations(client, businessId).catch(async () => {
        this.#stations.delete(businessId);
        // Offline (OFF-04): the stations this device saved, so KOTs still go
        // to the right kitchen printer. The family is class A (no money, no PII).
        const hit = await readCache
          ?.read(businessId, JSON.stringify(ordersKeys.stations(businessId)))
          .catch(() => undefined);
        return hit ? stationsSelect(hit.value) : [];
      });
      this.#stations.set(businessId, p);
    }
    return p;
  }
}

export const devicePrinting = new DevicePrinting();
