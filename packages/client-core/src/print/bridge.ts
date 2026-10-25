import type { LunaLocale } from '@ocopus/i18n';
import {
  drawerKick,
  type CodepageMapping,
  type LabelDpi,
  type LabelLanguage,
  type LabelPresetId,
  type PaperWidth,
} from '@ocopus/print';

/**
 * Printing in the native shells (TAURI-05 / NAT-05; tauri-offline-brief
 * §3.10, native-apps-brief §4.5). The layout is `@ocopus/print`; a shell only
 * moves bytes. Two layers:
 *
 * - `NativePrintTransport`: what a shell implements (the Capacitor plugin
 *   `@ocopus/capacitor-print`, the Tauri Rust commands from TAURI-04). Stateless: every
 *   call carries the printer's address (`PrinterTarget`).
 * - `PrinterBridge`: the brief's `list/print/openDrawer/status` by printer
 *   id, over this device's printer config.
 *
 * The web build has no transport: it keeps `window.print()` (B8).
 */

export const PRINTER_TRANSPORTS = ['lan', 'system', 'bluetooth', 'usb', 'sunmi', 'imin'] as const;
export type PrinterTransport = (typeof PRINTER_TRANSPORTS)[number];

export type PrinterTarget =
  /** Raw TCP, usually port 9100. */
  | { readonly transport: 'lan'; readonly host: string; readonly port: number }
  /**
   * A printer installed in the operating system (the desktop app: a USB
   * receipt printer with its Windows driver), by the name the OS lists. The
   * job goes through the spooler as RAW bytes.
   */
  | { readonly transport: 'system'; readonly name: string }
  /** Bluetooth Classic SPP, by MAC address (paired in system settings). */
  | { readonly transport: 'bluetooth'; readonly address: string }
  /** USB OTG printer class / bulk OUT endpoint. */
  | { readonly transport: 'usb'; readonly vendorId: number; readonly productId: number }
  /** The printer built into a Sunmi terminal (its print service, `sendRAWData`). */
  | { readonly transport: 'sunmi' }
  /** The printer built into an iMin terminal. */
  | { readonly transport: 'imin' };

export interface DiscoveredPrinter {
  readonly target: PrinterTarget;
  /** What the device calls it ("BlueTooth Printer", "USB Receipt Printer"). */
  readonly name: string;
  /** MAC address, vendor/product, "Built in". */
  readonly detail: string | null;
  /** USB: the app may not open it yet (the system asks on first use). */
  readonly needsPermission: boolean;
}

export interface PrinterStatus {
  /** The transport reached the printer. */
  readonly online: boolean;
  /** `null` = the transport can't tell. */
  readonly paperOut: boolean | null;
  readonly coverOpen: boolean | null;
  /** A short sentence for the screen when something's wrong. */
  readonly message: string | null;
}

export interface PrintResult {
  readonly bytes: number;
  readonly ms: number;
}

/** What the transports on this device can do right now. */
export interface TransportAvailability {
  readonly lan: boolean;
  /** The device has Bluetooth (it may still need the permission). */
  readonly bluetooth: boolean;
  /** Android 12+: Nearby devices permission granted (always true below 12). */
  readonly bluetoothPermission: boolean;
  readonly usb: boolean;
  /** A Sunmi print service answered. */
  readonly sunmi: boolean;
  /** An iMin terminal was detected (its SDK isn't wired yet; see the plugin). */
  readonly imin: boolean;
  /** Printers installed in the OS can be listed and printed to (the desktop app). */
  readonly system?: boolean;
}

/** Implemented by each native shell. Errors reject with a `code` (`PRINTER_*`). */
export interface NativePrintTransport {
  readonly kind: 'capacitor' | 'tauri';
  availability(): Promise<TransportAvailability>;
  /** Paired Bluetooth devices, attached USB printers, the built-in printer. LAN can't be discovered. */
  discover(transport: PrinterTransport): Promise<DiscoveredPrinter[]>;
  /** Ask for what a transport needs: the Bluetooth runtime permission, USB device access. */
  requestAccess(target: PrinterTarget): Promise<boolean>;
  write(target: PrinterTarget, bytes: Uint8Array): Promise<PrintResult>;
  status(target: PrinterTarget): Promise<PrinterStatus>;
  /**
   * The drawer pulse, when the shell has a command for it (Tauri's
   * `print_open_drawer`); otherwise the bridge writes `drawerKick()`.
   */
  openDrawer?(target: PrinterTarget): Promise<void>;
}

/** Text (ESC/POS code pages) or a bitmap of the same layout (Indic scripts, mangled code pages). */
export type PrintMode = 'text' | 'raster';

/**
 * RX-14: the printer's command language. Receipt printers speak ESC/POS;
 * label printers TSPL (TSC and most Indian desktop label printers) or ZPL
 * (Zebra). The transports move any of them unchanged.
 */
export type PrinterProtocol = 'escpos' | LabelLanguage;

/** RX-14: a label printer's roll and resolution. */
export interface LabelPrinterSetup {
  readonly preset: LabelPresetId;
  readonly dpi: LabelDpi;
}

export interface ConfiguredPrinter {
  readonly id: string;
  readonly name: string;
  readonly target: PrinterTarget;
  readonly paperWidth: PaperWidth;
  readonly mode: PrintMode;
  /** The printer family's code page table; default `epson`. */
  readonly codepageMapping?: CodepageMapping;
  /**
   * i18n PR 3: the language its kitchen tickets print in (and, on the receipt
   * printer, the bill's local line). Absent = this device's language.
   */
  readonly language?: LunaLocale;
  /** RX-14: absent = `escpos` (a receipt/kitchen printer). */
  readonly protocol?: PrinterProtocol;
  /** RX-14: the roll and dpi, for a `tspl`/`zpl` printer only. */
  readonly label?: LabelPrinterSetup;
}

/** RX-14: prints labels (TSPL or ZPL), not receipts or kitchen tickets. */
export function isLabelPrinter(p: Pick<ConfiguredPrinter, 'protocol'>): boolean {
  return p.protocol === 'tspl' || p.protocol === 'zpl';
}

/** The brief's interface (native-apps-brief §4.5), by configured printer id. */
export interface PrinterBridge {
  list(): Promise<ConfiguredPrinter[]>;
  print(printerId: string, bytes: Uint8Array): Promise<PrintResult>;
  /** `ESC p 0 25 250` through the printer's drawer port. */
  openDrawer(printerId: string): Promise<void>;
  status(printerId: string): Promise<PrinterStatus>;
}

export class PrinterError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PrinterError';
    this.code = code;
  }
}

export function createPrinterBridge(
  transport: NativePrintTransport,
  printers: () => readonly ConfiguredPrinter[],
): PrinterBridge {
  const find = (id: string): ConfiguredPrinter => {
    const p = printers().find((x) => x.id === id);
    if (!p)
      throw new PrinterError(
        'PRINTER_NOT_CONFIGURED',
        'That printer is no longer set up on this device.',
      );
    return p;
  };
  return {
    list: async () => [...printers()],
    print: async (id, bytes) => transport.write(find(id).target, bytes),
    openDrawer: async (id) => {
      const target = find(id).target;
      if (transport.openDrawer) await transport.openDrawer(target);
      else await transport.write(target, drawerKick());
    },
    status: async (id) => transport.status(find(id).target),
  };
}

/** "192.168.1.50:9100", "Bluetooth 66:22:…", for a row's second line. */
export function describeTarget(target: PrinterTarget): string {
  switch (target.transport) {
    case 'lan':
      return `Network ${target.host}:${target.port}`;
    case 'system':
      return `Installed printer “${target.name}”`;
    case 'bluetooth':
      return `Bluetooth ${target.address}`;
    case 'usb':
      return `USB ${hex4(target.vendorId)}:${hex4(target.productId)}`;
    case 'sunmi':
      return 'Built-in printer (Sunmi)';
    case 'imin':
      return 'Built-in printer (iMin)';
  }
}

const hex4 = (n: number) => n.toString(16).padStart(4, '0');

/** One key per physical printer, to spot a duplicate when adding. */
export function targetKey(target: PrinterTarget): string {
  switch (target.transport) {
    case 'lan':
      return `lan:${target.host.toLowerCase()}:${target.port}`;
    case 'system':
      return `system:${target.name.toLowerCase()}`;
    case 'bluetooth':
      return `bt:${target.address.toUpperCase()}`;
    case 'usb':
      return `usb:${target.vendorId}:${target.productId}`;
    default:
      return target.transport;
  }
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](-?[a-z0-9])*)(\.[a-z0-9](-?[a-z0-9])*)*$/i;

/** A LAN printer address as typed: an IPv4 address or a hostname, and a port (default 9100). */
export function parseLanAddress(host: string, port: string | number = 9100): PrinterTarget | null {
  const h = host.trim();
  const p = typeof port === 'number' ? port : Number(port.trim() || 9100);
  if (!h || !(IPV4.test(h) || (HOSTNAME.test(h) && !/^\d+(\.\d+)*$/.test(h)))) return null;
  if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
  return { transport: 'lan', host: h, port: p };
}

const MAC = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/i;

/** Validates a target read back from storage or a plugin. */
export function parseTarget(raw: unknown): PrinterTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  switch (r.transport) {
    case 'lan':
      return typeof r.host === 'string' ? parseLanAddress(r.host, Number(r.port)) : null;
    case 'system':
      return typeof r.name === 'string' &&
        r.name.trim() !== '' &&
        r.name.length <= 256 &&
        ![...r.name].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
        ? { transport: 'system', name: r.name }
        : null;
    case 'bluetooth':
      return typeof r.address === 'string' && MAC.test(r.address)
        ? { transport: 'bluetooth', address: r.address.toUpperCase() }
        : null;
    case 'usb': {
      const v = Number(r.vendorId);
      const p = Number(r.productId);
      return Number.isInteger(v) &&
        Number.isInteger(p) &&
        v > 0 &&
        p > 0 &&
        v <= 0xffff &&
        p <= 0xffff
        ? { transport: 'usb', vendorId: v, productId: p }
        : null;
    }
    case 'sunmi':
      return { transport: 'sunmi' };
    case 'imin':
      return { transport: 'imin' };
    default:
      return null;
  }
}
