import { OcopusPrint, type PrintTargetJson } from '@ocopus/capacitor-print';
import {
  PrinterError,
  bytesToBase64,
  parseTarget,
  type DiscoveredPrinter,
  type NativePrintTransport,
  type PrinterTarget,
} from '@ocopus/client-core';

/**
 * The Android app's printing (NAT-05): client-core's `NativePrintTransport`
 * over `@ocopus/capacitor-print`. Loaded with a dynamic `import()` only when
 * `detectRuntime()` says Capacitor, so neither the plugin nor this file is in
 * the web build's entry chunks.
 */

function json(target: PrinterTarget): PrintTargetJson {
  return { ...target } as PrintTargetJson;
}

/** Capacitor rejects with `{ code, message }`; keep the code for the screen. */
function wrap(error: unknown): PrinterError {
  if (error instanceof PrinterError) return error;
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' && e.code ? e.code : 'PRINTER_FAILED';
  const message = typeof e?.message === 'string' && e.message ? e.message : 'Printing failed.';
  return new PrinterError(code, message);
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw wrap(error);
  }
}

/**
 * A plain object over the plugin. Never hand the Capacitor plugin proxy
 * itself through a promise (awaiting it calls `.then` on the proxy).
 */
export function capacitorPrintTransport(): NativePrintTransport {
  return {
    kind: 'capacitor',
    availability: () => call(() => OcopusPrint.availability()),
    discover: (transport) =>
      call(async () => {
        // Installed (OS spooler) printers are a desktop transport only.
        if (transport === 'system') return [];
        const { printers } = await OcopusPrint.discover({ transport });
        return printers.flatMap((p): DiscoveredPrinter[] => {
          const target = parseTarget(p.target);
          return target
            ? [
                {
                  target,
                  name: p.name,
                  detail: p.detail ?? null,
                  needsPermission: p.needsPermission === true,
                },
              ]
            : [];
        });
      }),
    requestAccess: (target) =>
      call(async () => (await OcopusPrint.requestAccess({ target: json(target) })).granted),
    write: (target, bytes) =>
      call(() => OcopusPrint.write({ target: json(target), data: bytesToBase64(bytes) })),
    status: (target) => call(() => OcopusPrint.status({ target: json(target) })),
  };
}
