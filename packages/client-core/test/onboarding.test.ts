import { describe, expect, it } from 'vitest';
import {
  ApiError,
  STORAGE_KEYS,
  adoptUser,
  clearUserStorage,
  deriveSteps,
  fromWeekHours,
  hoursReadiness,
  isAuthCode,
  parseCsv,
  parseMenuCsv,
  parsePrice,
  parseTaxSettings,
  paymentsReadiness,
  readStored,
  parseSignupSource,
  rememberPlanIntent,
  rememberSignupSource,
  resolveVisible,
  resumeSummary,
  serviceChargeReadiness,
  stepProgress,
  storageKey,
  takePlanIntent,
  takeSignupSource,
  toPresentedAuthError,
  toWeekHours,
  validateEmail,
  validateOtp,
  validatePassword,
  validatePasswordConfirm,
  visibleSteps,
  writeStored,
  type StorageAreas,
} from '../src';

describe('wizard steps (ONB-FR-03, -29)', () => {
  const restaurant = ['pos', 'orders', 'customers', 'tables', 'menu'];

  it('shows catalog only with menu and tables only with tables', () => {
    expect(visibleSteps(restaurant)).toEqual([
      'essentials',
      'features',
      'catalog',
      'tables',
      'payment',
      'launch',
    ]);
    expect(visibleSteps(['pos', 'orders', 'customers', 'menu'])).toEqual([
      'essentials',
      'features',
      'catalog',
      'payment',
      'launch',
    ]);
  });

  it('derives the PRD example: 3 of 6 steps done', () => {
    const steps = deriveSteps(
      {
        currentStepId: 'payment',
        furthestStepId: 'payment',
        completed: { catalog: true },
        skippedStepIds: ['tables'],
      },
      visibleSteps(restaurant),
    );
    expect(steps.map((s) => [s.id, s.state])).toEqual([
      ['essentials', 'done'],
      ['features', 'done'],
      ['catalog', 'done'],
      ['tables', 'skipped'],
      ['payment', 'current'],
      ['launch', 'upcoming'],
    ]);
    expect(steps.find((s) => s.id === 'launch')?.reachable).toBe(false);
    expect(stepProgress(steps).label).toBe('3 of 6 steps done');
  });

  it('keeps a reached-but-unfinished step reachable after going back', () => {
    const steps = deriveSteps(
      { currentStepId: 'features', furthestStepId: 'tables' },
      visibleSteps(restaurant),
    );
    const catalog = steps.find((s) => s.id === 'catalog');
    expect(catalog).toMatchObject({ state: 'upcoming', reachable: true });
    expect(steps.find((s) => s.id === 'payment')?.reachable).toBe(false);
  });

  it('resolves a hidden current step forward', () => {
    expect(resolveVisible('tables', ['essentials', 'features', 'payment', 'launch'])).toBe(
      'payment',
    );
  });

  it('resume card: count with selectedFeatures, step name without (ONB-FR-30)', () => {
    const withFeatures = resumeSummary({
      currentStepId: 'catalog',
      furthestStepId: 'catalog',
      selectedFeatures: ['pos', 'menu'],
      skippedStepIds: ['catalog'],
    });
    expect(withFeatures.progress?.label).toBe('2 of 5 steps done');
    expect(withFeatures.skippedLabels).toEqual(['Menu']);

    const without = resumeSummary({ currentStepId: 'payment' });
    expect(without.progress).toBeNull();
    expect(without.currentLabel).toBe('Payments & tax');
  });
});

describe('menu CSV (ONB-FR-16)', () => {
  it('parses quoted commas and doubled quotes (RFC 4180)', () => {
    expect(parseCsv('"Pasta, large",12.50,Mains,"Fresh, hand-made"\r\n"Say ""hi""",1,A,')).toEqual([
      ['Pasta, large', '12.50', 'Mains', 'Fresh, hand-made'],
      ['Say "hi"', '1', 'A', ''],
    ]);
  });

  it('skips the header, defaults the category and flags bad rows', () => {
    const { rows, hasHeader } = parseMenuCsv(
      'name,price,category,description\n"Pasta, large",12.50,Mains,"Fresh, hand-made"\nTea,,\n,20,Drinks\nSoda,0,\nLassi,60,',
    );
    expect(hasHeader).toBe(true);
    expect(rows[0]).toMatchObject({
      name: 'Pasta, large',
      price: 12.5,
      category: 'Mains',
      description: 'Fresh, hand-made',
      errors: [],
    });
    expect(rows[1]?.errors).toEqual(['Price is missing']);
    expect(rows[2]?.errors).toEqual(['Name is missing']);
    expect(rows[3]?.errors).toHaveLength(1);
    expect(rows[4]).toMatchObject({ category: 'General', errors: [] });
  });

  it('accepts rupee prices with up to 2 decimals', () => {
    expect(parsePrice('₹1,250.50')).toBe(1250.5);
    expect(parsePrice('12.555')).toBeNull();
    expect(parsePrice('-3')).toBeNull();
  });
});

describe('readiness (ONB-FR-31)', () => {
  it('is ready with an enabled Razorpay credential that has a webhook secret', () => {
    expect(
      paymentsReadiness([
        {
          provider: 'razorpay',
          enabled: true,
          hasSecretKey: true,
          hasWebhookSecret: true,
          source: 'business',
        },
      ]).status,
    ).toBe('ready');
  });

  it('needs attention without the webhook secret, and names it', () => {
    expect(
      paymentsReadiness([
        {
          provider: 'razorpay',
          enabled: true,
          hasSecretKey: true,
          hasWebhookSecret: false,
          source: 'business',
        },
      ]),
    ).toEqual({ status: 'attention', detail: 'Webhook secret missing' });
  });

  it('judges hours by open days and leaves service charge unknown (BE-05)', () => {
    expect(hoursReadiness(null).status).toBe('attention');
    expect(hoursReadiness({ Monday: { open: '09:00', close: '22:00' } }).status).toBe('ready');
    expect(hoursReadiness({ monday: { open: '09:00', close: '09:00' } }).status).toBe('attention');
    expect(serviceChargeReadiness().status).toBe('unknown');
    expect(serviceChargeReadiness(0)).toEqual({ status: 'ready', detail: 'No service charge' });
    expect(serviceChargeReadiness(null).status).toBe('attention');
  });

  it('round-trips the hours editor', () => {
    const week = toWeekHours({ Sunday: { open: '10:00', close: '01:00', isClosed: false } });
    expect(week.Sunday).toEqual({ open: '10:00', close: '01:00', closed: false });
    expect(fromWeekHours(week).Sunday).toEqual({ open: '10:00', close: '01:00', isClosed: false });
  });
});

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  };
}

describe('storage registry (FND-FR-75, ONB-FR-25)', () => {
  const areas = (): StorageAreas => ({ local: memoryStorage(), session: memoryStorage() });

  it('scopes the wizard draft to the user', () => {
    expect(storageKey(STORAGE_KEYS.onboardingDraft, 'u1')).toBe('u:u1:onboarding-wizard');
    const a = areas();
    writeStored(a, STORAGE_KEYS.onboardingDraft, { name: 'A' }, 'u1');
    expect(readStored(a, STORAGE_KEYS.onboardingDraft, 'u2')).toBeNull();
  });

  it('logout clears user keys and keeps device keys', () => {
    const a = areas();
    writeStored(a, STORAGE_KEYS.onboardingDraft, { name: 'A' }, 'u1');
    writeStored(a, STORAGE_KEYS.planIntent, 'pro');
    clearUserStorage(a);
    expect(readStored(a, STORAGE_KEYS.onboardingDraft, 'u1')).toBeNull();
    expect(readStored(a, STORAGE_KEYS.planIntent)).toBe('pro');
  });

  it('a different user signing in purges the previous user (FND-FR-77)', () => {
    const a = areas();
    adoptUser(a, 'u1');
    writeStored(a, STORAGE_KEYS.onboardingDraft, { name: 'A' }, 'u1');
    adoptUser(a, 'u2');
    expect(readStored(a, STORAGE_KEYS.onboardingDraft, 'u1')).toBeNull();
  });

  it("keeps the new person's own SPA bearer token on an identity switch (OFF-07 finding)", () => {
    const a = areas();
    adoptUser(a, 'u1');
    // u1 signed out; u2's sign-in just stored their token, then adopts.
    writeStored(a, STORAGE_KEYS.nativeSessionToken, 'tok-u2');
    adoptUser(a, 'u2');
    expect(readStored(a, STORAGE_KEYS.nativeSessionToken)).toBe('tok-u2');
    expect(readStored(a, STORAGE_KEYS.lastUser)).toBe('u2');
  });

  it('keeps only known plan slugs, for 7 days, once (AUTH-FR-10)', () => {
    const a = areas();
    rememberPlanIntent(a, 'bogus', ['free', 'pro']);
    expect(takePlanIntent(a)).toBeNull();
    rememberPlanIntent(a, 'PRO', ['free', 'pro']);
    expect(takePlanIntent(a)).toBe('pro');
    expect(takePlanIntent(a)).toBeNull();
    writeStored(a, STORAGE_KEYS.planIntent, 'pro', undefined, Date.now() - 8 * 86_400_000);
    expect(readStored(a, STORAGE_KEYS.planIntent)).toBeNull();
  });

  it('keeps allowlisted sign-up source keys with safe values only (MKT-WEB-3)', () => {
    const params = new URLSearchParams(
      'src=Hero&utm_source=google&utm_medium=cpc&utm_campaign=diwali-2026' +
        '&utm_term=pos&utm_content=x&email=a@b.c&gclid=abc',
    );
    expect(parseSignupSource(params)).toEqual({
      src: 'hero',
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'diwali-2026',
    });
    // An email, free text or an over-long value is dropped, not cleaned up.
    expect(
      parseSignupSource(
        new URLSearchParams({
          src: 'a@b.c',
          utm_source: 'big sale',
          utm_campaign: 'x'.repeat(65),
          utm_medium: 'email',
        }),
      ),
    ).toEqual({ utm_medium: 'email' });
    expect(parseSignupSource(new URLSearchParams('plan=pro'))).toBeNull();
  });

  it('stores the sign-up source for 7 days and hands it out once', () => {
    const a = areas();
    rememberSignupSource(a, new URLSearchParams('src=hero&utm_source=x'));
    // A later /register URL without a source keeps the first one.
    rememberSignupSource(a, new URLSearchParams('plan=pro'));
    expect(STORAGE_KEYS.signupSource).toMatchObject({ pii: false, scope: 'device' });
    clearUserStorage(a); // a device key: survives logout between sign-up and verification
    expect(takeSignupSource(a)).toEqual({ src: 'hero', utm_source: 'x' });
    expect(takeSignupSource(a)).toBeNull();
    writeStored(
      a,
      STORAGE_KEYS.signupSource,
      { src: 'hero' },
      undefined,
      Date.now() - 8 * 86_400_000,
    );
    expect(takeSignupSource(a)).toBeNull();
  });
});

describe('auth form rules and codes (PRD 01)', () => {
  it('validates email, password length and confirmation', () => {
    expect(validateEmail('nope')).not.toBeNull();
    expect(validateEmail(' a@b.in ')).toBeNull();
    expect(validatePassword('x'.repeat(129))).toBe('Use 128 characters or fewer.');
    expect(validatePassword('x'.repeat(8))).toBeNull();
    expect(validatePasswordConfirm('abcdefgh', 'abcdefgx')).toBe("The passwords don't match.");
    expect(validateOtp('12345')).toBe('Enter all 6 digits.');
  });

  it('branches on Better Auth codes, not message text', () => {
    const expired = toPresentedAuthError(
      new ApiError({ status: 400, code: 'OTP_EXPIRED', message: 'otp expired' }),
    );
    expect(isAuthCode(expired, 'OTP_EXPIRED')).toBe(true);
    expect(expired.message).toBe('That code has expired. Send a new one.');
    const wrong = toPresentedAuthError(
      new ApiError({
        status: 401,
        code: 'INVALID_EMAIL_OR_PASSWORD',
        message: 'Invalid email or password',
      }),
    );
    expect(wrong.message).toBe('Invalid email or password');
  });
});

describe('business palette (FND-FR-120)', () => {
  it('reads settings.palette from a business record, defaulting to luna', async () => {
    const { parseBusinessRecord } = await import('../src');
    const base = { id: 'b1', name: 'A', slug: 'a', type: 'cafe' };
    expect(parseBusinessRecord({ ...base, settings: { palette: 'stone' } }).palette).toBe('stone');
    expect(parseBusinessRecord({ ...base, settings: {} }).palette).toBe('luna');
  });
});

describe('business address pin (MAP-3)', () => {
  it('reads the pin and its source so a revisit keeps them', async () => {
    const { parseBusinessRecord } = await import('../src');
    const base = { id: 'b1', name: 'A', slug: 'a', type: 'cafe' };
    const r = parseBusinessRecord({
      ...base,
      address: { coordinates: { lat: 18.5, lng: 73.8 } },
      locationSource: 'search',
    });
    expect(r.address).toMatchObject({
      pin: { lat: 18.5, lng: 73.8 },
      source: 'search',
      accuracyM: null,
    });
    expect(parseBusinessRecord(base).address).toMatchObject({ pin: null, source: null });
  });
});

describe('tax settings for setup (QA ONB-4)', () => {
  it('keeps a stored prices-include-GST choice, either way', () => {
    expect(parseTaxSettings({ settings: { pricesIncludeTax: true } }).pricesIncludeTax).toBe(true);
    expect(parseTaxSettings({ settings: { pricesIncludeTax: false } }).pricesIncludeTax).toBe(
      false,
    );
  });

  it('leaves it absent when never chosen, so setup can suggest one', () => {
    expect('pricesIncludeTax' in parseTaxSettings({ settings: { enabled: true } })).toBe(false);
    expect('pricesIncludeTax' in parseTaxSettings({ settings: { pricesIncludeTax: 'yes' } })).toBe(
      false,
    );
  });
});
