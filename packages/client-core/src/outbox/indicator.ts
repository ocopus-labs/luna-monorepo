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
}

function at(ms: number | null, tz: string | undefined, withDay: boolean): string | null {
  if (!ms) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-IN', {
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
  const s = input.status;
  const pending = s?.pending ?? 0;
  const attention = (s?.needsReview ?? 0) + (s?.failed ?? 0) + (s?.stuck ?? 0);
  const base = { attention, pending };
  const toSend = pending > 0 ? ` · ${pending} to send` : '';

  if (s?.state.kind === 'stopped') {
    return {
      ...base,
      state: 'stopped',
      tone: 'destructive',
      label: s.state.reason === 'device_revoked' ? 'Device removed' : 'Sync stopped',
      detail:
        s.state.reason === 'device_revoked'
          ? 'A manager removed this device. Unsent sales stay here; ask a manager.'
          : 'This device can no longer send sales. Ask a manager to pair it again.',
    };
  }
  if (s?.state.kind === 'paused' && input.online) {
    return {
      ...base,
      state: 'paused',
      tone: 'warning',
      label: `Sign in to send${toSend}`,
      detail:
        s.state.reason === 'client_too_old'
          ? 'Update the app; your sales are kept and send after the update.'
          : 'Your sign-in ended. Sign in again; nothing is lost.',
    };
  }
  if (input.online) {
    if (pending > 0 || s?.state.kind === 'sending') {
      return {
        ...base,
        state: 'sending',
        tone: 'info',
        label: `Sending ${Math.max(pending, s?.state.kind === 'sending' ? s.state.count : 0)}…`,
        detail: null,
      };
    }
    return { ...base, state: 'live', tone: 'success', label: 'Online', detail: null };
  }

  const gate = input.gate;
  if (!gate || !gate.ok) {
    if (gate && !gate.ok && gate.reason === 'grant-expired') {
      return {
        ...base,
        state: 'offline-stopped',
        tone: 'destructive',
        label: `Offline billing stopped${toSend}`,
        detail: 'Connect to continue. Reprints, kitchen updates and sending still work.',
      };
    }
    if (gate && !gate.ok && gate.reason === 'clock-back') {
      return {
        ...base,
        state: 'offline-stopped',
        tone: 'destructive',
        label: `Device clock changed${toSend}`,
        detail: 'Offline billing is stopped. Connect to the internet to continue.',
      };
    }
    if (input.hub === 'authority') {
      // A kitchen screen without a grant still bumps through the hub.
      return {
        ...base,
        state: 'offline-hub',
        tone: 'info',
        label: 'Offline — kitchen connected',
        detail: pending > 0 ? `${pending} waiting for the internet.` : null,
      };
    }
    return {
      ...base,
      state: 'offline-read-only',
      tone: 'warning',
      label: `Offline · read only${toSend}`,
      detail: null,
    };
  }
  const until = at(gate.expiresAt, input.timeZone ?? gate.claims.tz, true);
  const connectBefore = gate.expiringSoon
    ? at(gate.expiresAt, input.timeZone ?? gate.claims.tz, false)
    : null;
  if (input.hub === 'authority') {
    // §12.2: the kitchen keeps getting every order through the hub.
    const waiting = pending > 0 ? `${pending} waiting for the internet.` : null;
    const expiring = gate.expiringSoon
      ? connectBefore
        ? `Connect before ${connectBefore} to keep billing.`
        : 'Connect soon to keep billing.'
      : null;
    return {
      ...base,
      state: 'offline-hub',
      tone: gate.expiringSoon ? 'warning' : 'info',
      label: 'Offline — kitchen connected',
      detail: [waiting, expiring].filter(Boolean).join(' ') || null,
    };
  }
  if (input.hub === 'lost') {
    return {
      ...base,
      state: 'offline-hub-lost',
      tone: 'warning',
      label: `Kitchen link lost${toSend}`,
      detail: 'KOTs print at the till. Sales are kept on this device.',
    };
  }
  if (gate.expiringSoon) {
    const time = at(gate.expiresAt, input.timeZone ?? gate.claims.tz, false);
    return {
      ...base,
      state: 'offline-expiring',
      tone: 'warning',
      label: `Offline${toSend}${until ? ` · until ${until}` : ''}`,
      detail: time ? `Connect before ${time} to keep billing.` : 'Connect soon to keep billing.',
    };
  }
  return {
    ...base,
    state: 'offline',
    tone: 'warning',
    label: `Offline${toSend}${until ? ` · until ${until}` : ''}`,
    detail: null,
  };
}
