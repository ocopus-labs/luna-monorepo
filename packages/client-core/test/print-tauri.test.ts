import { describe, expect, it } from 'vitest';
import {
  PrinterError,
  createPrinterBridge,
  createTillPrinter,
  describeTarget,
  parseTarget,
  targetKey,
  tauriPrintTransport,
  type ConfiguredPrinter,
  type TauriInvoke,
} from '../src';

/** A fake `invoke` that records calls and answers per command. */
function fakeInvoke(answers: Record<string, unknown | ((args: unknown) => unknown)>) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = [];
  const invoke: TauriInvoke = async <T>(command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    const a = answers[command];
    if (a instanceof Error || (a && typeof a === 'object' && 'reject' in a)) {
      throw (a as { reject: unknown }).reject ?? a;
    }
    return (typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : a) as T;
  };
  return { invoke, calls };
}

describe('the installed-printer target (TAURI-04)', () => {
  it('parses, keys and describes a printer installed in Windows', () => {
    expect(parseTarget({ transport: 'system', name: 'POS-80C' })).toEqual({
      transport: 'system',
      name: 'POS-80C',
    });
    expect(parseTarget({ transport: 'system', name: '  ' })).toBeNull();
    expect(parseTarget({ transport: 'system', name: 'bad\nname' })).toBeNull();
    expect(parseTarget({ transport: 'system', name: 'x'.repeat(257) })).toBeNull();
    expect(targetKey({ transport: 'system', name: 'POS-80C' })).toBe('system:pos-80c');
    expect(describeTarget({ transport: 'system', name: 'POS-80C' })).toMatch(/POS-80C/);
  });
});

describe('tauriPrintTransport (Rust commands)', () => {
  it('sends base64 bytes and the target to print_escpos', async () => {
    const { invoke, calls } = fakeInvoke({ print_escpos: { bytes: 3, ms: 4 } });
    const t = tauriPrintTransport(invoke);
    expect(t.kind).toBe('tauri');
    const r = await t.write(
      { transport: 'lan', host: '127.0.0.1', port: 9100 },
      new Uint8Array([0x1b, 0x40, 0x41]),
    );
    expect(r).toEqual({ bytes: 3, ms: 4 });
    expect(calls[0]).toEqual({
      command: 'print_escpos',
      args: { target: { transport: 'lan', host: '127.0.0.1', port: 9100 }, data: 'G0BB' },
    });
  });

  it('keeps only valid discovered printers', async () => {
    const { invoke } = fakeInvoke({
      print_discover: [
        { target: { transport: 'system', name: 'POS-80C' }, name: 'POS-80C', detail: 'USB001' },
        { target: { transport: 'mystery' }, name: 'nope' },
      ],
    });
    const found = await tauriPrintTransport(invoke).discover('system');
    expect(found).toEqual([
      {
        target: { transport: 'system', name: 'POS-80C' },
        name: 'POS-80C',
        detail: 'USB001',
        needsPermission: false,
      },
    ]);
  });

  it('turns a rejected command into a PrinterError with its code', async () => {
    const { invoke } = fakeInvoke({
      print_status: { reject: { code: 'PRINTER_ADDRESS', message: 'Only LAN printers.' } },
    });
    const error = await tauriPrintTransport(invoke)
      .status({ transport: 'lan', host: '8.8.8.8', port: 9100 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PrinterError);
    expect((error as PrinterError).code).toBe('PRINTER_ADDRESS');
  });

  it('kicks the drawer with its own command, through the bridge and the till', async () => {
    const { invoke, calls } = fakeInvoke({ print_open_drawer: undefined });
    const transport = tauriPrintTransport(invoke);
    const p: ConfiguredPrinter = {
      id: 'r',
      name: 'Counter',
      target: { transport: 'system', name: 'POS-80C' },
      paperWidth: 80,
      mode: 'text',
    };
    await createPrinterBridge(transport, () => [p]).openDrawer('r');
    const till = createTillPrinter({
      transport,
      config: () => ({
        printers: [p],
        receiptPrinterId: 'r',
        kotPrinterId: null,
        stationPrinters: {},
        cashDrawer: true,
        billLocalLine: true,
        labelPrinterId: null,
      }),
      formatTimestamp: () => 'now',
    });
    expect(await till.kickDrawer()).toBe(true);
    expect(calls.map((c) => c.command)).toEqual(['print_open_drawer', 'print_open_drawer']);
    expect(calls[0]!.args).toEqual({ target: { transport: 'system', name: 'POS-80C' } });
  });
});
