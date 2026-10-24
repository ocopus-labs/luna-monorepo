import { m } from '@ocopus/i18n/messages';
import { EINVOICE_OFFLINE_POLICY, einvoiceOfflineAgeDays } from '@ocopus/domain/browser';
import { uiDateLocale } from '../format/date';
import type { OfflineWriteGate } from '../offline/gate';
import type { OutboxStatusSnapshot } from './replayer';

/**
 * What the connection indicator says (OFF-04, offline-write-brief §12.2),
 * from the network state, the outbox status and the offline write gate.
 * Pure, so the POS, the KDS and the shell say the same thing.
 */
export type SyncIndicatorState =
  | 'live'
  | 'sending'
  | 'offline'
  | 'offline-read-only'
  | 'offline-expiring'
  | 'offline-stopped'
  /** LAN-02: offline, the outlet hub is authority and this device reaches it. */
  | 'offline-hub'
  /** LAN-02: offline, a hub is designated but this device can't reach it. */
  | 'offline-hub-lost'
  | 'paused'
  | 'stopped';

export interface SyncIndicator {
  readonly state: SyncIndicatorState;
  readonly tone: 'success' | 'info' | 'warning' | 'destructive';
  /** The pill text: "Offline · 4 to send · until Thu 14:00". */
  readonly label: string;
  /** A longer line for the sheet or a banner. */
  readonly detail: string | null;
  /** Commands that need someone (rejected, failed, stuck): the badge. */
  readonly attention: number;
  /** Waiting to send. */
  readonly pending: number;
}

export interface SyncIndicatorInput {
  /** The server answers (navigator online and the last request reached it). */
  readonly online: boolean;
  /** Null when this device has no outbox (a browser, a personal phone). */
  readonly status: OutboxStatusSnapshot | null;
  readonly gate: OfflineWriteGate | null;
  /** The grant's (business) time zone for "until Thu 14:00". */
  readonly timeZone?: string;
  /**
   * LAN-02 (§10.5, §12.2): `authority` when the outlet hub is authority and
   * this device is connected to it; `lost` when a hub is designated but this
   * device can't reach it (running on its own); null without a hub.
   */
  readonly hub?: 'authority' | 'lost' | null;
  /** Device time for the TAX-3 B2B age (tests); default now. */
  readonly now?: number;
}

function at(ms: number | null, tz: string | undefined, withDay: boolean): string | null {
  if (!ms) return null;
  try {
    const parts = new Intl.DateTimeFormat(uiDateLocale(), {
      ...(withDay ? { weekday: 'short' as const } : {}),
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: tz,
    }).formatToParts(ms);
    const part = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    const time = `${part('hour')}:${part('minute')}`;
    return withDay ? `${part('weekday')} ${time}` : time;
  } catch {
    return null;
  }
}

export function syncIndicator(input: SyncIndicatorInput): SyncIndicator {
  return withEinvoice(baseIndicator(input), input);
}

/**
 * TAX-3: offline, a B2B sale unsynced for 3+ days adds a calm line to the
 * sheet/banner (20+ days: B2B sales are paused). Online it sends anyway.
 */
function withEinvoice(ind: SyncIndicator, input: SyncIndicatorInput): SyncIndicator {
  const s = input.status;
  if (input.online || !s?.einvoice || s.einvoice === 'ok') return ind;
  const days = einvoiceOfflineAgeDays(s.oldestB2bPendingAt ?? null, input.now ?? Date.now());
  const line =
    s.einvoice === 'block'
      ? m.offline_einvoice_blocked({ days: EINVOICE_OFFLINE_POLICY.blockAfterDays })
      : m.offline_einvoice_warn({ days });
  return {
    ...ind,
    tone: ind.tone === 'destructive' ? 'destructive' : 'warning',
    detail: [ind.detail, line].filter(Boolean).join(' '),
  };
}

function baseIndicator(input: SyncIndicatorInput): SyncIndicator {
  const s = input.status;
  const pending = s?.pending ?? 0;
  const attention = (s?.needsReview ?? 0) + (s?.failed ?? 0) + (s?.stuck ?? 0);
  const base = { attention, pending };
  // Pill segments joined with " · " (a list, not a sentence).
  const toSend = pending > 0 ? ` · ${m.offline_sync_to_send({ count: pending })}` : '';
  const untilPart = (until: string | null) =>
    until ? ` · ${m.offline_sync_until({ time: until })}` : '';

  if (s?.state.kind === 'stopped') {
    return {
      ...base,
      state: 'stopped',
      tone: 'destructive',
      label:
        s.state.reason === 'device_revoked'
          ? m.offline_sync_device_removed()
          : m.offline_sync_stopped(),
      detail:
        s.state.reason === 'device_revoked'
          ? m.offline_sync_device_removed_detail()
          : m.offline_sync_stopped_detail(),
    };
  }
  if (s?.state.kind === 'paused' && input.online) {
    return {
      ...base,
      state: 'paused',
      tone: 'warning',
      label: `${m.offline_sync_sign_in_to_send()}${toSend}`,
      detail:
        s.state.reason === 'client_too_old'
          ? m.offline_sync_update_app()
          : m.offline_sync_signed_out(),
    };
  }
  if (input.online) {
    if (pending > 0 || s?.state.kind === 'sending') {
      return {
        ...base,
        state: 'sending',
        tone: 'info',
        label: m.offline_sync_sending({
          count: Math.max(pending, s?.state.kind === 'sending' ? s.state.count : 0),
        }),
        detail: null,
      };
    }
    return {
      ...base,
      state: 'live',
      tone: 'success',
      label: m.offline_sync_online(),
      detail: null,
    };
  }

  const gate = input.gate;
  if (!gate || !gate.ok) {
    if (gate && !gate.ok && gate.reason === 'grant-expired') {
      return {
        ...base,
        state: 'offline-stopped',
        tone: 'destructive',
        label: `${m.offline_sync_billing_stopped()}${toSend}`,
        detail: m.offline_sync_billing_stopped_detail(),
      };
    }
    if (gate && !gate.ok && gate.reason === 'clock-back') {
      return {
        ...base,
        state: 'offline-stopped',
        tone: 'destructive',
        label: `${m.offline_sync_clock_changed()}${toSend}`,
        detail: m.offline_sync_clock_changed_detail(),
      };
    }
    if (input.hub === 'authority') {
      // A kitchen screen without a grant still bumps through the hub.
      return {
        ...base,
        state: 'offline-hub',
        tone: 'info',
        label: m.offline_sync_kitchen_connected(),
        detail: pending > 0 ? m.offline_sync_waiting({ count: pending }) : null,
      };
    }
    return {
      ...base,
      state: 'offline-read-only',
      tone: 'warning',
      label: `${m.offline_sync_read_only()}${toSend}`,
      detail: null,
    };
  }
  const until = at(gate.expiresAt, input.timeZone ?? gate.claims.tz, true);
  const connectBefore = gate.expiringSoon
    ? at(gate.expiresAt, input.timeZone ?? gate.claims.tz, false)
    : null;
  if (input.hub === 'authority') {
    // §12.2: the kitchen keeps getting every order through the hub.
    const waiting = pending > 0 ? m.offline_sync_waiting({ count: pending }) : null;
    const expiring = gate.expiringSoon
      ? connectBefore
        ? m.offline_sync_connect_before({ time: connectBefore })
        : m.offline_sync_connect_soon()
      : null;
    return {
      ...base,
      state: 'offline-hub',
      tone: gate.expiringSoon ? 'warning' : 'info',
      label: m.offline_sync_kitchen_connected(),
      detail: [waiting, expiring].filter(Boolean).join(' ') || null,
    };
  }
  if (input.hub === 'lost') {
    return {
      ...base,
      state: 'offline-hub-lost',
      tone: 'warning',
      label: `${m.offline_sync_hub_lost()}${toSend}`,
      detail: m.offline_sync_hub_lost_detail(),
    };
  }
  if (gate.expiringSoon) {
    const time = at(gate.expiresAt, input.timeZone ?? gate.claims.tz, false);
    return {
      ...base,
      state: 'offline-expiring',
      tone: 'warning',
      label: `${m.offline_sync_offline()}${toSend}${untilPart(until)}`,
      detail: time ? m.offline_sync_connect_before({ time }) : m.offline_sync_connect_soon(),
    };
  }
  return {
    ...base,
    state: 'offline',
    tone: 'warning',
    label: `${m.offline_sync_offline()}${toSend}${untilPart(until)}`,
    detail: null,
  };
}
