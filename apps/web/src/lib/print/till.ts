import {
  PrinterError,
  recordNoSale,
  toPresentedError,
  type DevicePrinterConfig,
  type PolicyClient,
  type PosKot,
  type PosReceipt,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { ORDER_TYPE_LABELS } from '$lib/pos/access';
import { devicePrinting } from './device-printing.svelte';

/**
 * The till's printing decisions (TAURI-05 / NAT-05): native when this device
 * has printers, `window.print()` otherwise, and never a ticket lost between
 * the two. Every document is the server's (`print-kot`, `…/receipt`).
 */

export interface KotPrintResult {
  /** What still has to go through the browser print (null = nothing). */
  readonly fallback: PosKot | null;
  /** Tickets that reached a printer. */
  readonly printed: number;
  /** "Couldn't reach Grill" when a printer failed (its lines are in `fallback`). */
  readonly problem: string | null;
}

/**
 * Sends the server's KOT to this device's kitchen printers, one ticket per
 * printer with only its stations' lines. Lines nothing here prints, and the
 * lines of a printer that failed, come back as `fallback` for the browser
 * print, so the kitchen always gets them.
 */
export async function printKotOnDevice(
  kot: PosKot,
  ctx: { client: PolicyClient; businessId: string; timezone: string },
): Promise<KotPrintResult> {
  const till = await devicePrinting.till(ctx.timezone);
  if (!till) return { fallback: kot, printed: 0, problem: null };
  const stations = await devicePrinting.stations(ctx.client, ctx.businessId);
  const out = await till.printKot(kot, {
    orderTypeLabel:
      ORDER_TYPE_LABELS[kot.orderType as keyof typeof ORDER_TYPE_LABELS] ?? kot.orderType,
    stations,
  });
  const rest = new Set([...out.unrouted, ...out.failures.flatMap((f) => f.items)]);
  // In the order's own order, each line once.
  const items = kot.items.filter((i) => rest.has(i));
  return {
    fallback: items.length ? { ...kot, items } : null,
    printed: out.printed,
    problem: out.failures.length
      ? m.print_till_unreachable({
          printers: out.failures.map((f) => f.printer).join(', '),
          reason: failureMessage(out.failures[0]!.error),
        })
      : null,
  };
}

/** A printer error's own sentence (they're written for the screen), else the generic one. */
export function failureMessage(error: unknown): string {
  return error instanceof PrinterError ? error.message : toPresentedError(error).message;
}

/** Prints the receipt on the receipt printer; false = no receipt printer here (use the browser). */
export async function printReceiptOnDevice(
  receipt: PosReceipt,
  timezone: string,
): Promise<boolean> {
  const till = await devicePrinting.till(timezone);
  if (!till) return false;
  return (await till.printReceipt(receipt)) !== null;
}

/** A drawer is wired to this device's receipt printer. */
export function hasCashDrawer(cfg: DevicePrinterConfig = devicePrinting.load()): boolean {
  return cfg.cashDrawer && cfg.printers.some((p) => p.id === cfg.receiptPrinterId);
}

/**
 * The pulse on a cash tender (tauri-offline-brief §3.10, G3). Best effort:
 * the payment is already recorded, so a drawer that doesn't open is a toast,
 * never a failed sale.
 */
export async function kickDrawerOnCash(timezone: string): Promise<string | null> {
  if (!hasCashDrawer()) return null;
  try {
    const till = await devicePrinting.till(timezone);
    await till?.kickDrawer();
    return null;
  } catch (e) {
    return failureMessage(e);
  }
}

/**
 * A manager's "Open drawer" with no sale: audited on the server first
 * (`POST …/cash-drawer/no-sale`), then the pulse. An open that couldn't be
 * recorded doesn't happen.
 */
export async function openDrawerAudited(
  client: PolicyClient,
  businessId: string,
  timezone: string,
): Promise<void> {
  const cfg = devicePrinting.load();
  const printer = cfg.printers.find((p) => p.id === cfg.receiptPrinterId);
  await recordNoSale(client, businessId, { printerName: printer?.name });
  const till = await devicePrinting.till(timezone);
  if (!till || !(await till.kickDrawer())) throw new Error('No receipt printer on this device.');
}
