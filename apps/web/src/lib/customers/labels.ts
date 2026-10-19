import { m } from '@ocopus/i18n/messages';
import type { ConsentTone } from '@ocopus/client-core';

/**
 * Customers' words in the UI language (i18n PR 5). Functions, called at
 * render time, so a language switch re-renders them. The client-core
 * originals (`consentDisplay`, `consentSourceLabel`, `consentEventLabel`)
 * stay English for non-UI callers.
 */

/** The vertical's plural noun ("Customers", "Members", "Patients"); `noun` is `CustomersPage.noun`. */
export function nounLabel(noun: string): string {
  if (noun === 'Members') return m.cust_noun_members();
  if (noun === 'Patients') return m.cust_noun_patients();
  return m.cust_noun_customers();
}

/** The same noun inside a sentence ("customers"). */
export function nounLower(noun: string): string {
  if (noun === 'Members') return m.cust_noun_members_lower();
  if (noun === 'Patients') return m.cust_noun_patients_lower();
  return m.cust_noun_customers_lower();
}

/** "Customer since Oct 2026" for the vertical's noun. */
export function sinceLabel(noun: string, date: string): string {
  if (noun === 'Members') return m.cust_since_member({ date });
  if (noun === 'Patients') return m.cust_since_patient({ date });
  return m.cust_since_customer({ date });
}

/** The word and tone for a consent state; the word is always shown. */
export function consentDisplay(state: string | null | undefined): {
  word: string;
  tone: ConsentTone;
} {
  switch (state) {
    case 'granted':
      return { word: m.cust_consent_subscribed(), tone: 'success' };
    case 'withdrawn':
      return { word: m.cust_consent_withdrawn(), tone: 'warning' };
    case 'unsubscribed':
      return { word: m.cust_consent_unsubscribed(), tone: 'destructive' };
    default:
      return { word: m.cust_consent_none(), tone: 'muted' };
  }
}

/** "in person", "unsubscribe link", … */
export function consentSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case 'staff_in_person':
      return m.cust_consent_source_staff_in_person();
    case 'staff_phone':
      return m.cust_consent_source_staff_phone();
    case 'staff_written':
      return m.cust_consent_source_staff_written();
    case 'online_checkout':
      return m.cust_consent_source_online_checkout();
    case 'qr':
      return m.cust_consent_source_qr();
    case 'unsubscribe_link':
      return m.cust_consent_source_unsubscribe_link();
    case 'import':
      return m.cust_consent_source_import();
    case 'merge':
      return m.cust_consent_source_merge();
    case 'erasure':
      return m.cust_consent_source_erasure();
    default:
      return m.cust_consent_source_unknown();
  }
}

/** Copy for a consent event's transition, oldest-first timelines. */
export function consentEventLabel(from: string | null, to: string): string {
  if (to === 'granted')
    return from === null ? m.cust_consent_subscribed() : m.cust_consent_subscribed_again();
  if (to === 'withdrawn') return m.cust_consent_withdrawn();
  if (to === 'unsubscribed') return m.cust_consent_unsubscribed();
  return to;
}
