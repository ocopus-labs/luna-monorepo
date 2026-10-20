/**
 * Data-subject requests and grievances (compliance PR-4): the ledger every
 * access, correction, erasure, grievance and nomination request is recorded
 * in, with the deadline it must be answered by. The API stores the rows; the
 * admin and owner screens and the 75 % alert all derive the clock from
 * `dsrClock`, so a countdown on screen is the one the alert uses.
 *
 * Sources: DPDP Rules 2025 Rule 14(3) (a Data Fiduciary answers grievances
 * "within a reasonable period not exceeding ninety days"), DPDP Act s.11-14
 * (access, correction and erasure, grievance redressal, nomination); GDPR
 * Art. 12(3) ("without undue delay and in any event within one month of
 * receipt", extendable by two further months, which this ledger does not
 * model: a GDPR request is due in 30 days).
 */
import { RETENTION } from './retention';

export const DSR_SUBJECT_KINDS = ['staff', 'end_customer', 'guest', 'unknown'] as const;
export type DsrSubjectKind = (typeof DSR_SUBJECT_KINDS)[number];

export const DSR_SUBJECT_KIND_LABELS: Readonly<Record<DsrSubjectKind, string>> = {
  staff: 'Staff or owner',
  end_customer: 'Customer account',
  guest: 'Restaurant guest',
  unknown: 'Not yet identified',
};

export const DSR_KINDS = ['access', 'correction', 'erasure', 'grievance', 'nomination'] as const;
export type DsrKind = (typeof DSR_KINDS)[number];

export const DSR_KIND_LABELS: Readonly<Record<DsrKind, string>> = {
  access: 'Copy of data',
  correction: 'Correction',
  erasure: 'Erasure',
  grievance: 'Grievance',
  nomination: 'Nomination',
};

export const DSR_CHANNELS = [
  'self_service',
  'web_form',
  'email',
  'phone',
  'in_person',
  'admin',
] as const;
export type DsrChannel = (typeof DSR_CHANNELS)[number];

export const DSR_CHANNEL_LABELS: Readonly<Record<DsrChannel, string>> = {
  self_service: 'In the app',
  web_form: 'Request form',
  email: 'Email',
  phone: 'Phone',
  in_person: 'In person',
  admin: 'Logged by staff',
};

export const DSR_REGIMES = ['dpdp', 'gdpr'] as const;
export type DsrRegime = (typeof DSR_REGIMES)[number];

export const DSR_REGIME_LABELS: Readonly<Record<DsrRegime, string>> = {
  dpdp: 'DPDP · 90 days',
  gdpr: 'GDPR · 30 days',
};

/** Days to answer, from receipt (verification, for the public form). */
export const DSR_DEADLINE_DAYS: Readonly<Record<DsrRegime, number>> = {
  dpdp: 90,
  gdpr: 30,
};

/** The handler and the platform admin are emailed when this share of the window has gone. */
export const DSR_ALERT_FRACTION = 0.75;

export const DSR_STATUSES = [
  'pending_verification',
  'open',
  'in_progress',
  'completed',
  'rejected',
  'withdrawn',
] as const;
export type DsrStatus = (typeof DSR_STATUSES)[number];

export const DSR_STATUS_LABELS: Readonly<Record<DsrStatus, string>> = {
  pending_verification: 'Awaiting email check',
  open: 'Open',
  in_progress: 'In progress',
  completed: 'Completed',
  rejected: 'Refused',
  withdrawn: 'Withdrawn',
};

/** Statuses the clock runs for. */
export const DSR_OPEN_STATUSES: readonly DsrStatus[] = ['open', 'in_progress'];
/** Statuses that close a request (`closed_at` set). */
export const DSR_CLOSED_STATUSES: readonly DsrStatus[] = ['completed', 'rejected', 'withdrawn'];

/** Why a request was closed: codes only, never free text (the ledger holds no PII). */
export const DSR_RESOLUTIONS = [
  'fulfilled',
  'partially_fulfilled',
  'identity_not_verified',
  'exempt',
  'no_data',
  'duplicate',
  'withdrawn',
  'passed_to_restaurant',
] as const;
export type DsrResolution = (typeof DSR_RESOLUTIONS)[number];

export const DSR_RESOLUTION_LABELS: Readonly<Record<DsrResolution, string>> = {
  fulfilled: 'Done as asked',
  partially_fulfilled: 'Partly done (records the law requires us to keep)',
  identity_not_verified: 'Identity not verified',
  exempt: 'Exempt under the law',
  no_data: 'No data held',
  duplicate: 'Duplicate request',
  withdrawn: 'Withdrawn by the person',
  passed_to_restaurant: 'Passed to the restaurant',
};

/** Kinds the public request form offers (nomination needs an account). */
export const DSR_PUBLIC_KINDS: readonly DsrKind[] = [
  'access',
  'correction',
  'erasure',
  'grievance',
];

const DAY = 86_400_000;

/** When a request received at `receivedAt` under `regime` is due. */
export function dsrDueAt(receivedAt: string | Date, regime: DsrRegime | string): Date {
  const days = DSR_DEADLINE_DAYS[regime as DsrRegime] ?? DSR_DEADLINE_DAYS.dpdp;
  return new Date(new Date(receivedAt).getTime() + days * DAY);
}

/** When the 75 % alert for a request fires. */
export function dsrAlertAt(receivedAt: string | Date, dueAt: string | Date): Date {
  const from = new Date(receivedAt).getTime();
  const to = new Date(dueAt).getTime();
  return new Date(from + Math.round((to - from) * DSR_ALERT_FRACTION));
}

export type DsrClockState = 'not_started' | 'on_track' | 'alert' | 'overdue' | 'closed';

export interface DsrClockInput {
  status: DsrStatus | string;
  receivedAt: string | Date | null;
  dueAt: string | Date | null;
}

export interface DsrClock {
  state: DsrClockState;
  dueAt: string | null;
  alertAt: string | null;
  /** Whole days left (negative when overdue); null when the clock isn't running. */
  daysRemaining: number | null;
}

/**
 * The clock of a request at `now`. It runs only for open and in-progress
 * requests with a receipt time: a public request awaiting its email check
 * hasn't started, and a closed one has stopped.
 */
export function dsrClock(r: DsrClockInput, now: Date = new Date()): DsrClock {
  if ((DSR_CLOSED_STATUSES as readonly string[]).includes(r.status)) {
    return {
      state: 'closed',
      dueAt: r.dueAt ? new Date(r.dueAt).toISOString() : null,
      alertAt: null,
      daysRemaining: null,
    };
  }
  if (!r.receivedAt || !r.dueAt || r.status === 'pending_verification') {
    return {
      state: 'not_started',
      dueAt: null,
      alertAt: null,
      daysRemaining: null,
    };
  }
  const due = new Date(r.dueAt);
  const alert = dsrAlertAt(r.receivedAt, due);
  const t = now.getTime();
  const daysRemaining = Math.ceil((due.getTime() - t) / DAY);
  const state: DsrClockState =
    t > due.getTime() ? 'overdue' : t >= alert.getTime() ? 'alert' : 'on_track';
  return {
    state,
    dueAt: due.toISOString(),
    alertAt: alert.toISOString(),
    daysRemaining,
  };
}

/** `DSR-YYYYMMDD-XXXX` (IST date of receipt, last 4 of the id), quoted to the requester. */
export function dsrReference(at: Date, id: string): string {
  const ist = new Date(at.getTime() + 5.5 * 3_600_000);
  const ymd = ist.toISOString().slice(0, 10).replace(/-/g, '');
  return `DSR-${ymd}-${id.replace(/-/g, '').slice(-4).toUpperCase()}`;
}

/** How long the emailed link to a staff data export works. */
export const DATA_EXPORT_LINK_HOURS = 24;
/** How long the email code for a public request works, and how many tries it gets. */
export const PRIVACY_CODE_MINUTES = 30;
export const PRIVACY_CODE_MAX_ATTEMPTS = 5;

/** A public request never verified is deleted (with what was typed) this long after it was sent. */
export const PRIVACY_INTAKE_UNVERIFIED_HOURS = RETENTION.privacyIntakeUnverifiedHours;
/**
 * A closed request keeps the requester's sealed details this long as proof of
 * the answer; then the name, message and address are removed (the ledger row,
 * ids and codes only, stays).
 */
export const PRIVACY_INTAKE_CLOSED_DAYS = RETENTION.privacyIntakeClosedDays;
