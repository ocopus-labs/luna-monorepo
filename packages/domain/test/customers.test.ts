import { describe, expect, it } from 'vitest';
import {
  CONSENT_RESTRICTIVENESS,
  CONSENT_STATES,
  DATA_PROTECTION_BOARD_URL,
  PHONE_TEST_VECTORS,
  consentNoticeText,
  consentTransitionError,
  isCiphertextEnvelope,
  maskEmailAddress,
  maskPhoneLast4,
  mostRestrictiveConsent,
  type ConsentSource,
  type ConsentState,
} from '../src';

/**
 * Customers phase A rules shared by the API and the web app (customers-brief
 * §10). The consent ordering is a compliance rule (an unsubscribe must beat a
 * grant on merge, D16); the masks are what STAFF see in place of contact
 * details (D8); the envelope check is what the UI and contract tests use to
 * catch ciphertext leaking into a response.
 */

describe('mostRestrictiveConsent', () => {
  it.each<[ConsentState | null, ConsentState | null, ConsentState | null]>([
    ['granted', 'unsubscribed', 'unsubscribed'],
    ['unsubscribed', 'granted', 'unsubscribed'],
    ['granted', 'withdrawn', 'withdrawn'],
    ['withdrawn', 'unsubscribed', 'unsubscribed'],
    ['granted', 'granted', 'granted'],
    // No row restricts more than a grant: the grant does not win over "never asked".
    ['granted', null, null],
    [null, 'granted', null],
    // An explicit refusal beats no row.
    [null, 'withdrawn', 'withdrawn'],
    [null, null, null],
  ])('(%s, %s) → %s', (a, b, out) => {
    expect(mostRestrictiveConsent(a, b)).toBe(out);
  });

  it('is symmetric over every pair', () => {
    const all: (ConsentState | null)[] = [...CONSENT_STATES, null];
    for (const a of all) {
      for (const b of all) {
        expect(mostRestrictiveConsent(a, b)).toBe(mostRestrictiveConsent(b, a));
      }
    }
  });

  it('the ranking puts unsubscribed first and granted last', () => {
    expect(CONSENT_RESTRICTIVENESS[0]).toBe('unsubscribed');
    expect(CONSENT_RESTRICTIVENESS.at(-1)).toBe('granted');
  });
});

describe('consentTransitionError', () => {
  it('an import can never re-grant a customer who unsubscribed', () => {
    expect(consentTransitionError('unsubscribed', 'granted', 'import')).toBe(
      'CONSENT_REGRANT_REQUIRES_ATTESTATION',
    );
  });

  it.each<ConsentSource>(['staff_in_person', 'staff_phone', 'staff_written', 'online_checkout'])(
    'a fresh %s grant after an unsubscribe is allowed',
    (source) => {
      expect(consentTransitionError('unsubscribed', 'granted', source)).toBeNull();
    },
  );

  it.each<[ConsentState | null, ConsentState]>([
    [null, 'granted'],
    ['withdrawn', 'granted'],
    ['granted', 'withdrawn'],
    ['granted', 'unsubscribed'],
  ])('import %s → %s is not refused', (from, to) => {
    expect(consentTransitionError(from, to, 'import')).toBeNull();
  });
});

describe('maskPhoneLast4', () => {
  it('renders the bullets and the last four', () => {
    expect(maskPhoneLast4('3210')).toBe('•••• 3210');
  });
  it.each([null, undefined, ''])('%j → empty', (v) => {
    expect(maskPhoneLast4(v)).toBe('');
  });
});

describe('maskEmailAddress', () => {
  it('keeps the first letter and the domain only', () => {
    expect(maskEmailAddress('asha.rao@gmail.com')).toBe('a•••@gmail.com');
    expect(maskEmailAddress('  asha@x.in ')).toBe('a•••@x.in');
  });
  it('never echoes a local part it cannot split', () => {
    expect(maskEmailAddress('@x.in')).toBe('•••');
    expect(maskEmailAddress('noatsign')).toBe('•••');
  });
  it.each([null, undefined, '', '   '])('%j → empty', (v) => {
    expect(maskEmailAddress(v)).toBe('');
  });
});

describe('isCiphertextEnvelope', () => {
  // The shape `encryptField` writes: 16-byte IV and tag (24 base64 chars each).
  const iv = 'q83vEjRWeJCrze8SNFZ4kA==';
  const tag = 'AAECAwQFBgcICQoLDA0ODw==';

  it('true for a real AES-GCM envelope string', () => {
    expect(isCiphertextEnvelope(`${iv}:${tag}:c2VjcmV0IHBob25l`)).toBe(true);
    expect(isCiphertextEnvelope(`${iv}:${tag}:YQ==`)).toBe(true);
  });

  it('true for the versioned envelope written today (v1:<kid>:iv:tag:ct)', () => {
    expect(isCiphertextEnvelope(`v1:35dd864c:${iv}:${tag}:c2VjcmV0IHBob25l`)).toBe(true);
    expect(isCiphertextEnvelope(`v1:nothex!:${iv}:${tag}:YQ==`)).toBe(false);
  });

  it.each(['+919876543210', 'a:b:c', '12:30 pm', `${iv}:${tag}`, `${iv}:short==:YQ==`, ''])(
    'false for %j',
    (v) => {
      expect(isCiphertextEnvelope(v)).toBe(false);
    },
  );

  it('false for non-strings', () => {
    expect(isCiphertextEnvelope(null)).toBe(false);
    expect(isCiphertextEnvelope({ phone: '+919876543210' })).toBe(false);
  });
});

describe('PHONE_TEST_VECTORS', () => {
  it('each vector is {input, e164} with e164 in E.164 form or null', () => {
    for (const v of PHONE_TEST_VECTORS) {
      expect(Object.keys(v).sort()).toEqual(['e164', 'input']);
      expect(typeof v.input).toBe('string');
      if (v.e164 !== null) expect(v.e164).toMatch(/^\+[1-9]\d{7,14}$/);
    }
  });

  it('covers the three typed forms of one handset, plus refusals including 12ab', () => {
    const map = new Map(PHONE_TEST_VECTORS.map((v) => [v.input, v.e164]));
    for (const typed of ['9876543210', '09876543210', '+91 98765 43210']) {
      expect(map.get(typed)).toBe('+919876543210');
    }
    expect(map.has('12ab')).toBe(true);
    expect(map.get('12ab')).toBeNull();
    expect(PHONE_TEST_VECTORS.some((v) => v.e164 === null && v.input === '')).toBe(true);
  });
});

describe('consentNoticeText', () => {
  const text = consentNoticeText('Chai Point');

  it('names the business, the purpose, how to withdraw and the DPB complaint URL', () => {
    expect(text).toContain('Chai Point');
    expect(text).toContain('by email');
    expect(text).toMatch(/unsubscribe/i);
    expect(text).toContain(DATA_PROTECTION_BOARD_URL);
    expect(DATA_PROTECTION_BOARD_URL).toMatch(/^https:\/\//);
  });

  it('differs per business (so its hash proves which notice was shown)', () => {
    expect(consentNoticeText('Other Cafe')).not.toBe(text);
  });
});
