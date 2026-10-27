/**
 * Alteration tickets (RX-49, retail-erp-plan §6 M2, lane T).
 *
 * A clothing store takes a garment in for tailoring (hem, taper, sleeves…):
 * a **ticket** on the sale's line for that garment, with the work, the
 * measurements, a tailor (a team member or an outside tailor's name) and a
 * due date. The board moves it `received → in_progress → ready → collected`;
 * when it turns ready the customer is told (SMS / WhatsApp / email, in the
 * language chosen at the counter, only if they agreed to it); collecting it
 * hands the garment back.
 *
 * **The charge** is optional and is never an amount typed on the ticket: it
 * is a line of a catalog **service item** (a tailoring service with its own
 * SAC and GST rate), priced and taxed by the server from the catalog like
 * any other line, so pricing, the offline reducer and the hub are untouched.
 * Two ways:
 *   - `line`: the service item was rung up on the same bill as the garment
 *     (paid with it); the ticket points at that line.
 *   - `separate`: the ticket is added after the sale; the server opens a new
 *     unpaid bill for the service item, paid now or when the garment is
 *     collected (the normal payment flow; collection refuses while it is
 *     unpaid).
 *
 * GST: tailoring is a supply of service separate from the garment, Heading
 * 9988 "Tailoring services", 5 % (2.5 % CGST + 2.5 % SGST, or 5 % IGST):
 * Notification 11/2017-Central Tax (Rate) Sl. No. 26 as amended by
 * Notification 20/2019-CT(R) (entry (iii), from 1 Oct 2019) and, from
 * 22 Sep 2025, Notification 15/2025-CT(R) (entry (vi)). The SAC the
 * suggested item uses is 998822 (wearing apparel manufacturing services, the
 * tailoring sub-code); the business can change both on the catalog item (a
 * CA may prefer another code). See {@link ALTERATION_SERVICE_TAX}.
 *
 * Online only: tickets are never captured offline (`alteration.create` is an
 * offline-refused command kind) and the till hides "Add alteration" while
 * offline. A service line rung up offline is an ordinary line.
 *
 * PII: a ticket references the per-business `Customer` by id only (staff see
 * the name and the phone's last four); measurements and notes are sealed at
 * rest (they describe a person's body and may hold contact details).
 */

/** The statuses, in board order. `cancelled` is off the board. */
export const ALTERATION_STATUSES = ['received', 'in_progress', 'ready', 'collected', 'cancelled'] as const;
export type AlterationStatus = (typeof ALTERATION_STATUSES)[number];

/** The board's columns (every status but `cancelled`). */
export const ALTERATION_BOARD_COLUMNS = ['received', 'in_progress', 'ready', 'collected'] as const;
export type AlterationBoardColumn = (typeof ALTERATION_BOARD_COLUMNS)[number];

/** Statuses a ticket is still being worked on or waiting in (not finished). */
export const ALTERATION_OPEN_STATUSES = ['received', 'in_progress', 'ready'] as const;

/**
 * Where a ticket may move with `move` (collection and cancelling have their
 * own calls). Back one step is allowed (a garment sent back to the tailor);
 * `collected` and `cancelled` are final.
 */
const MOVES: Readonly<Record<AlterationStatus, readonly AlterationStatus[]>> = {
  received: ['in_progress', 'ready'],
  in_progress: ['received', 'ready'],
  ready: ['in_progress'],
  collected: [],
  cancelled: [],
};

/** True when `from → to` is a board move (`move`), not collection or cancel. */
export function canMoveAlteration(from: string, to: string): boolean {
  return (MOVES[from as AlterationStatus] ?? []).includes(to as AlterationStatus);
}

/** True while a ticket may still be collected or cancelled. */
export function isOpenAlteration(status: string): boolean {
  return (ALTERATION_OPEN_STATUSES as readonly string[]).includes(status);
}

/** The work a ticket names (several may be picked; `other` needs a description). */
export const ALTERATION_WORK_KINDS = [
  'hem',
  'taper',
  'sleeves',
  'waist',
  'length',
  'fitting',
  'buttons',
  'zip',
  'other',
] as const;
export type AlterationWorkKind = (typeof ALTERATION_WORK_KINDS)[number];

/** How the charge is billed (see the file comment). */
export const ALTERATION_CHARGE_MODES = ['line', 'separate'] as const;
export type AlterationChargeMode = (typeof ALTERATION_CHARGE_MODES)[number];

export const ALTERATION_LIMITS = {
  /** Work kinds on one ticket. */
  maxWork: ALTERATION_WORK_KINDS.length,
  /** Measurements on one ticket (label + value pairs). */
  maxMeasurements: 20,
  measurementLabelMax: 40,
  measurementValueMax: 40,
  descriptionMax: 200,
  notesMax: 1000,
  tailorNameMax: 80,
  /** How far ahead a due date may be set. */
  maxDueDays: 180,
  /** Board page size. */
  pageMax: 200,
} as const;

/** One measurement as typed ("Inseam" / "31 in"). */
export interface AlterationMeasurement {
  label: string;
  value: string;
}

/** `ALT-0042`: the ticket number as printed and called out. */
export function formatAlterationNumber(n: number): string {
  return `ALT-${String(n).padStart(4, '0')}`;
}

/**
 * The suggested catalog service item for alteration charges (GST, see the
 * file comment). `taxInclusive: false`: the charge is quoted before GST even
 * in a shop whose tag prices include it.
 */
export const ALTERATION_SERVICE_TAX = {
  sac: '998822',
  rate: 5,
  taxInclusive: false,
} as const;

/**
 * True for a catalog item's tax code that is a tailoring / repair service
 * the alteration dialog offers as a charge: SAC heading 9988 (manufacturing
 * services on inputs owned by others, where "tailoring services" sits) or
 * 9987 (maintenance and repair). Goods HSN codes never match.
 */
export function isAlterationServiceCode(code: string | null | undefined): boolean {
  const c = (code ?? '').replace(/\s/g, '');
  return /^998[78]\d{0,4}$/.test(c);
}

/** Due-date bucket of an open ticket on the business's date (YYYY-MM-DD). */
export type AlterationDueBucket = 'overdue' | 'today' | 'later';

export function alterationDueBucket(dueDate: string, businessToday: string): AlterationDueBucket {
  if (dueDate < businessToday) return 'overdue';
  if (dueDate === businessToday) return 'today';
  return 'later';
}

/** Board filters (`due`). */
export const ALTERATION_DUE_FILTERS = ['today', 'overdue'] as const;
export type AlterationDueFilter = (typeof ALTERATION_DUE_FILTERS)[number];

/** The channels a ready notice may go by (each needs its own switch on the server). */
export const ALTERATION_NOTIFY_CHANNELS = ['sms', 'whatsapp', 'email'] as const;
export type AlterationNotifyChannel = (typeof ALTERATION_NOTIFY_CHANNELS)[number];
