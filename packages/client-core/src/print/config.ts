import { isLunaLocale } from '@ocopus/i18n';
import {
  isCodepageMapping,
  isLabelDpi,
  isLabelLanguage,
  isLabelPresetId,
  isPaperWidth,
} from '@ocopus/print';
import { STORAGE_KEYS, readStored, writeStored, type StorageAreas } from '../storage/registry';
import { isLabelPrinter, parseTarget, targetKey, type ConfiguredPrinter } from './bridge';

/**
 * This device's printer setup (tauri-offline-brief §3.10 "Printer routing"):
 * the printers, which one prints receipts, which prints each kitchen
 * station's KOT, and whether a cash tender kicks the drawer. Device config
 * in phase 1; it becomes a business setting later so the hub can route.
 */
export interface DevicePrinterConfig {
  readonly printers: readonly ConfiguredPrinter[];
  readonly receiptPrinterId: string | null;
  /**
   * Kitchen lines no mapped station takes (a category in no station, a
   * station without a printer). Null = they aren't printed natively; the
   * till falls back to the browser print for them.
   */
  readonly kotPrinterId: string | null;
  /** Kitchen station id → printer id. */
  readonly stationPrinters: Readonly<Record<string, string>>;
  /** Kick the receipt printer's drawer when a cash payment is recorded. */
  readonly cashDrawer: boolean;
  /**
   * i18n PR 3 (decision D1): bills are English; `true` adds a line in the
   * receipt printer's language under it (the thank-you, and item names the
   * menu has in that language). Nothing is added when that language is
   * English. Statutory particulars never change. Default on.
   */
  readonly billLocalLine: boolean;
  /**
   * RX-14: the label printer price tags go to (a `tspl`/`zpl` printer).
   * Null = tags print on an A4 sticker sheet through the browser.
   */
  readonly labelPrinterId: string | null;
}

export const EMPTY_PRINTER_CONFIG: DevicePrinterConfig = {
  printers: [],
  receiptPrinterId: null,
  kotPrinterId: null,
  stationPrinters: {},
  cashDrawer: false,
  billLocalLine: true,
  labelPrinterId: null,
};

/** Reads a stored config, dropping anything malformed and any id that points nowhere. */
export function parsePrinterConfig(raw: unknown): DevicePrinterConfig {
  if (!raw || typeof raw !== 'object') return EMPTY_PRINTER_CONFIG;
  const r = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const printers: ConfiguredPrinter[] = [];
  for (const p of Array.isArray(r.printers) ? r.printers : []) {
    if (!p || typeof p !== 'object') continue;
    const x = p as Record<string, unknown>;
    const target = parseTarget(x.target);
    if (typeof x.id !== 'string' || !x.id || seen.has(x.id) || !target) continue;
    seen.add(x.id);
    printers.push({
      id: x.id,
      name: typeof x.name === 'string' && x.name.trim() ? x.name.trim().slice(0, 40) : 'Printer',
      target,
      paperWidth: isPaperWidth(x.paperWidth) ? x.paperWidth : 80,
      mode: x.mode === 'raster' ? 'raster' : 'text',
      ...(isCodepageMapping(x.codepageMapping) && { codepageMapping: x.codepageMapping }),
      ...(isLunaLocale(x.language) && { language: x.language }),
      ...labelFields(x),
    });
  }
  // RX-14: receipts, KOTs and stations go to receipt printers; tags to label printers.
  const labelIds = new Set(printers.filter(isLabelPrinter).map((p) => p.id));
  const known = (id: unknown): string | null =>
    typeof id === 'string' && seen.has(id) && !labelIds.has(id) ? id : null;
  const stationPrinters: Record<string, string> = {};
  if (r.stationPrinters && typeof r.stationPrinters === 'object') {
    for (const [station, printer] of Object.entries(r.stationPrinters as Record<string, unknown>)) {
      const id = known(printer);
      if (station && id) stationPrinters[station] = id;
    }
  }
  return {
    printers,
    receiptPrinterId: known(r.receiptPrinterId),
    kotPrinterId: known(r.kotPrinterId),
    stationPrinters,
    cashDrawer: r.cashDrawer === true,
    billLocalLine: r.billLocalLine !== false,
    labelPrinterId:
      typeof r.labelPrinterId === 'string' && labelIds.has(r.labelPrinterId)
        ? r.labelPrinterId
        : null,
  };
}

/** RX-14: a stored printer's protocol and label roll; nothing for ESC/POS. */
function labelFields(x: Record<string, unknown>): Partial<ConfiguredPrinter> {
  if (!isLabelLanguage(x.protocol)) return {};
  const l = x.label && typeof x.label === 'object' ? (x.label as Record<string, unknown>) : {};
  return {
    protocol: x.protocol,
    label: {
      preset: isLabelPresetId(l.preset) ? l.preset : '50x25',
      dpi: isLabelDpi(l.dpi) ? l.dpi : 203,
    },
  };
}

export function readPrinterConfig(areas: StorageAreas): DevicePrinterConfig {
  return parsePrinterConfig(readStored<unknown>(areas, STORAGE_KEYS.devicePrinters));
}

export function writePrinterConfig(areas: StorageAreas, config: DevicePrinterConfig): void {
  writeStored(areas, STORAGE_KEYS.devicePrinters, parsePrinterConfig(config));
}

/**
 * Adds a printer (or replaces the one with the same id). The first receipt
 * printer becomes the receipt and KOT printer; the first label printer the
 * label printer (RX-14). Re-parsed, so a printer that changed kind loses the
 * roles it can no longer have.
 */
export function upsertPrinter(
  config: DevicePrinterConfig,
  printer: ConfiguredPrinter,
): DevicePrinterConfig {
  const exists = config.printers.some((p) => p.id === printer.id);
  const printers = exists
    ? config.printers.map((p) => (p.id === printer.id ? printer : p))
    : [...config.printers, printer];
  const label = isLabelPrinter(printer);
  return parsePrinterConfig({
    ...config,
    printers,
    receiptPrinterId: config.receiptPrinterId ?? (label ? null : printer.id),
    kotPrinterId: config.kotPrinterId ?? (label ? null : printer.id),
    labelPrinterId: config.labelPrinterId ?? (label ? printer.id : null),
  });
}

/** Removes a printer and every role and station mapping that pointed at it. */
export function removePrinter(config: DevicePrinterConfig, id: string): DevicePrinterConfig {
  return parsePrinterConfig({ ...config, printers: config.printers.filter((p) => p.id !== id) });
}

/** The configured printer at the same address, if any (no duplicates when adding). */
export function findSamePrinter(
  config: DevicePrinterConfig,
  printer: Pick<ConfiguredPrinter, 'target'>,
): ConfiguredPrinter | null {
  const key = targetKey(printer.target);
  return config.printers.find((p) => targetKey(p.target) === key) ?? null;
}

/** True when anything prints natively on this device. */
export function hasNativePrinter(config: DevicePrinterConfig): boolean {
  return config.printers.length > 0;
}
