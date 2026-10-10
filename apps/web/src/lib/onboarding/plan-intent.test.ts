import { describe, expect, it } from 'vitest';
import { planIntentNote, suggestedPlanSlug } from './plan-intent';

const billing = '/restaurant/acme/settings/billing';

describe('planIntentNote (MKT-BE-1)', () => {
  it('points at a paid plan the business does not start on', () => {
    expect(planIntentNote('enterprise', { slug: 'pro' }, billing)).toEqual({
      slug: 'enterprise',
      href: `${billing}?plan=enterprise#plans`,
    });
    // Not eligible for the trial: the business starts on Free.
    expect(planIntentNote('pro', { slug: 'free' }, billing)?.slug).toBe('pro');
  });

  it('says nothing when the trial already is that plan, or for Free', () => {
    expect(planIntentNote('pro', { slug: 'pro' }, billing)).toBeNull();
    expect(planIntentNote('free', { slug: 'pro' }, billing)).toBeNull();
    expect(planIntentNote('bogus', { slug: 'pro' }, billing)).toBeNull();
  });

  it('says nothing without an intent or before the plan is known', () => {
    expect(planIntentNote(null, { slug: 'pro' }, billing)).toBeNull();
    expect(planIntentNote('enterprise', null, billing)).toBeNull();
  });
});

describe('suggestedPlanSlug', () => {
  it('keeps a known paid slug only', () => {
    expect(suggestedPlanSlug('Enterprise')).toBe('enterprise');
    expect(suggestedPlanSlug('pro')).toBe('pro');
    expect(suggestedPlanSlug('free')).toBeNull();
    expect(suggestedPlanSlug('<script>')).toBeNull();
    expect(suggestedPlanSlug(null)).toBeNull();
  });
});
