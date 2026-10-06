/**
 * Slot generation. Pure: no Prisma, no Nest, no clock of its own.
 *
 * The caller loads the rows and this decides what is bookable. That split is
 * deliberate -- the arithmetic here is where timezone and DST bugs live, and
 * the mandatory DST tests are only cheap to write if the maths can be called
 * with plain data.
 *
 * Everything happens in **wall-clock minutes from the target day's midnight**,
 * and converts to instants exactly once at the end. A booking grid is a
 * local-time artefact: the salon means 10:00, 10:15, 10:30 as they experience
 * them, so the grid is defined in their clock and the single conversion is
 * where a DST transition gets accounted for. Stepping in milliseconds instead
 * would silently slide every slot after a transition by an hour.
 *
 * Imports the date utilities directly rather than through the `src/lib/common`
 * barrel: that barrel re-exports the ESM-only Better Auth decorators, which
 * ts-jest cannot load.
 */

import {
  businessHoursMinuteWindowsFor,
  hasBusinessHours,
  type BusinessHours,
  type MinuteWindow,
} from 'src/lib/common/utils/business-hours.util';
import {
  wallClockMinutesOf,
  wallClockMinutesToUtc,
} from 'src/lib/common/utils/date.util';

/** Grid steps a caller may ask for. Salons differ; 15 is the common default. */
export const SLOT_GRANULARITY_MINUTES = [5, 10, 15, 20, 30, 60] as const;
export const DEFAULT_SLOT_GRANULARITY_MINUTES = 15;

/** Matches the catalog DTO bounds Phase 1 shipped. */
export const MAX_SERVICE_DURATION_MINUTES = 1440;
export const MAX_BUFFER_MINUTES = 480;

const MINUTES_PER_DAY = 1440;

export interface StaffAvailability {
  staffId: string;
  /**
   * Working windows for the target day, in wall-clock minutes from its
   * midnight. Built from `Shift.date` + `startTime`/`endTime`, with approved
   * leave already subtracted by the caller.
   */
  shifts: MinuteWindow[];
}

/** An interval a staff member is already committed to. Half-open. */
export interface BusyBlock {
  staffId: string;
  start: Date;
  end: Date;
}

/**
 * A chair, room or machine the service may occupy.
 *
 * No shifts: a room does not clock on. Its only constraint is what is already
 * booked into it, which is why this carries busy blocks and nothing else.
 */
export interface ResourceAvailability {
  resourceId: string;
}

/** An interval a resource is already committed to. Half-open. */
export interface ResourceBusyBlock {
  resourceId: string;
  start: Date;
  end: Date;
}

export interface SlotQuery {
  /** Target calendar date: `YYYY-MM-DD`, or a `@db.Date` value. */
  day: Date | string;
  /** The outlet's IANA zone. Every wall clock here is read in it. */
  timeZone: string;
  businessHours: BusinessHours | null | undefined;
  /**
   * Length of the service itself. Required and must be positive -- the catalog
   * makes `durationMinutes` optional, and a service without one cannot be
   * scheduled, so the caller must reject that with a clear message rather than
   * letting a zero produce an unbounded grid of empty slots.
   */
  durationMinutes: number;
  /** Setup before, changeover after. Occupied, but not part of the service. */
  bufferBeforeMinutes?: number;
  bufferAfterMinutes?: number;
  /**
   * Candidates. The caller has already filtered these by the service's
   * `eligibleStaffIds` -- that is a catalog concern, not a scheduling one.
   */
  staff: StaffAvailability[];
  /** Existing commitments to route around. */
  busy?: BusyBlock[];
  /**
   * Resources this service may use, already filtered by the caller to the
   * catalog's `eligibleResourceIds` and to active rows.
   *
   * **Absent or empty means the service needs no resource**, and slots come
   * back with `resourceId: null` — which is every service in every business
   * that has not configured any rooms. It deliberately does *not* mean "any
   * resource": `eligibleStaffIds` uses that convention, but adopting it here
   * would mean the day a salon adds one treatment room, every consultation and
   * every fringe trim silently starts consuming it.
   *
   * When the service does require one and none is free, no slot is offered —
   * the staff member being available is not enough.
   */
  resources?: ResourceAvailability[];
  resourceBusy?: ResourceBusyBlock[];
  granularityMinutes?: number;
  /** When supplied, slots whose occupied block has already begun are dropped. */
  now?: Date;
}

export interface Slot {
  staffId: string;
  /**
   * The resource this slot would occupy, chosen here rather than at booking
   * time. Null when the service needs none.
   *
   * Picked deterministically — the first eligible resource that is free for the
   * whole block, in the order the caller supplied. That gives a stable grid
   * across repeated queries, and it fills the salon's own preferred order
   * (`sortOrder`) rather than scattering bookings across every room.
   */
  resourceId: string | null;
  /** The service window: what the customer is told. */
  startAt: Date;
  endAt: Date;
  /** The occupied window: service plus buffers. What the chair loses. */
  blockStartAt: Date;
  blockEndAt: Date;
}

export class InvalidSlotQueryError extends Error {}

function assertQuery(query: SlotQuery): {
  duration: number;
  before: number;
  after: number;
  granularity: number;
} {
  const duration = query.durationMinutes;
  if (!Number.isInteger(duration) || duration <= 0) {
    throw new InvalidSlotQueryError(
      `A service needs a positive duration to be scheduled; received ${String(duration)}.`,
    );
  }
  if (duration > MAX_SERVICE_DURATION_MINUTES) {
    throw new InvalidSlotQueryError(
      `Duration ${duration} exceeds the ${MAX_SERVICE_DURATION_MINUTES}-minute maximum.`,
    );
  }

  const before = query.bufferBeforeMinutes ?? 0;
  const after = query.bufferAfterMinutes ?? 0;
  for (const [label, value] of [
    ['bufferBeforeMinutes', before],
    ['bufferAfterMinutes', after],
  ] as const) {
    if (!Number.isInteger(value) || value < 0 || value > MAX_BUFFER_MINUTES) {
      throw new InvalidSlotQueryError(
        `${label} must be between 0 and ${MAX_BUFFER_MINUTES}; received ${String(value)}.`,
      );
    }
  }

  const granularity =
    query.granularityMinutes ?? DEFAULT_SLOT_GRANULARITY_MINUTES;
  if (!(SLOT_GRANULARITY_MINUTES as readonly number[]).includes(granularity)) {
    throw new InvalidSlotQueryError(
      `Granularity must be one of ${SLOT_GRANULARITY_MINUTES.join(', ')}; received ${String(granularity)}.`,
    );
  }

  return { duration, before, after, granularity };
}

/**
 * Whether a wall-clock minute offset is a time that actually occurs.
 *
 * On a spring-forward day an hour is missing, and composing a time inside it
 * yields the instant an hour later instead. Left unchecked the grid emits that
 * hour anyway: `02:00` and `03:00` both resolve to the same instant, so the
 * day gets a duplicate slot, and `02:00`-`03:00` becomes a booking whose start
 * and end are equal -- which the `appointments_service_window_check` constraint
 * rejects, turning a DST day into a 500 at the moment a customer books.
 */
function wallClockOccurs(
  day: Date | string,
  minutes: number,
  timeZone: string,
  instant: Date,
): boolean {
  const within =
    minutes - Math.floor(minutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
  return wallClockMinutesOf(instant, timeZone) === within;
}

/** Overlapping parts of two window lists. Both are half-open. */
function intersect(a: MinuteWindow[], b: MinuteWindow[]): MinuteWindow[] {
  const out: MinuteWindow[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (end > start) out.push({ start, end });
    }
  }
  return out.sort((p, q) => p.start - q.start);
}

/**
 * Bookable slots for one service on one day.
 *
 * A slot is offered only when the whole **occupied block** -- buffers included
 * -- fits inside a window where the business is open *and* the staff member is
 * working. Requiring the block rather than just the service is the
 * conservative reading: setup and changeover are work, and scheduling them
 * outside a shift means asking someone to arrive early or leave late without
 * saying so.
 *
 * Blocks are confined to the target day. A booking that would run past the
 * outlet's own midnight is not offered, which is a deliberate limit of this
 * phase: everything downstream -- the calendar, the day view, the shift
 * intersection -- assumes one day, and a service may be up to 24 hours long
 * with another 16 in buffers. The visible consequence is that a business open
 * until 02:00 can be booked only up to midnight.
 */
export function generateSlots(query: SlotQuery): Slot[] {
  const { duration, before, after, granularity } = assertQuery(query);
  const { day, timeZone } = query;

  // An outlet that has never configured opening hours has not said it is shut;
  // it has said nothing. Intersecting shifts with silence returned no slots on
  // every date forever -- and `businessHours` is optional on the settings blob,
  // so that is the state every business is in the day it signs up. Where there
  // is no configuration, the roster is the only constraint. Where there *is*
  // one and this day is closed, zero slots remains exactly right.
  const open = hasBusinessHours(query.businessHours)
    ? businessHoursMinuteWindowsFor(query.businessHours, day)
    : [{ start: 0, end: MINUTES_PER_DAY }];
  if (open.length === 0) return [];

  // No booking may cross the outlet's own midnight, so nothing outside the day
  // is a candidate in the first place.
  const withinDay = intersect(open, [{ start: 0, end: MINUTES_PER_DAY }]);
  if (withinDay.length === 0) return [];

  const blockLength = before + duration + after;
  const nowMs = query.now?.getTime();
  const busyByStaff = new Map<string, BusyBlock[]>();
  for (const block of query.busy ?? []) {
    const list = busyByStaff.get(block.staffId);
    if (list) list.push(block);
    else busyByStaff.set(block.staffId, [block]);
  }

  const candidateResources = query.resources ?? [];
  const busyByResource = new Map<string, ResourceBusyBlock[]>();
  for (const block of query.resourceBusy ?? []) {
    const list = busyByResource.get(block.resourceId);
    if (list) list.push(block);
    else busyByResource.set(block.resourceId, [block]);
  }

  /**
   * The first eligible resource free for this whole block, or `undefined` when
   * the service needs one and none is.
   *
   * Returns `null` — a real answer, not a failure — when the service needs no
   * resource at all, so the caller can tell "not required" from "none free".
   */
  const resourceFor = (
    blockStartMs: number,
    blockEndMs: number,
  ): string | null | undefined => {
    if (candidateResources.length === 0) return null;
    const free = candidateResources.find((resource) =>
      (busyByResource.get(resource.resourceId) ?? []).every(
        (b) =>
          b.end.getTime() <= blockStartMs || blockEndMs <= b.start.getTime(),
      ),
    );
    return free?.resourceId;
  };

  const slots: Slot[] = [];

  for (const staff of query.staff) {
    const working = intersect(withinDay, staff.shifts);
    const busy = busyByStaff.get(staff.staffId) ?? [];

    for (const window of working) {
      if (window.end - window.start < blockLength) continue;

      // The grid is anchored to midnight, not to the window, so slots land on
      // recognisable times (10:00, 10:15) regardless of when a shift starts.
      const earliestBlockStart = window.start;
      const firstService =
        Math.ceil((earliestBlockStart + before) / granularity) * granularity;
      const lastService = window.end - after - duration;

      for (
        let serviceStart = firstService;
        serviceStart <= lastService;
        serviceStart += granularity
      ) {
        const blockStart = serviceStart - before;
        const blockEnd = serviceStart + duration + after;
        if (blockStart < window.start || blockEnd > window.end) continue;

        const blockStartAt = wallClockMinutesToUtc(day, blockStart, timeZone);
        const blockEndAt = wallClockMinutesToUtc(day, blockEnd, timeZone);
        const startAt = wallClockMinutesToUtc(day, serviceStart, timeZone);
        const endAt = wallClockMinutesToUtc(
          day,
          serviceStart + duration,
          timeZone,
        );

        // A start inside a DST gap is a time nobody can arrive at, and it
        // collides with the hour after it. Ends are left alone deliberately: a
        // booking running 01:00-02:00 on a spring-forward day is a real hour of
        // work that simply finishes at what the clock now calls 03:00.
        if (
          !wallClockOccurs(day, serviceStart, timeZone, startAt) ||
          !wallClockOccurs(day, blockStart, timeZone, blockStartAt)
        ) {
          continue;
        }

        // Belt and braces: the database enforces both of these, and a slot that
        // violates one would surface as a 500 at the moment someone books.
        if (
          endAt.getTime() <= startAt.getTime() ||
          blockEndAt.getTime() < endAt.getTime() ||
          blockStartAt.getTime() > startAt.getTime()
        ) {
          continue;
        }

        if (nowMs !== undefined && blockStartAt.getTime() < nowMs) continue;

        const overlapsBusy = busy.some(
          (b) =>
            b.start.getTime() < blockEndAt.getTime() &&
            blockStartAt.getTime() < b.end.getTime(),
        );
        if (overlapsBusy) continue;

        // A free stylist is not enough when the service needs a room. `undefined`
        // means every eligible one is taken for this block, so there is no slot
        // here even though the person is idle.
        const resourceId = resourceFor(
          blockStartAt.getTime(),
          blockEndAt.getTime(),
        );
        if (resourceId === undefined) continue;

        slots.push({
          staffId: staff.staffId,
          resourceId,
          startAt,
          endAt,
          blockStartAt,
          blockEndAt,
        });
      }
    }
  }

  return slots.sort(
    (a, b) =>
      a.startAt.getTime() - b.startAt.getTime() ||
      a.staffId.localeCompare(b.staffId),
  );
}
