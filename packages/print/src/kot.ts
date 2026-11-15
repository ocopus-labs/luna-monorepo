import {
  DocumentBuilder,
  columnsFor,
  encodeEscPos,
  type PrintDocument,
  type PrintProfile,
} from './escpos';
import { kotTitle } from './kot-title';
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
   * CQ-2: the order's KOT round. Round 2 and later print "KOT - Round 2" so
   * the kitchen knows the ticket adds to an order it already has.
   */
  round?: number;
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
    /** In the ticket's language when the menu has it (PR 4), else the stored name. */
    name: string;
    /**
     * CQ-20: the dish's FSSAI mark as sold (`true` veg, `false` non-veg),
     * printed as a short tag after the name; absent = not marked.
     */
    veg?: boolean;
    /** Options and "No …" removals, already in the ticket's language. */
    details?: readonly string[];
    note?: string | null;
  }>;
  notes?: string | null;
}

/**
 * The ticket's fixed words, in the printing station's language (i18n-plan
 * §4, PR 3). This package carries no catalogue: client-core builds these
 * from `@ocopus/i18n` for the printer's language. Default: English, exactly
 * what the ticket has always printed.
 */
export interface KotLabels {
  readonly kot: string;
  readonly reprint: string;
  /** CQ-2: a later round's title: `KOT - Round 2`. */
  readonly round: (round: number) => string;
  readonly void: string;
  readonly voidStop: string;
  /** The big call line: `Order 27`. */
  readonly order: (callNumber: string) => string;
  /** `Dine in - Table T4`. */
  readonly orderTable: (orderType: string, table: string) => string;
  readonly tablePin: (pin: string) => string;
  /** The order's note: `Note: …`. */
  readonly note: (note: string) => string;
  /** CQ-20: the tag after a marked dish: `(VEG)`, `(NON-VEG)`. Absent = the English tags. */
  readonly food?: (veg: boolean) => string;
}

export const KOT_LABELS_EN: KotLabels = {
  kot: 'KOT',
  reprint: 'KOT - REPRINT',
  round: (n) => `KOT - Round ${n}`,
  void: '*** VOID ***',
  voidStop: 'Stop: do not make',
  order: (n) => `Order ${n}`,
  orderTable: (type, table) => `${type} - Table ${table}`,
  tablePin: (pin) => `Table PIN: ${pin}`,
  note: (note) => `Note: ${note}`,
  food: (veg) => (veg ? '(VEG)' : '(NON-VEG)'),
};

export interface KotLayoutOptions extends LayoutOptions {
  /** Default `KOT_LABELS_EN`. Order and table numbers stay as given (Western digits). */
  labels?: KotLabels;
}

export function kotDocument(data: KotData, options: KotLayoutOptions = {}): PrintDocument {
  const t = options.labels ?? KOT_LABELS_EN;
  const cols = columnsFor(options.paperWidth);
  const fmt = options.formatTimestamp ?? defaultTimestamp;
  const at = data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp);
  const doc = new DocumentBuilder(cols);

  doc.align('center');
  if (data.businessName) doc.line(data.businessName);
  if (data.header) doc.bold(true).rule('=').line(data.header).rule('=').bold(false);
  if (data.kind === 'void') {
    // OFF-04 (offline-write-brief §4.5): lines voided after the kitchen got them.
    doc.bold(true).size(2).line(t.void).size(1).line(t.voidStop);
  } else {
    doc.bold(true).line(kotTitle(data, t));
  }
  if (data.stationNames?.length) doc.line(data.stationNames.join(' / ').toUpperCase());
  doc.size(2).line(t.order(data.callNumber)).size(1).bold(false);
  if (data.orderNumber && data.orderNumber !== data.callNumber) doc.line(data.orderNumber);

  doc.align('left').rule();
  doc.line(data.tableName ? t.orderTable(data.orderType, data.tableName) : data.orderType);
  if (data.tableQrPin) doc.line(t.tablePin(data.tableQrPin));
  doc.line(data.staffName ? `${fmt(at)} - ${data.staffName}` : fmt(at)).rule();

  for (const item of data.items) kotItemLines(doc, item, t);
  doc.rule();
  if (data.notes) doc.bold(true).line(t.note(data.notes)).bold(false).rule();

  doc.newline().newline().cut();
  return doc.build();
}

/** One ticket line: `2 x Paneer Tikka (VEG)`, its options, then its note. */
function kotItemLines(doc: DocumentBuilder, item: KotData['items'][number], t: KotLabels): void {
  const tag = item.veg === undefined ? '' : ` ${(t.food ?? KOT_LABELS_EN.food!)(item.veg)}`;
  doc.bold(true).line(`${item.quantity} x ${item.name}${tag}`).bold(false);
  for (const d of item.details ?? []) doc.line(`   - ${d}`);
  if (item.note) doc.bold(true).line(`   >> ${item.note}`).bold(false);
}

/** ESC/POS bytes for a kitchen ticket. */
export function encodeKot(
  data: KotData,
  options: KotLayoutOptions & PrintProfile = {},
): Uint8Array {
  return encodeEscPos(kotDocument(data, options), options);
}
