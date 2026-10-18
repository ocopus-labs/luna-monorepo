import type { ServiceCall } from '@ocopus/client-core';
import { SERVICE_REQUEST_LIMITS, type ServiceRequestType } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { IconName } from '@ocopus/ui';
import { serviceCallLabel } from '$lib/i18n/labels';

/** What the caller may do with guest calls, worked out on the server. */
export interface ServiceCallsAccess {
  /** On my way and Done (STAFF+, never ACCOUNTANT). */
  readonly act: boolean;
  /** Mute a table, mark as prank (MANAGER+). */
  readonly manage: boolean;
}

/**
 * App-wide guest calls (restroiq-gaps-brief §2, S1–S3): the floor's live
 * calls, the muted tables and the actions, for the toast, the floor tiles,
 * the table panel and the POS sheet. `ServiceCallAlerts` in the tenant layout
 * owns the query and the socket and fills this in; everything else reads it.
 * `enabled` stays false for anyone who can't see calls, so nothing renders.
 */
class ServiceCallState {
  enabled = $state(false);
  access = $state<ServiceCallsAccess>({ act: false, manage: false });
  userId = $state<string | null>(null);
  calls = $state<ServiceCall[]>([]);
  mutedTables = $state<{ tableId: string; until: string }[]>([]);
  /** Server clock minus device clock (ms), so ages don't drift on a wrong clock. */
  skewMs = $state(0);
  /** The call (or `table:<id>`) an action is running on. */
  busy = $state<string | null>(null);
  /**
   * Where calls are already on screen as a list (the till's calls sheet, a
   * table's panel): the floating cards step aside for them.
   */
  listOpen = $state(false);
  /** The till is on screen with its own calls bell: no floating cards there. */
  inlineSurface = $state(false);
  focusTableId = $state<string | null>(null);

  acknowledge: (ids: string[]) => Promise<void> = async () => {};
  resolve: (ids: string[]) => Promise<void> = async () => {};
  spam: (id: string) => Promise<void> = async () => {};
  mute: (tableId: string) => Promise<void> = async () => {};
  unmute: (tableId: string) => Promise<void> = async () => {};

  forTable(tableId: string): ServiceCall[] {
    return this.calls.filter((c) => c.tableId === tableId);
  }

  mutedUntil(tableId: string): string | null {
    return this.mutedTables.find((t) => t.tableId === tableId)?.until ?? null;
  }

  /** Calls nobody has taken yet: the badge count. */
  get openCount(): number {
    return this.calls.filter((c) => c.status === 'open').length;
  }
}

export const serviceCalls = new ServiceCallState();

export const CALL_ICONS: Readonly<Record<ServiceRequestType, IconName>> = {
  waiter: 'call-waiter',
  bill: 'call-bill',
  water: 'call-water',
};

/** The staff line for a call type, in the UI language. */
export const callLabel = (type: ServiceRequestType) => serviceCallLabel(type);

/** Seconds since the call was made, on the server's clock. */
export function callAgeSeconds(call: Pick<ServiceCall, 'createdAt'>, now: number, skewMs = 0): number {
  return Math.max(0, Math.floor((now + skewMs - Date.parse(call.createdAt)) / 1000));
}

/** "0:42", "3:05", "1 h 12" — the live timer on the toast, tile and rows. */
export function formatCallAge(seconds: number): string {
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600);
    return m.calls_age_hours({
      hours: h,
      minutes: String(Math.floor((seconds % 3600) / 60)).padStart(2, '0'),
    });
  }
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Spoken age for screen readers ("2 minutes", "40 seconds"). */
export function spokenCallAge(seconds: number): string {
  if (seconds < 60) return m.calls_seconds({ count: seconds });
  return m.calls_minutes({ count: Math.floor(seconds / 60) });
}

/** Waiting long enough that the badge turns to the warning tone (D-WC-7). */
export function callIsLate(call: ServiceCall, now: number, skewMs = 0): boolean {
  return (
    call.status === 'open' &&
    callAgeSeconds(call, now, skewMs) * 1000 >= SERVICE_REQUEST_LIMITS.warnAfterMs
  );
}

/** One table's calls as a short summary: "Bring the bill, Water". */
export function callSummary(calls: readonly ServiceCall[]): string {
  return calls.map((c) => callLabel(c.type)).join(', ');
}

/** The badge a table with calls wears on the floor (tile and plan), or null. */
export interface TableCallBadge {
  readonly icon: IconName;
  readonly text: string;
  readonly tone: 'open' | 'late' | 'taken';
  /** Read with the table's name: "Bring the bill, waiting 2 minutes". */
  readonly label: string;
}

export function tableCallBadge(
  calls: readonly ServiceCall[],
  now: number,
  skewMs = 0,
): TableCallBadge | null {
  if (calls.length === 0) return null;
  const open = calls.filter((c) => c.status === 'open');
  if (open.length > 0) {
    const first = open[0]!;
    const age = callAgeSeconds(first, now, skewMs);
    return {
      icon: open.length > 1 ? 'call-staff' : CALL_ICONS[first.type],
      text: formatCallAge(age),
      tone: callIsLate(first, now, skewMs) ? 'late' : 'open',
      label: m.calls_badge_waiting({ calls: callSummary(open), age: spokenCallAge(age) }),
    };
  }
  const who = calls[0]!.ackByName ?? m.calls_someone();
  return {
    icon: 'on-my-way',
    text: who.split(' ')[0] ?? who,
    tone: 'taken',
    label: m.calls_badge_on_way({ calls: callSummary(calls), who }),
  };
}
