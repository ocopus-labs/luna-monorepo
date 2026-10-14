/**
 * `@ocopus/capacitor-print` (NAT-05, native-apps-brief §4.5): our own
 * first-party printing plugin for the Android staff app. Bytes in, nothing
 * else: tickets are laid out by `@ocopus/print` in the web app, so the same
 * bytes reach a LAN printer, a Bluetooth printer and a Sunmi terminal.
 *
 * Transports: LAN raw TCP (9100), Bluetooth Classic SPP to paired printers
 * (secure → insecure → RFCOMM channel 1, chunked writes), USB OTG (printer
 * class bulk OUT, per-device permission), the Sunmi built-in printer
 * (`sendRAWData`, detected at runtime). iMin: detected only (TODO, see
 * `BuiltInPrinters.kt`). BLE isn't wired yet.
 *
 * Stateless: every call carries the printer's address. Errors reject with a
 * `code`: `PRINTER_UNREACHABLE`, `PRINTER_WRITE_FAILED`, `PRINTER_PERMISSION`,
 * `PRINTER_NOT_FOUND`, `PRINTER_BLUETOOTH_OFF`, `PRINTER_UNAVAILABLE`,
 * `PRINTER_BAD_TARGET`, `PRINTER_BAD_DATA`, `PRINTER_FAILED`.
 *
 * The shapes match client-core's `NativePrintTransport` (`print/bridge.ts`);
 * `apps/web/src/lib/native/print.ts` adapts one to the other.
 */

export type PrintTargetJson =
  | { transport: 'lan'; host: string; port: number }
  | { transport: 'bluetooth'; address: string }
  | { transport: 'usb'; vendorId: number; productId: number }
  | { transport: 'sunmi' }
  | { transport: 'imin' };

export interface PrintAvailability {
  lan: boolean;
  bluetooth: boolean;
  /** Android 12+: "Nearby devices" granted (always true below 12). */
  bluetoothPermission: boolean;
  usb: boolean;
  sunmi: boolean;
  imin: boolean;
}

export interface DiscoveredPrinterJson {
  target: PrintTargetJson;
  name: string;
  detail: string | null;
  needsPermission: boolean;
}

export interface PrinterStatusJson {
  online: boolean;
  paperOut: boolean | null;
  coverOpen: boolean | null;
  message: string | null;
}

export interface OcopusPrintPlugin {
  availability(): Promise<PrintAvailability>;
  /** Paired Bluetooth printers, attached USB printers, the Sunmi built-in one. */
  discover(options: { transport: PrintTargetJson['transport'] }): Promise<{
    printers: DiscoveredPrinterJson[];
  }>;
  /** Bluetooth: the Nearby devices prompt. USB: Android's per-device access prompt. */
  requestAccess(options: { target: PrintTargetJson }): Promise<{ granted: boolean }>;
  /** `data` is standard base64 of the ESC/POS bytes. */
  write(options: { target: PrintTargetJson; data: string }): Promise<{ bytes: number; ms: number }>;
  status(options: { target: PrintTargetJson }): Promise<PrinterStatusJson>;
}
