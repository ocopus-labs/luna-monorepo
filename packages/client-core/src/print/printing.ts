import {
  DocumentBuilder,
  columnsFor,
  drawerKick,
  encodeEscPos,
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
import { routeKot, type KotLine } from './routing';

/**
 * The till's printing, over a native transport and this device's config:
 * KOTs split per station, the receipt, the drawer. Framework-free; the web
 * app wires it to the shell it runs in.
 */
export interface TillPrinterOptions {
  readonly transport: NativePrintTransport;
  readonly config: () => DevicePrinterConfig;
  /** Business-timezone date/time for tickets. */
  readonly formatTimestamp: (at: Date) => string;
  /** The business time zone (invoice and supply dates on a receipt, OFF-05a). */
  readonly timeZone?: string;
  /** Needed for raster printers (a browser canvas). */
  readonly createCanvas?: CreateCanvas;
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

  const encode = (printer: ConfiguredPrinter, doc: PrintDocument): Uint8Array => {
    if (printer.mode === 'raster') {
      if (!options.createCanvas) {
        throw new PrinterError(
          'PRINTER_RASTER_UNAVAILABLE',
          'This device can’t draw bitmap tickets.',
        );
      }
      return encodeRaster(doc, options.createCanvas, { paperWidth: printer.paperWidth });
    }
    return encodeEscPos(doc, {
      paperWidth: printer.paperWidth,
      ...(printer.codepageMapping && { codepageMapping: printer.codepageMapping }),
    });
  };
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
            const data = kotDataFromPosKot(kot, {
              orderTypeLabel: context.orderTypeLabel,
              businessName: context.businessName ?? null,
              items: t.items,
              stationNames: t.stationNames,
            });
            const doc = kotDocument(data, {
              paperWidth: printer.paperWidth,
              formatTimestamp: options.formatTimestamp,
            });
            await transport.write(printer.target, encode(printer, doc));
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
      const doc = receiptDocument(receiptDataFromPosReceipt(receipt, options.timeZone), {
        paperWidth: printer.paperWidth,
        formatTimestamp: options.formatTimestamp,
      });
      return transport.write(printer.target, encode(printer, doc));
    },

    async printBill(data) {
      const printer = byId(config().receiptPrinterId);
      if (!printer) return null;
      const doc = receiptDocument(data, {
        paperWidth: printer.paperWidth,
        formatTimestamp: options.formatTimestamp,
      });
      return transport.write(printer.target, encode(printer, doc));
    },

    async kickDrawer() {
      const printer = byId(config().receiptPrinterId);
      if (!printer) return false;
      await pulse(printer);
      return true;
    },

    async testPrint(printer, deviceName) {
      const doc = new DocumentBuilder(columnsFor(printer.paperWidth))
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
        .line(`At: ${options.formatTimestamp(new Date())}`)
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
      return transport.write(printer.target, encode(printer, doc));
    },

    async testDrawer(printer) {
      const started = Date.now();
      await pulse(printer);
      return { bytes: drawerKick().length, ms: Date.now() - started };
    },
  };
}
