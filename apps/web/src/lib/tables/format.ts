import {
  formatDayKey,
  reservationStartMs,
  formatTime,
  layoutTableFrom,
  minutesSince,
  nextBooking,
  seatedMinutes,
  type FloorAreaView,
  type TableView,
} from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { isTableOut, lateMinutes } from '@ocopus/domain/browser';
import type { CanvasArea, CanvasTable, CanvasTone } from '@ocopus/ui';
import { tableStatusLabel } from '$lib/i18n/labels';
import { money } from '$lib/pos/money';

/** "₹540" for tiles (no paise), "—" when the server couldn't resolve it (never ₹0). */
export function tileMoney(minor: bigint | null, currency: string): string {
  if (minor === null) return '—';
  const full = money(minor, currency);
  return full.replace(/\.00$/, '');
}

/** `HH:mm` now, in the business timezone. */
export const nowTime = (timeZone: string, now = Date.now()) =>
  formatTime(now, { timeZone }).slice(0, 5);

export const dayLabel = (key: string) => formatDayKey(key);

export const tableTone = (t: TableView): CanvasTone =>
  t.status === 'occupied'
    ? 'seated'
    : t.status === 'reserved'
      ? 'booked'
      : isTableOut(t.status)
        ? 'out'
        : 'free';

export const statusWord = (status: string) => tableStatusLabel(status);

export interface TileFacts {
  readonly minutes: number | null;
  readonly turn: number | null;
  readonly over: boolean;
  readonly next: ReturnType<typeof nextBooking>;
  readonly noOrder: boolean;
}

export function tileFacts(t: TableView, now: number, timeZone: string): TileFacts {
  const minutes = t.status === 'occupied' ? seatedMinutes(t, now) : null;
  const turn = minutes !== null ? minutes / t.turnMin : null;
  return {
    minutes,
    turn,
    over: turn !== null && turn >= 1,
    next: nextBooking(t, nowTime(timeZone, now)),
    noOrder: t.status === 'occupied' && !t.session?.orderId,
  };
}

/** The words on a bill line of a seated tile: no order, paid (CQ-23), or the running bill. */
function seatedBill(t: TableView, f: TileFacts, currency: string): string {
  if (f.noOrder) return m.tables_desc_no_order();
  if (t.session?.paid === true) return m.tables_desc_paid();
  return m.tables_desc_running({ amount: tileMoney(t.session?.totalMinor ?? null, currency) });
}

/** A seated table's tile: time and guests, "Paid · Clear table" (CQ-23), the screen-reader facts. */
function seatedTile(
  t: TableView,
  f: TileFacts,
  currency: string,
): { tone: CanvasTone; lines: string[]; description: string } {
  const guests = t.session?.guests ?? null;
  const time = f.minutes !== null ? compactMinutes(f.minutes) : m.tables_status_occupied();
  const lines = [guests ? `${time} · ${guests}/${t.capacity}` : time];
  // CQ-23 (PD-14): paid, waiting for staff to clear it (never freed by itself).
  if (t.session?.paid === true) lines.push(m.tables_paid_clear());
  // Well past the turn: needs attention (brief §4.2).
  const tone: CanvasTone = f.turn !== null && f.turn >= 1.5 ? 'attention' : 'seated';
  return { tone, lines, description: seatedDescription(t, f, currency) };
}

/** A seated tile's facts for the screen reader, one message per fact. */
function seatedDescription(t: TableView, f: TileFacts, currency: string): string {
  const guests = t.session?.guests ?? null;
  return [
    t.name,
    f.minutes !== null
      ? m.tables_desc_seated_for({ minutes: String(f.minutes) })
      : m.tables_desc_seated(),
    ...(guests
      ? [m.tables_desc_seats_of({ guests: String(guests), capacity: String(t.capacity) })]
      : []),
    seatedBill(t, f, currency),
    ...(f.over ? [m.tables_desc_past_turn()] : []),
  ].join(', ');
}

/** What the plan draws for a table (brief §4.2). */
export function floorTable(
  t: TableView,
  now: number,
  timeZone: string,
  currency: string,
  extra: Partial<CanvasTable> = {},
): CanvasTable {
  const f = tileFacts(t, now, timeZone);
  let tone = tableTone(t);
  let lines: string[];
  let description: string;
  const guests = t.session?.guests ?? null;
  if (tone === 'seated') {
    ({ tone, lines, description } = seatedTile(t, f, currency));
  } else if (tone === 'booked') {
    const late = f.next
      ? lateMinutes(f.next.status, reservationStartMs(f.next, timeZone), now)
      : null;
    if (late !== null) tone = 'attention';
    lines = [
      f.next
        ? late !== null
          ? m.tables_tile_late({ time: f.next.time })
          : f.next.time
        : m.tables_u4_status_reserved(),
    ];
    description = [
      t.name,
      f.next
        ? m.tables_desc_booked_for({ time: f.next.time, party: String(f.next.partySize) })
        : m.tables_desc_booked(),
      ...(late !== null ? [m.tables_desc_late({ minutes: String(late) })] : []),
    ].join(', ');
  } else if (tone === 'out') {
    lines = [m.tables_tile_out()];
    description = `${t.name}, ${statusWord(t.status).toLowerCase()}`;
  } else {
    lines = f.next ? [m.tables_tile_next({ time: f.next.time })] : [];
    description = [
      t.name,
      m.tables_desc_free(),
      m.tables_desc_seats({ capacity: String(t.capacity) }),
      ...(f.next ? [m.tables_desc_booked_at({ time: f.next.time })] : []),
    ].join(', ');
  }
  const geo = layoutTableFrom(t);
  return {
    id: t.id,
    label: t.name.length <= 4 ? t.name : t.number,
    description,
    shape: t.shape,
    capacity: t.capacity,
    x: geo.x,
    y: geo.y,
    width: geo.width,
    height: geo.height,
    rotation: geo.rotation,
    seatLayout: geo.seatLayout,
    tone,
    lines,
    guests,
    turn: f.turn,
    over: f.over,
    ...extra,
  };
}

/** Gap between tables laid out side by side (layout units). */
const SPREAD_GAP = 120;

/**
 * Tables that were never placed all sit on the same spot (a new table starts
 * at 0,0), so the plan drew one tile with every label on top of each other
 * and zoomed onto it (UI-0). For the view only (nothing is saved), each table
 * after the first on an occupied spot goes in a row from that spot, wrapping
 * inside the room's width. Placed tables are left exactly where they are.
 */
export function spreadStacked<T extends { x: number; y: number; width: number; height: number }>(
  tables: readonly T[],
  areaWidth: number,
): T[] {
  const spot = (t: { x: number; y: number }) => `${Math.round(t.x)}:${Math.round(t.y)}`;
  const counts = new Map<string, number>();
  for (const t of tables) counts.set(spot(t), (counts.get(spot(t)) ?? 0) + 1);
  if ([...counts.values()].every((n) => n < 2)) return [...tables];
  const seen = new Map<string, number>();
  return tables.map((t) => {
    const key = spot(t);
    if ((counts.get(key) ?? 0) < 2) return t;
    const i = seen.get(key) ?? 0;
    seen.set(key, i + 1);
    if (i === 0) return t;
    const cellW = t.width + SPREAD_GAP;
    const cellH = t.height + SPREAD_GAP;
    const perRow = Math.max(1, Math.floor((Math.max(areaWidth, cellW) - t.x) / cellW));
    return { ...t, x: t.x + (i % perRow) * cellW, y: t.y + Math.floor(i / perRow) * cellH };
  });
}

/** "42m", "1h 12". */
export const compactMinutes = (min: number): string =>
  min < 60
    ? m.tables_minutes_short({ minutes: String(min) })
    : min < 24 * 60
      ? m.tables_hours_short({
          hours: String(Math.floor(min / 60)),
          minutes: String(min % 60).padStart(2, '0'),
        })
      : // A table left seated for days (a session nobody closed): days, not "332h 13".
        m.tables_u4_days_short({
          days: String(Math.floor(min / 1440)),
          hours: String(Math.floor((min % 1440) / 60)),
        });

/**
 * A floor area as the canvas draws it. The room photo is laid over the
 * canvas at `scale` × the room's size, offset from its top-left; aspect kept.
 */
export function canvasAreaOf(area: FloorAreaView): CanvasArea {
  const bg = area.background;
  return {
    width: area.width,
    height: area.height,
    grid: area.grid,
    background: bg
      ? {
          url: bg.url,
          opacity: bg.opacity,
          x: bg.offsetX,
          y: bg.offsetY,
          width: area.width * bg.scale,
          height: area.height * bg.scale,
        }
      : null,
  };
}

/** "Waiting 22 min", "Notified 3 min ago". */
export function waitedText(joinedAt: string | null, now: number): string {
  const min = minutesSince(joinedAt, now);
  return min === null ? '' : m.tables_minutes({ minutes: String(min) });
}

type Words = () => string;

const SHAPE_WORDS: Readonly<Record<string, Words>> = {
  round: m.tables_shape_round,
  square: m.tables_shape_square,
  rectangle: m.tables_shape_rectangle,
  oval: m.tables_shape_oval,
  booth: m.tables_shape_booth,
  high_top: m.tables_shape_high_top,
};

/** A table shape's name in the UI language (the domain's `TABLE_SHAPE_LABELS` is English). */
export const shapeLabel = (shape: string): string => SHAPE_WORDS[shape]?.() ?? shape;

const FIXTURE_WORDS: Readonly<Record<string, Words>> = {
  wall: m.tables_fixture_wall,
  door: m.tables_fixture_door,
  window: m.tables_fixture_window,
  bar_counter: m.tables_fixture_bar_counter,
  service_counter: m.tables_fixture_service_counter,
  kitchen_pass: m.tables_fixture_kitchen_pass,
  cashier: m.tables_fixture_cashier,
  pillar: m.tables_fixture_pillar,
  plant: m.tables_fixture_plant,
  stairs: m.tables_fixture_stairs,
  restroom: m.tables_fixture_restroom,
  entrance: m.tables_fixture_entrance,
  label: m.tables_fixture_label,
  zone: m.tables_fixture_zone,
};

/** A room fixture's name in the UI language (the domain's `FIXTURE_LABELS` is English). */
export const fixtureLabel = (kind: string): string => FIXTURE_WORDS[kind]?.() ?? kind;

const PRESET_WORDS: Readonly<Record<string, Words>> = {
  '2-top round': m.tables_preset_2_round,
  '4-top round': m.tables_preset_4_round,
  '2-top square': m.tables_preset_2_square,
  '4-top square': m.tables_preset_4_square,
  '6-top rectangle': m.tables_preset_6_rectangle,
  '8-top rectangle': m.tables_preset_8_rectangle,
  '8-top oval': m.tables_preset_8_oval,
  'Booth for 4': m.tables_preset_booth_4,
  'High-top for 2': m.tables_preset_high_top_2,
  'High-top for 4': m.tables_preset_high_top_4,
};

/** The floor editor's table presets are keyed by their English label; this is the shown name. */
export const presetLabel = (label: string): string => PRESET_WORDS[label]?.() ?? label;
