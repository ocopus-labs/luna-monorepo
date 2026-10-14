import { PrinterError, type NativePrintTransport } from './bridge';

/**
 * The Tauri desktop shell's transport: a stub until TAURI-04 adds the Rust
 * side (tauri-offline-brief §3.10). The commands it will call, so the Rust
 * plugin and this file agree on names:
 *
 * - `print_availability() -> TransportAvailability`
 * - `print_discover(transport) -> DiscoveredPrinter[]` (Windows spooler
 *   printers via RAW, USB via `nusb`, serial COM ports)
 * - `print_request_access(target) -> bool`
 * - `print_escpos(target, bytes: number[]) -> PrintResult`
 * - `print_status(target) -> PrinterStatus`
 *
 * Until then every call reports `PRINTER_UNAVAILABLE`, so the desktop app
 * prints through `window.print()` like the web build.
 */
export function tauriPrintTransport(): NativePrintTransport {
  const unavailable = () =>
    Promise.reject(
      new PrinterError(
        'PRINTER_UNAVAILABLE',
        'Printing from the desktop app arrives with TAURI-04.',
      ),
    );
  return {
    kind: 'tauri',
    availability: async () => ({
      lan: false,
      bluetooth: false,
      bluetoothPermission: false,
      usb: false,
      sunmi: false,
      imin: false,
    }),
    discover: unavailable,
    requestAccess: unavailable,
    write: unavailable,
    status: unavailable,
  };
}
