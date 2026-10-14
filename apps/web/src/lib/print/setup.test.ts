import { describe, expect, it } from 'vitest';
import {
  EMPTY_PRINTER_CONFIG,
  type ConfiguredPrinter,
  type DevicePrinterConfig,
} from '@ocopus/client-core';
import { offeredTransports, printerRoles, statusView, withStationPrinter } from './setup';

const lan: ConfiguredPrinter = {
  id: 'p1',
  name: 'Kitchen',
  target: { transport: 'lan', host: '192.168.1.50', port: 9100 },
  paperWidth: 80,
  mode: 'text',
};

describe('printer setup', () => {
  it('offers the built-in printer first, then what the device has', () => {
    expect(offeredTransports(null)).toEqual(['lan']);
    expect(
      offeredTransports({
        lan: true,
        bluetooth: true,
        bluetoothPermission: false,
        usb: false,
        sunmi: true,
        imin: false,
      }),
    ).toEqual(['sunmi', 'lan', 'bluetooth']);
  });

  it('offers printers installed in Windows first in the desktop app', () => {
    expect(
      offeredTransports({
        lan: true,
        bluetooth: false,
        bluetoothPermission: false,
        usb: false,
        sunmi: false,
        imin: false,
        system: true,
      }),
    ).toEqual(['system', 'lan']);
  });

  it('words a status, never by colour alone', () => {
    expect(statusView(null)).toBeNull();
    expect(statusView('checking')?.label).toBe('Checking');
    expect(statusView({ online: false, paperOut: null, coverOpen: null, message: 'x' })).toEqual({
      tone: 'destructive',
      label: 'Can’t reach',
    });
    expect(
      statusView({ online: true, paperOut: true, coverOpen: false, message: null })?.label,
    ).toBe('Out of paper');
    expect(statusView({ online: true, paperOut: null, coverOpen: null, message: null })).toEqual({
      tone: 'success',
      label: 'Ready',
    });
  });

  it('lists a printer’s roles and maps stations', () => {
    let cfg: DevicePrinterConfig = {
      ...EMPTY_PRINTER_CONFIG,
      printers: [lan],
      receiptPrinterId: 'p1',
      kotPrinterId: 'p1',
    };
    cfg = withStationPrinter(cfg, 's-grill', 'p1');
    expect(printerRoles(lan, cfg, new Map([['s-grill', 'Grill']]))).toEqual([
      'Receipts',
      'Kitchen tickets',
      'Grill',
    ]);
    expect(withStationPrinter(cfg, 's-grill', '').stationPrinters).toEqual({});
  });
});
