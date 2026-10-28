import {
  DocumentBuilder,
  barcodeFits,
  columnsFor,
  encodeEscPos,
  type PrintDocument,
  type PrintProfile,
} from './escpos';
import { defaultTimestamp, type LayoutOptions } from './receipt';

/**
 * RX-49: the alteration ticket slip, 58/80 mm. Two copies on one strip:
 *
 * - the **customer copy**: the shop, the ticket number (large, and as a
 *   Code 128 barcode the board can scan), the garment, the work and the due
 *   date. No measurements, no notes, no phone (it leaves the shop).
 * - the **shop copy** (tag for the garment): the same plus the tailor, the
 *   measurements and the notes, and the customer's first name with the
 *   phone's last four digits (how staff see customers elsewhere).
 *
 * The caller passes what the server returned for the ticket (never a cart).
 * Fixed words come in as `labels` (English by default; bills and slips stay
 * English, i18n D1).
 */
export interface AlterationSlipData {
  businessName?: string | null;
  /** `ALT-0042`. */
  ticketNumber: string;
  /** The garment line as sold. */
  itemName: string;
  /** The sale's order (or invoice) number. */
  orderNumber?: string | null;
  /** Work words, already in the slip's language ("Hem", "Taper"). */
  work: readonly string[];
  description?: string | null;
  /** Due date, already formatted ("Fri 31 Oct"). */
  dueDate: string;
  /** Shop copy only. */
  tailorName?: string | null;
  /** Shop copy only. */
  measurements?: ReadonlyArray<{ label: string; value: string }>;
  /** Shop copy only. */
  notes?: string | null;
  /** Shop copy only: first name + last four, e.g. `Asha (xx3210)`. */
  customerLabel?: string | null;
  /** The charge, when there is one, already formatted ("Rs 236.00, paid"). */
  charge?: string | null;
  timestamp: Date | string;
}

export interface AlterationSlipLabels {
  readonly title: string;
  readonly customerCopy: string;
  readonly shopCopy: string;
  readonly item: string;
  readonly bill: string;
  readonly work: string;
  readonly due: string;
  readonly tailor: string;
  readonly customer: string;
  readonly measurements: string;
  readonly notes: string;
  readonly charge: string;
  readonly keep: string;
}

export const ALTERATION_SLIP_LABELS_EN: AlterationSlipLabels = {
  title: 'ALTERATION',
  customerCopy: 'Customer copy',
  shopCopy: 'Shop copy - keep with garment',
  item: 'Item',
  bill: 'Bill',
  work: 'Work',
  due: 'Ready by',
  tailor: 'Tailor',
  customer: 'Customer',
  measurements: 'Measurements',
  notes: 'Notes',
  charge: 'Charge',
  keep: 'Bring this slip to collect.',
};

export interface AlterationSlipOptions extends LayoutOptions {
  labels?: AlterationSlipLabels;
  /** Print the shop copy under the customer copy (default true). */
  shopCopy?: boolean;
}

function header(
  doc: DocumentBuilder,
  data: AlterationSlipData,
  t: AlterationSlipLabels,
  copy: string,
): void {
  doc.align('center');
  if (data.businessName) doc.bold(true).line(data.businessName).bold(false);
  doc.bold(true).line(t.title).size(2).line(data.ticketNumber).size(1).bold(false);
  doc.line(copy);
}

function body(doc: DocumentBuilder, data: AlterationSlipData, t: AlterationSlipLabels): void {
  doc.align('left').rule();
  doc.pair(t.item, data.itemName);
  if (data.orderNumber) doc.pair(t.bill, data.orderNumber);
  doc.pair(t.work, data.work.join(', '));
  if (data.description) doc.line(`  ${data.description}`);
  doc.bold(true).pair(t.due, data.dueDate).bold(false);
  if (data.charge) doc.pair(t.charge, data.charge);
}

/** What both copies share: the builder, the words and the printed time. */
interface SlipContext {
  readonly doc: DocumentBuilder;
  readonly data: AlterationSlipData;
  readonly t: AlterationSlipLabels;
  readonly cols: number;
  readonly printedAt: string;
}

function customerCopy({ doc, data, t, cols, printedAt }: SlipContext): void {
  const code = data.ticketNumber.replace(/[^A-Za-z0-9-]/g, '');
  header(doc, data, t, t.customerCopy);
  body(doc, data, t);
  doc.rule().line(printedAt);
  doc.align('center');
  if (code && barcodeFits(code, cols)) doc.barcode(code);
  doc.line(t.keep).newline().newline().cut();
}

function measurementsBlock(
  doc: DocumentBuilder,
  data: AlterationSlipData,
  t: AlterationSlipLabels,
): void {
  const measurements = data.measurements ?? [];
  if (!measurements.length) return;
  doc.rule().bold(true).line(t.measurements).bold(false);
  for (const m of measurements) doc.pair(`  ${m.label}`, m.value);
}

function shopCopy({ doc, data, t, printedAt }: SlipContext): void {
  header(doc, data, t, t.shopCopy);
  body(doc, data, t);
  if (data.customerLabel) doc.pair(t.customer, data.customerLabel);
  if (data.tailorName) doc.pair(t.tailor, data.tailorName);
  measurementsBlock(doc, data, t);
  if (data.notes) doc.rule().bold(true).line(t.notes).bold(false).line(data.notes);
  doc.rule().line(printedAt).newline().newline().cut();
}

export function alterationSlipDocument(
  data: AlterationSlipData,
  options: AlterationSlipOptions = {},
): PrintDocument {
  const cols = columnsFor(options.paperWidth);
  const fmt = options.formatTimestamp ?? defaultTimestamp;
  const at = data.timestamp instanceof Date ? data.timestamp : new Date(data.timestamp);
  const ctx: SlipContext = {
    doc: new DocumentBuilder(cols),
    data,
    t: options.labels ?? ALTERATION_SLIP_LABELS_EN,
    cols,
    printedAt: fmt(at),
  };
  customerCopy(ctx);
  if (options.shopCopy !== false) shopCopy(ctx);
  return ctx.doc.build();
}

/** ESC/POS bytes for an alteration slip. */
export function encodeAlterationSlip(
  data: AlterationSlipData,
  options: AlterationSlipOptions & PrintProfile = {},
): Uint8Array {
  return encodeEscPos(alterationSlipDocument(data, options), options);
}
