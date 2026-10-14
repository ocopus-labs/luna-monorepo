import { bytesToBase64 } from '@ocopus/print';
import {
  PrinterError,
  parseTarget,
  type DiscoveredPrinter,
  type NativePrintTransport,
  type PrintResult,
  type PrinterStatus,
  type PrinterTarget,
  type PrinterTransport,
  type TransportAvailability,
} from './bridge';

/**
 * Tauri's `invoke` (`@tauri-apps/api/core`), passed in by the app so
 * client-core never imports a shell.
 */
export type TauriInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * The Tauri desktop shell's transport (TAURI-04, tauri-offline-brief §3.10):
 * the first-party Rust commands in `apps/desktop/src-tauri/src/print`, which
 * only move bytes (the layout stays in `@ocopus/print`):
 *
 * - `print_availability() -> TransportAvailability` (LAN and installed printers)
 * - `print_discover({ transport }) -> DiscoveredPrinter[]` (`system`: the
 *   printers installed in Windows)
 * - `print_request_access({ target }) -> bool` (nothing to ask on Windows)
 * - `print_escpos({ target, data: base64 }) -> PrintResult` (LAN raw TCP,
 *   or a RAW spooler job for an installed printer)
 * - `print_status({ target }) -> PrinterStatus`
 * - `print_open_drawer({ target })` (`ESC p 0 25 250`)
 *
 * The Rust side re-validates every target (LAN addresses only, unprivileged
 * port, an installed printer name) and caps the job size.
 */
export function tauriPrintTransport(invoke: TauriInvoke): NativePrintTransport {
  const call = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
    try {
      return await invoke<T>(command, args);
    } catch (error) {
      const e = error as { code?: unknown; message?: unknown } | string | null;
      if (typeof e === 'object' && e && typeof e.code === 'string') {
        throw new PrinterError(
          e.code,
          typeof e.message === 'string' ? e.message : 'Printing failed.',
        );
      }
      throw new PrinterError('PRINTER_FAILED', typeof e === 'string' ? e : 'Printing failed.');
    }
  };
  const target = (t: PrinterTarget) => ({ ...t });
  return {
    kind: 'tauri',
    availability: () => call<TransportAvailability>('print_availability'),
    discover: async (transport: PrinterTransport) => {
      const found = await call<
        { target: unknown; name: string; detail?: string | null; needsPermission?: boolean }[]
      >('print_discover', { transport });
      return found.flatMap((p): DiscoveredPrinter[] => {
        const parsed = parseTarget(p.target);
        return parsed
          ? [
              {
                target: parsed,
                name: p.name,
                detail: p.detail ?? null,
                needsPermission: p.needsPermission === true,
              },
            ]
          : [];
      });
    },
    requestAccess: (t) => call<boolean>('print_request_access', { target: target(t) }),
    write: (t, bytes) =>
      call<PrintResult>('print_escpos', { target: target(t), data: bytesToBase64(bytes) }),
    status: (t) => call<PrinterStatus>('print_status', { target: target(t) }),
    openDrawer: (t) => call<void>('print_open_drawer', { target: target(t) }),
  };
}
