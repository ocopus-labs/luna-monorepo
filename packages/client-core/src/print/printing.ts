import { LOCALE_NAMES, type LunaLocale } from '@ocopus/i18n';
import {
  DocumentBuilder,
  columnsFor,
  documentNeedsRaster,
  drawerKick,
  encodeEscPos,
  encodeHybrid,
  encodeRaster,
  kotDocument,
  receiptDocument,
  type CreateCanvas,
  type PrintDocument,
  type ReceiptData,
} from '@ocopus/print';
import type { KitchenStation } from '../orders/model';
import type { PosKot, PosReceipt } from '../pos/documents';
import {
  PrinterError,
  describeTarget,
  type ConfiguredPrinter,
  type NativePrintTransport,
  type PrintResult,
} from './bridge';
import type { DevicePrinterConfig } from './config';
import { kotDataFromPosKot, receiptDataFromPosReceipt } from './documents';
import { kotLabels, localThanks } from './labels';
import { routeKot, type KotLine } from './routing';

/**
 * The till's printing, over a native transport and this device's config:
 * KOTs split per station, the receipt, the drawer. Framework-free; the web
 * app wires it to the shell it runs in.
 */
export interface TillPrinterOptions {
  readonly transport: NativePrintTransport;
  readonly config: () => DevicePrinterConfig;
  /**
   * Business-timezone date/time for tickets, in `locale`'s month names with
   * Western digits. Bills always ask for `en`; a KOT for its language.
   */
  readonly formatTimestamp: (at: Date, locale: LunaLocale) => string;
  /** The business time zone (invoice and supply dates on a receipt, OFF-05a). */
  readonly timeZone?: string;
  /**
   * Needed for raster printers, and (i18n PR 3) for any Hindi or Marathi
   * line: those print as images (a browser canvas). Without one, tickets
   * print in English.
   */
  readonly createCanvas?: CreateCanvas;
  /**
   * i18n PR 3: this device's language, which a printer with no language of
   * its own prints its KOTs in (decision: KOT = the device's language).
   * Default English.
   */
  readonly locale?: () => LunaLocale;
  /**
   * Resolves once the Devanagari font can draw (the web app's
   * `document.fonts.load`), so the first image isn't drawn in a fallback
   * face or as boxes. Awaited before any document with an image line.
   */
  readonly prepareFonts?: () => Promise<void>;
}

export interface KotPrintOutcome {
  /** Tickets sent to printers. */
  readonly printed: number;
  /** Lines nothing here could print: send them through the browser print. */
  readonly unrouted: readonly KotLine[];
  /** Printers that failed, by name, with the error and the lines that didn't print. */
  readonly failures: readonly {
    readonly printer: string;
    readonly error: unknown;
    readonly items: readonly KotLine[];
  }[];
}

export interface TillPrinter {
  /** Anything configured at all. */
  readonly configured: () => boolean;
  printKot(
    kot: PosKot,
    context: {
      readonly orderTypeLabel: string;
      readonly stations: readonly KitchenStation[];
      readonly businessName?: string | null;
    },
  ): Promise<KotPrintOutcome>;
  /** Null when there's no receipt printer (the caller falls back to the browser). */
  printReceipt(receipt: PosReceipt): Promise<PrintResult | null>;
  /**
   * A receipt laid out from data the device built (OFF-04: the provisional
   * bill offline, "not a tax invoice"). Null = no receipt printer here.
   */
  printBill(data: ReceiptData): Promise<PrintResult | null>;
  /** Pulse the receipt printer's drawer; false when there's no receipt printer. */
  kickDrawer(): Promise<boolean>;
  /** A short test page on one printer. */
  testPrint(printer: ConfiguredPrinter, deviceName?: string): Promise<PrintResult>;
  /** Drawer pulse on one printer (setup screen). */
  testDrawer(printer: ConfiguredPrinter): Promise<PrintResult>;
}

export function createTillPrinter(options: TillPrinterOptions): TillPrinter {
  const { transport, config } = options;

  const fontsReady = async (): Promise<void> => {
    // A font that never loads must not stop the kitchen: draw with what's there.
    await options.prepareFonts?.().catch(() => undefined);
  };
  const encode = async (printer: ConfiguredPrinter, doc: PrintDocument): Promise<Uint8Array> => {
    const profile = {
      paperWidth: printer.paperWidth,
      ...(printer.codepageMapping && { codepageMapping: printer.codepageMapping }),
    };
    if (printer.mode === 'raster') {
      if (!options.createCanvas) {
        throw new PrinterError(
          'PRINTER_RASTER_UNAVAILABLE',
          'This device can’t draw bitmap tickets.',
        );
      }
      await fontsReady();
      return encodeRaster(doc, options.createCanvas, { paperWidth: printer.paperWidth });
    }
    // i18n PR 3: hybrid. Only lines in a script the code pages lack become
    // images; with none, these are exactly the text-mode bytes.
    if (options.createCanvas && documentNeedsRaster(doc)) {
      await fontsReady();
      return encodeHybrid(doc, options.createCanvas, profile);
    }
    return encodeEscPos(doc, profile);
  };
  /**
   * The language a printer prints in: its own, else this device's. English
   * when nothing here can draw Devanagari (no canvas).
   */
  const languageOf = (printer: ConfiguredPrinter): LunaLocale => {
    const locale = printer.language ?? options.locale?.() ?? 'en';
    return options.createCanvas ? locale : 'en';
  };
  /** The bill's local line: the receipt printer's language, when the setting is on. */
  const billLocal = (printer: ConfiguredPrinter): LunaLocale | null => {
    if (!config().billLocalLine) return null;
    const locale = languageOf(printer);
    return locale === 'en' ? null : locale;
  };
  /** Bills: English month names, always (decision D1). */
  const billTimestamp = (at: Date) => options.formatTimestamp(at, 'en');
  const byId = (id: string | null): ConfiguredPrinter | null =>
    (id && config().printers.find((p) => p.id === id)) || null;
  /** The drawer pulse: the shell's own command when it has one (Tauri), else the bytes. */
  const pulse = async (printer: ConfiguredPrinter): Promise<void> => {
    if (transport.openDrawer) await transport.openDrawer(printer.target);
    else await transport.write(printer.target, drawerKick());
  };

  return {
    configured: () => config().printers.length > 0,

    async printKot(kot, context) {
      const cfg = config();
      const { tickets, unrouted } = routeKot(kot.items, context.stations, cfg);
      const failures: { printer: string; error: unknown; items: readonly KotLine[] }[] = [];
      let printed = 0;
      // Each printer is its own transport; send them side by side (G3: KOT < 1 s).
      await Promise.all(
        tickets.map(async (t) => {
          const printer = byId(t.printerId)!;
          try {
            // i18n PR 3: the whole ticket in the printer's language.
            const locale = languageOf(printer);
            const data = kotDataFromPosKot(kot, {
              orderTypeLabel: context.orderTypeLabel,
              businessName: context.businessName ?? null,
              items: t.items,
              stationNames: t.stationNames,
              locale,
            });
            const doc = kotDocument(data, {
              paperWidth: printer.paperWidth,
              formatTimestamp: (at) => options.formatTimestamp(at, locale),
              labels: kotLabels(locale),
            });
            await transport.write(printer.target, await encode(printer, doc));
            printed += 1;
          } catch (error) {
            failures.push({ printer: printer.name, error, items: t.items });
          }
        }),
      );
      return { printed, unrouted, failures };
    },

    async printReceipt(receipt) {
      const printer = byId(config().receiptPrinterId);
      if (!printer) return null;
      const data = receiptDataFromPosReceipt(receipt, {
        ...(options.timeZone && { timeZone: options.timeZone }),
        localLocale: billLocal(printer),
      });
      const doc = receiptDocument(data, {
        paperWidth: printer.paperWidth,
        formatTimestamp: billTimestamp,
      });
      return transport.write(printer.target, await encode(printer, doc));
    },

    async printBill(data) {
      const printer = byId(config().receiptPrinterId);
      if (!printer) return null;
      const local = billLocal(printer);
      const thanks = local && !data.localThanks ? localThanks(local) : null;
      const doc = receiptDocument(thanks ? { ...data, localThanks: thanks } : data, {
        paperWidth: printer.paperWidth,
        formatTimestamp: billTimestamp,
      });
      return transport.write(printer.target, await encode(printer, doc));
    },

    async kickDrawer() {
      const printer = byId(config().receiptPrinterId);
      if (!printer) return false;
      await pulse(printer);
      return true;
    },

    async testPrint(printer, deviceName) {
      const locale = languageOf(printer);
      const builder = new DocumentBuilder(columnsFor(printer.paperWidth))
        .align('center')
        .bold(true)
        .line('Printer test')
        .bold(false)
        .line(printer.name)
        .line(describeTarget(printer.target))
        .rule()
        .align('left')
        .line(`Paper: ${printer.paperWidth} mm, ${columnsFor(printer.paperWidth)} columns`)
        .line(`Mode: ${printer.mode === 'raster' ? 'bitmap' : 'text'}`)
        .line(deviceName ? `From: ${deviceName}` : 'From: this device')
        .line(`At: ${options.formatTimestamp(new Date(), 'en')}`);
      // i18n PR 3: a line in the ticket language proves this printer takes
      // the Devanagari images before the first real KOT.
      if (locale !== 'en') {
        builder.line(`${LOCALE_NAMES[locale].english}: ${LOCALE_NAMES[locale].native}`);
      }
      const doc = builder
        .rule()
        .pair('1x Masala chai', '40.00')
        .pair('TOTAL', '40.00')
        .rule()
        .align('center')
        .line('0123456789 ABCDEFGHIJKLM')
        .newline()
        .newline()
        .cut()
        .build();
      return transport.write(printer.target, await encode(printer, doc));
    },

    async testDrawer(printer) {
      const started = Date.now();
      await pulse(printer);
      return { bytes: drawerKick().length, ms: Date.now() - started };
    },
  };
}
