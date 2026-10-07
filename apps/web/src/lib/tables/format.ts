import {
  formatDayKey,
  formatSeated,
  formatTime,
  layoutTableFrom,
  minutesSince,
  nextBooking,
  seatedMinutes,
  type FloorAreaView,
  type TableView,
} from '@ocopus/client-core';
import { isTableOut, statusLabel, TABLE_STATUS_META } from '@ocopus/domain';
import type { CanvasArea, CanvasTable, CanvasTone } from '@ocopus/ui';
import { money } from '$lib/pos/money';

/** "₹540" for tiles (no paise), "—" when the server couldn't resolve it (never ₹0). */
export function tileMoney(minor: bigint | null, currency: string): string {
  if (minor === null) return '—';
  const full = money(minor, currency);
  return full.replace(/\.00$/, '');
}

/** `HH:mm` now, in the business timezone. */
export const nowTime = (timeZone: string, now = Date.now()) => formatTime(now, { timeZone }).slice(0, 5);

export const dayLabel = (key: string) => formatDayKey(key);

export const tableTone = (t: TableView): CanvasTone =>
  t.status === 'occupied' ? 'seated' : t.status === 'reserved' ? 'booked' : isTableOut(t.status) ? 'out' : 'free';

export const statusWord = (status: string) => statusLabel(TABLE_STATUS_META, status);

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

/** What the plan draws for a table (brief §4.2). */
export function floorTable(
  t: TableView,
  now: number,
  timeZone: string,
  currency: string,
  extra: Partial<CanvasTable> = {},
): CanvasTable {
  const f = tileFacts(t, now, timeZone);
  const tone = tableTone(t);
  let lines: string[];
  let description: string;
  if (tone === 'seated') {
    const time = f.minutes !== null ? formatSeated(f.minutes) : 'Seated';
    const second = f.noOrder ? 'No order' : tileMoney(t.session?.totalMinor ?? null, currency);
    lines = [time, second];
    description = `${t.name}, seated${f.minutes !== null ? ` ${f.minutes} minutes` : ''}${f.noOrder ? ', no order yet' : `, ${second} running`}${f.over ? ', past its turn time' : ''}`;
  } else if (tone === 'booked') {
    lines = [f.next ? f.next.time : 'Booked', f.next ? `${f.next.name.split(' ')[0]} · ${f.next.partySize}` : ''].filter(Boolean);
    description = `${t.name}, booked${f.next ? ` ${f.next.time} for ${f.next.partySize}` : ''}`;
  } else if (tone === 'out') {
    lines = ['Out'];
    description = `${t.name}, ${statusWord(t.status).toLowerCase()}`;
  } else {
    lines = f.next ? ['Free', `Booked ${f.next.time}`] : ['Free'];
    description = `${t.name}, free, ${t.capacity} seats${f.next ? `, booked ${f.next.time}` : ''}`;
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
    turn: f.turn,
    over: f.over,
    ...extra,
  };
}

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
      ? { url: bg.url, opacity: bg.opacity, x: bg.offsetX, y: bg.offsetY, width: area.width * bg.scale, height: area.height * bg.scale }
      : null,
  };
}

/** "Waiting 22 min", "Notified 3 min ago". */
export function waitedText(joinedAt: string | null, now: number): string {
  const m = minutesSince(joinedAt, now);
  return m === null ? '' : `${m} min`;
}
