import { m } from '@ocopus/i18n/messages';

/**
 * Privacy-request words in the UI language (i18n PR 5): the `@ocopus/domain`
 * `DSR_*_LABELS` tables stay English for the API and emails; screens call
 * these at render time. An unknown value falls back to the raw code.
 */

const raw = (v: string) => v.replace(/_/g, ' ');

export function kindLabel(kind: string): string {
  switch (kind) {
    case 'access':
      return m.privacy_kind_access();
    case 'correction':
      return m.privacy_kind_correction();
    case 'erasure':
      return m.privacy_kind_erasure();
    case 'grievance':
      return m.privacy_kind_grievance();
    case 'nomination':
      return m.privacy_kind_nomination();
    default:
      return raw(kind);
  }
}

export function subjectKindLabel(kind: string): string {
  switch (kind) {
    case 'staff':
      return m.privacy_subject_staff();
    case 'end_customer':
      return m.privacy_subject_end_customer();
    case 'guest':
      return m.privacy_subject_guest();
    case 'unknown':
      return m.privacy_subject_unknown();
    default:
      return raw(kind);
  }
}

export function channelLabel(channel: string): string {
  switch (channel) {
    case 'self_service':
      return m.privacy_channel_self_service();
    case 'web_form':
      return m.privacy_channel_web_form();
    case 'email':
      return m.privacy_channel_email();
    case 'phone':
      return m.privacy_channel_phone();
    case 'in_person':
      return m.privacy_channel_in_person();
    case 'admin':
      return m.privacy_channel_admin();
    default:
      return raw(channel);
  }
}

export function regimeLabel(regime: string): string {
  if (regime === 'dpdp') return m.privacy_regime_dpdp();
  if (regime === 'gdpr') return m.privacy_regime_gdpr();
  return raw(regime);
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'pending_verification':
      return m.privacy_status_pending_verification();
    case 'open':
      return m.privacy_status_open();
    case 'in_progress':
      return m.privacy_status_in_progress();
    case 'completed':
      return m.privacy_status_completed();
    case 'rejected':
      return m.privacy_status_rejected();
    case 'withdrawn':
      return m.privacy_status_withdrawn();
    default:
      return raw(status);
  }
}

export function resolutionLabel(resolution: string): string {
  switch (resolution) {
    case 'fulfilled':
      return m.privacy_resolution_fulfilled();
    case 'partially_fulfilled':
      return m.privacy_resolution_partially_fulfilled();
    case 'identity_not_verified':
      return m.privacy_resolution_identity_not_verified();
    case 'exempt':
      return m.privacy_resolution_exempt();
    case 'no_data':
      return m.privacy_resolution_no_data();
    case 'duplicate':
      return m.privacy_resolution_duplicate();
    case 'withdrawn':
      return m.privacy_resolution_withdrawn();
    case 'passed_to_restaurant':
      return m.privacy_resolution_passed_to_restaurant();
    default:
      return raw(resolution);
  }
}

/** The deadline clock's state in words. */
export function clockLabel(state: string): string {
  switch (state) {
    case 'not_started':
      return m.privacy_clock_not_started();
    case 'on_track':
      return m.privacy_clock_on_track();
    case 'alert':
      return m.privacy_clock_alert();
    case 'overdue':
      return m.privacy_clock_overdue();
    case 'closed':
      return m.privacy_clock_closed();
    default:
      return raw(state);
  }
}

/** "12 days left", "Due today", "3 days overdue" (client-core `daysRemainingLabel`, translated). */
export function daysRemainingLabel(days: number | null | undefined): string {
  if (days == null) return '—';
  if (days === 0) return m.privacy_due_today();
  if (days < 0) return m.privacy_days_overdue({ count: -days });
  return m.privacy_days_left({ count: days });
}
