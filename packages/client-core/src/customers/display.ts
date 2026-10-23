import {
  CONSENT_SOURCE_LABELS,
  isCiphertextEnvelope,
  type ConsentSource,
  type ConsentState,
} from '@ocopus/domain/browser';

export { isCiphertextEnvelope, maskEmailAddress, maskPhoneLast4 } from '@ocopus/domain/browser';

/**
 * How a contact value renders (CRM-FR-40): a value that still looks like the
 * AES-GCM envelope is never shown, it reads "Unavailable".
 */
export function contactText(value: string | null | undefined): string | null {
  if (value == null || value === '') return null;
  return isCiphertextEnvelope(value) ? 'Unavailable' : value;
}

export type ConsentTone = 'success' | 'warning' | 'destructive' | 'muted';

/** The word and tone for a consent state; the word is always shown. */
export function consentDisplay(state: string | null | undefined): {
  word: string;
  tone: ConsentTone;
} {
  switch (state as ConsentState | null | undefined) {
    case 'granted':
      return { word: 'Subscribed', tone: 'success' };
    case 'withdrawn':
      return { word: 'Withdrawn', tone: 'warning' };
    case 'unsubscribed':
      return { word: 'Unsubscribed', tone: 'destructive' };
    default:
      return { word: 'No consent', tone: 'muted' };
  }
}

/** "in person", "unsubscribe link", … */
export function consentSourceLabel(source: string | null | undefined): string {
  return (source && CONSENT_SOURCE_LABELS[source as ConsentSource]) || 'unknown source';
}

/** Copy for a consent event's transition, oldest-first timelines. */
export function consentEventLabel(from: string | null, to: string): string {
  if (to === 'granted') return from === null ? 'Subscribed' : 'Subscribed again';
  if (to === 'withdrawn') return 'Withdrawn';
  if (to === 'unsubscribed') return 'Unsubscribed';
  return to;
}

/** Initials for an avatar-less row ("Asha Rao" → "AR"). */
export function customerInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '')).toUpperCase() || '?';
}

/**
 * A phone for reading: an Indian mobile grouped as `+91 98765 43210`, from
 * E.164 or as owners type it (`9876543210`, `+91 98765-43210`;
 * QA-8 P3-8); anything else is returned unchanged (masked forms, other
 * countries, landlines and 0-prefixed numbers: `080…` can't be told apart
 * from a mobile written with a trunk 0).
 */
export function formatPhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const compact = value.trim().replace(/[\s().-]/g, '');
  const m = /^(?:\+91|91)?([6-9]\d{4})(\d{5})$/.exec(compact);
  return m ? `+91 ${m[1]} ${m[2]}` : value;
}
