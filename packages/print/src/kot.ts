import {
  DocumentBuilder,
  columnsFor,
  encodeEscPos,
  type PrintDocument,
  type PrintProfile,
} from './escpos';
import { defaultTimestamp, type LayoutOptions } from './receipt';

/**
 * The kitchen order ticket. The caller passes what the server returned from
 * `POST …/orders/:id/print-kot` (POS-FR-52: never the client cart), already
 * cut down to one station's lines when the till routes per station.
 */
export interface KotData {
  /** Printed small at the top; optional (a kitchen knows where it is). */
  businessName?: string | null;
  /** The stations this ticket is for ("Grill", "Bar"); empty = the whole order. */
  stationNames?: readonly string[];
  /** AG-03: "SWIGGY #4521", so the bag matches the rider's phone. */
  header?: string | null;
  isReprint?: boolean;
  /**
   * `void`: a VOID slip for lines cancelled after the kitchen had them
   * (OFF-04, offline-write-brief §4.5). Default: a kitchen order ticket.
   */
  kind?: 'kot' | 'void';
  /** The number the kitchen calls (daily number, or the order number). Printed large. */
  callNumber: string;
  /** The full order number, under the call number. */
  orderNumber?: string | null;
  /** "Dine in", "Takeaway". */
  orderType: string;
  tableName?: string | null;
  /** BE-OO-26: the table's QR PIN for the diners. */
  tableQrPin?: string | null;
  staffName?: string | null;
  timestamp: Date | string;
  items: ReadonlyArray<{
    quantity: number;
    name: string;
    /** Options and "No …" removals. */
    details?: readonly string[];
    note?: string | null;
  }>;
  notes?: string | null;
}

export function kotDocument(data: KotData, options: LayoutOptions = {}): PrintDocument {
  const cols = columnsFor(options.paperWidth);
  const fmt = options.formatTimestamp ?? defaultTimestamp;
  const at = data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp);
  const doc = new DocumentBuilder(cols);

  doc.align('center');
  if (data.businessName) doc.line(data.businessName);
  if (data.header) doc.bold(true).rule('=').line(data.header).rule('=').bold(false);
  if (data.kind === 'void') {
    // OFF-04 (offline-write-brief §4.5): lines voided after the kitchen got them.
    doc.bold(true).size(2).line('*** VOID ***').size(1).line('Stop: do not make');
  } else {
    doc.bold(true).line(data.isReprint ? 'KOT - REPRINT' : 'KOT');
  }
  if (data.stationNames?.length) doc.line(data.stationNames.join(' / ').toUpperCase());
  doc.size(2).line(`Order ${data.callNumber}`).size(1).bold(false);
  if (data.orderNumber && data.orderNumber !== data.callNumber) doc.line(data.orderNumber);

  doc.align('left').rule();
  doc.line(data.tableName ? `${data.orderType} - Table ${data.tableName}` : data.orderType);
  if (data.tableQrPin) doc.line(`Table PIN: ${data.tableQrPin}`);
  doc.line(data.staffName ? `${fmt(at)} - ${data.staffName}` : fmt(at)).rule();

  for (const item of data.items) {
    doc.bold(true).line(`${item.quantity} x ${item.name}`).bold(false);
    for (const d of item.details ?? []) doc.line(`   - ${d}`);
    if (item.note) doc.bold(true).line(`   >> ${item.note}`).bold(false);
  }
  doc.rule();
  if (data.notes) doc.bold(true).line(`Note: ${data.notes}`).bold(false).rule();

  doc.newline().newline().cut();
  return doc.build();
}

/** ESC/POS bytes for a kitchen ticket. */
export function encodeKot(data: KotData, options: LayoutOptions & PrintProfile = {}): Uint8Array {
  return encodeEscPos(kotDocument(data, options), options);
}
