import type { KitchenStation } from '../orders/model';
import type { PosKot } from '../pos/documents';
import type { DevicePrinterConfig } from './config';

export type KotLine = PosKot['items'][number];

/** One ticket for one printer. */
export interface KotTicketRoute {
  readonly printerId: string;
  /** The stations on this ticket's header; empty when it carries lines no station took. */
  readonly stationNames: readonly string[];
  readonly items: readonly KotLine[];
}

export interface KotRouting {
  readonly tickets: readonly KotTicketRoute[];
  /** Lines with nowhere to print natively (no station printer and no KOT printer). */
  readonly unrouted: readonly KotLine[];
}

/**
 * Splits a server KOT across this device's kitchen printers
 * (tauri-offline-brief §3.10): "the KOT for station X prints only that
 * station's lines".
 *
 * - A line goes to every active station whose `categoryIds` hold its
 *   category and that has a printer here (the KDS shows a line on each such
 *   station too). Two stations on the same printer share one ticket, and a
 *   line on both prints once.
 * - A line no mapped station takes goes to the KOT printer; that ticket's
 *   header names no station (it isn't one station's ticket any more).
 * - With no KOT printer either, it's `unrouted`: the caller prints those
 *   with the browser fallback, so nothing silently skips the kitchen.
 *
 * Tickets come in station order, then the KOT printer's; lines keep the
 * order's order.
 */
export function routeKot(
  items: readonly KotLine[],
  stations: readonly KitchenStation[],
  config: Pick<DevicePrinterConfig, 'printers' | 'stationPrinters' | 'kotPrinterId'>,
): KotRouting {
  const printerIds = new Set(config.printers.map((p) => p.id));
  const mapped = stations.filter(
    (s) => s.isActive && printerIds.has(config.stationPrinters[s.id] ?? ''),
  );
  const fallback =
    config.kotPrinterId && printerIds.has(config.kotPrinterId) ? config.kotPrinterId : null;

  interface Draft {
    printerId: string;
    names: string[];
    lines: Set<number>;
    mixed: boolean;
  }
  const drafts = new Map<string, Draft>();
  const draft = (printerId: string): Draft => {
    let d = drafts.get(printerId);
    if (!d) {
      d = { printerId, names: [], lines: new Set(), mixed: false };
      drafts.set(printerId, d);
    }
    return d;
  };
  // Station order first, so tickets come out in the order stations are listed.
  for (const s of mapped) draft(config.stationPrinters[s.id]!);

  const unrouted: KotLine[] = [];
  items.forEach((item, index) => {
    const category = item.categoryId;
    const hits = category ? mapped.filter((s) => s.categoryIds.includes(category)) : [];
    if (hits.length === 0) {
      if (!fallback) unrouted.push(item);
      else {
        const d = draft(fallback);
        d.lines.add(index);
        d.mixed = true;
      }
      return;
    }
    for (const s of hits) {
      const d = draft(config.stationPrinters[s.id]!);
      d.lines.add(index);
      if (!d.names.includes(s.name)) d.names.push(s.name);
    }
  });

  const tickets: KotTicketRoute[] = [];
  for (const d of drafts.values()) {
    if (d.lines.size === 0) continue;
    tickets.push({
      printerId: d.printerId,
      stationNames: d.mixed ? [] : d.names,
      items: [...d.lines].sort((a, b) => a - b).map((i) => items[i]!),
    });
  }
  return { tickets, unrouted };
}
