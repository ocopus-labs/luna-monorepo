import {
  LABEL_PRESETS,
  isLabelPrinter,
  type ConfiguredPrinter,
  type DevicePrinterConfig,
  type PrinterStatus,
  type PrinterTransport,
  type TransportAvailability,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import type { BadgeTone, IconName } from '@ocopus/ui';

/** Words for the printer setup screen (`/device/printers`). */

export const TRANSPORT_LABELS: Readonly<Record<PrinterTransport, string>> = {
  lan: 'Network',
  system: 'Installed',
  bluetooth: 'Bluetooth',
  usb: 'USB',
  sunmi: 'Built-in',
  imin: 'Built-in',
};

export const TRANSPORT_ICONS: Readonly<Record<PrinterTransport, IconName>> = {
  lan: 'printer-network',
  system: 'printer',
  bluetooth: 'bluetooth',
  usb: 'usb',
  sunmi: 'printer',
  imin: 'printer',
};

/** The connections offered when adding a printer, in order, on this device. */
export function offeredTransports(a: TransportAvailability | null): PrinterTransport[] {
  if (!a) return ['lan'];
  const out: PrinterTransport[] = [];
  if (a.sunmi) out.push('sunmi');
  if (a.system) out.push('system');
  if (a.lan) out.push('lan');
  if (a.bluetooth) out.push('bluetooth');
  if (a.usb) out.push('usb');
  return out;
}

export type StatusView = { readonly tone: Exclude<BadgeTone, 'outline'>; readonly label: string };

export function statusView(
  status: PrinterStatus | 'checking' | null | undefined,
): StatusView | null {
  if (!status) return null;
  if (status === 'checking') return { tone: 'neutral', label: 'Checking' };
  if (!status.online) return { tone: 'destructive', label: 'Can’t reach' };
  if (status.paperOut) return { tone: 'warning', label: 'Out of paper' };
  if (status.coverOpen) return { tone: 'warning', label: 'Cover open' };
  return { tone: 'success', label: 'Ready' };
}

/** The roles a printer has, for its row ("Receipts, Grill"). */
export function printerRoles(
  printer: ConfiguredPrinter,
  config: DevicePrinterConfig,
  stationNames: ReadonlyMap<string, string>,
): string[] {
  const roles: string[] = [];
  if (config.receiptPrinterId === printer.id) roles.push('Receipts');
  if (config.kotPrinterId === printer.id) roles.push('Kitchen tickets');
  if (config.labelPrinterId === printer.id) roles.push(m.device_printers_role_tags());
  for (const [station, id] of Object.entries(config.stationPrinters)) {
    const name = stationNames.get(station);
    if (id === printer.id && name) roles.push(name);
  }
  return roles;
}

export function paperLabel(
  printer: Pick<ConfiguredPrinter, 'paperWidth' | 'mode' | 'protocol' | 'label'>,
): string {
  if (isLabelPrinter(printer)) {
    const size = LABEL_PRESETS[printer.label?.preset ?? '50x25'];
    return m.device_printers_label_paper({
      width: String(size.widthMm),
      height: String(size.heightMm),
      language: printer.protocol === 'zpl' ? 'ZPL' : 'TSPL',
    });
  }
  return `${printer.paperWidth} mm${printer.mode === 'raster' ? ', prints as an image' : ''}`;
}

/** Sets one station's printer; `''` = it follows the kitchen tickets printer. */
export function withStationPrinter(
  config: DevicePrinterConfig,
  stationId: string,
  printerId: string,
): DevicePrinterConfig {
  const stationPrinters = { ...config.stationPrinters };
  if (printerId) stationPrinters[stationId] = printerId;
  else delete stationPrinters[stationId];
  return { ...config, stationPrinters };
}
