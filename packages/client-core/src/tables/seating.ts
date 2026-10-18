import { m } from '@ocopus/i18n/messages';
import { isTableOut } from '@ocopus/domain/browser';
import type { TableView } from './model';

/**
 * Which tables fit a party (TBL-FR-26; brief §4.4). A table fits when it has
 * the seats, the party is within its min / max when set, it takes bookings
 * (for a booking), and it isn't out. For seating, only `available` tables
 * (and `reserved` ones for a booking) are offered. Unsuitable tables come
 * back with the reason so "Show all tables" can say why.
 */
export type SeatingPurpose = 'book' | 'seat-booking' | 'seat-waitlist' | 'seat-walk-in';

export type UnsuitableReason =
  'seats' | 'party-min' | 'party-max' | 'not-reservable' | 'out' | 'busy';

export interface TableFit {
  readonly table: TableView;
  readonly fits: boolean;
  readonly reason: UnsuitableReason | null;
}

export function tableFit(table: TableView, partySize: number, purpose: SeatingPurpose): TableFit {
  const no = (reason: UnsuitableReason): TableFit => ({ table, fits: false, reason });
  if (isTableOut(table.status)) return no('out');
  if (purpose !== 'book') {
    const free =
      table.status === 'available' || (purpose === 'seat-booking' && table.status === 'reserved');
    if (!free) return no('busy');
  }
  if (table.capacity < partySize) return no('seats');
  if (table.minParty !== null && partySize < table.minParty) return no('party-min');
  if (table.maxParty !== null && partySize > table.maxParty) return no('party-max');
  if ((purpose === 'book' || purpose === 'seat-booking') && !table.reservable)
    return no('not-reservable');
  return { table, fits: true, reason: null };
}

/** Every table with its fit, fitting ones first, then the smallest table that fits (least waste). */
export function suitableTables(
  tables: readonly TableView[],
  partySize: number,
  purpose: SeatingPurpose,
): TableFit[] {
  return tables
    .map((t) => tableFit(t, partySize, purpose))
    .sort((a, b) => {
      if (a.fits !== b.fits) return a.fits ? -1 : 1;
      if (a.table.capacity !== b.table.capacity) return a.table.capacity - b.table.capacity;
      return a.table.number.localeCompare(b.table.number, undefined, { numeric: true });
    });
}

export function unsuitableText(fit: TableFit, partySize: number): string {
  const t = fit.table;
  switch (fit.reason) {
    case 'seats':
      return m.tables_unsuit_seats({ table: t.name, capacity: t.capacity, party: partySize });
    case 'party-min':
      return m.tables_unsuit_party_min({ table: t.name, min: t.minParty ?? '' });
    case 'party-max':
      return m.tables_unsuit_party_max({ table: t.name, max: t.maxParty ?? '' });
    case 'not-reservable':
      return m.tables_unsuit_not_reservable({ table: t.name });
    case 'out':
      return m.tables_unsuit_out({ table: t.name });
    case 'busy':
      return m.tables_unsuit_busy({ table: t.name });
    default:
      return '';
  }
}
