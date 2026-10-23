import { describe, expect, it } from 'vitest';
import {
  DELIVERY_FEEDBACK_REASONS,
  REVIEW_HIDE_REASONS,
  REVIEW_WINDOW_DAYS,
  averageStars,
  cleanDeliveryReasons,
  isReviewHideReason,
  likedPercent,
  ratingToThumbs,
  reviewEligibility,
  reviewWindowEndsAt,
  thumbsToRating,
} from '../src';

describe('reviews vocabulary (CX8)', () => {
  it('stores thumbs as 5/1 and reads them back', () => {
    expect(thumbsToRating('up')).toBe(5);
    expect(thumbsToRating('down')).toBe(1);
    expect(ratingToThumbs(5)).toBe('up');
    expect(ratingToThumbs(4)).toBe('up');
    expect(ratingToThumbs(3)).toBe('down');
  });

  it('a low rating is never a reason to hide (no gating)', () => {
    for (const r of REVIEW_HIDE_REASONS) expect(r).not.toMatch(/negative|low|bad|unfair|rating/);
    expect(isReviewHideReason('spam')).toBe(true);
    expect(isReviewHideReason('negative')).toBe(false);
    expect(isReviewHideReason(1)).toBe(false);
  });

  it('keeps known delivery reasons once, none on a thumbs up', () => {
    expect(cleanDeliveryReasons('down', ['cold', 'late', 'cold', 'bogus', 3])).toEqual(['late', 'cold']);
    expect(cleanDeliveryReasons('up', ['late'])).toEqual([]);
    expect(cleanDeliveryReasons('down', undefined)).toEqual([]);
    expect(DELIVERY_FEEDBACK_REASONS).toContain('couldnt_find');
  });

  it('liked % and average stars', () => {
    expect(likedPercent(23, 25)).toBe(92);
    expect(likedPercent(0, 0)).toBeNull();
    expect(likedPercent(5, 3)).toBe(100);
    expect(averageStars(23, 5)).toBe(4.6);
    expect(averageStars(0, 0)).toBeNull();
  });

  it('eligibility: served orders inside the 30-day window', () => {
    const placed = new Date('2026-10-01T10:00:00Z');
    expect(REVIEW_WINDOW_DAYS).toBe(30);
    expect(reviewWindowEndsAt(placed).toISOString()).toBe('2026-10-31T10:00:00.000Z');
    const soon = new Date('2026-10-02T10:00:00Z');
    expect(reviewEligibility({ status: 'completed', createdAt: placed }, soon)).toBe('ok');
    expect(reviewEligibility({ status: 'ready', createdAt: placed }, soon)).toBe('ok');
    expect(reviewEligibility({ status: 'preparing', createdAt: placed }, soon)).toBe('not_yet');
    expect(reviewEligibility({ status: 'cancelled', createdAt: placed }, soon)).toBe('not_yet');
    expect(reviewEligibility({ status: 'completed', createdAt: placed }, new Date('2026-10-31T10:00:00Z'))).toBe(
      'window_closed',
    );
  });

  it('eligibility: a delivered delivery makes the order reviewable before it closes (QA-5 P1-4)', () => {
    const placed = new Date('2026-10-01T10:00:00Z');
    const soon = new Date('2026-10-02T10:00:00Z');
    expect(reviewEligibility({ status: 'active', createdAt: placed, deliveryStatus: 'delivered' }, soon)).toBe('ok');
    expect(reviewEligibility({ status: 'serving', createdAt: placed, deliveryStatus: 'in_transit' }, soon)).toBe('ok');
    expect(reviewEligibility({ status: 'active', createdAt: placed, deliveryStatus: 'in_transit' }, soon)).toBe(
      'not_yet',
    );
    expect(reviewEligibility({ status: 'active', createdAt: placed, deliveryStatus: 'failed' }, soon)).toBe('not_yet');
    expect(reviewEligibility({ status: 'cancelled', createdAt: placed, deliveryStatus: 'delivered' }, soon)).toBe(
      'not_yet',
    );
    expect(
      reviewEligibility(
        { status: 'active', createdAt: placed, deliveryStatus: 'delivered' },
        new Date('2026-10-31T10:00:00Z'),
      ),
    ).toBe('window_closed');
  });
});

describe('public reviewer names (CX9, PII L4)', () => {
  it('shows only the name the guest typed, never one from the account', async () => {
    const { publicReviewerName } = await import('../src');
    expect(publicReviewerName('  Asha K. ')).toBe('Asha K.');
    expect(publicReviewerName('')).toBeNull();
    expect(publicReviewerName('   ')).toBeNull();
    expect(publicReviewerName(null)).toBeNull();
    expect(publicReviewerName(undefined)).toBeNull();
    expect(publicReviewerName('x'.repeat(60))).toHaveLength(40);
  });

  it('suggests first name + last initial (the initials rule)', async () => {
    const { suggestedReviewName } = await import('../src');
    expect(suggestedReviewName('Asha Kulkarni')).toBe('Asha K.');
    expect(suggestedReviewName('  asha  devi  kulkarni ')).toBe('asha K.');
    expect(suggestedReviewName('Ravi')).toBe('Ravi');
    expect(suggestedReviewName('राहुल शर्मा')).toBe('राहुल श.');
    expect(suggestedReviewName('')).toBe('');
    expect(suggestedReviewName(null)).toBe('');
  });

  it('shows liked % only with enough ratings', async () => {
    const { showLikedPercent, LIKED_PERCENT_MIN_RATINGS } = await import('../src');
    expect(LIKED_PERCENT_MIN_RATINGS).toBe(3);
    expect(showLikedPercent(100, 1)).toBe(false);
    expect(showLikedPercent(0, 2)).toBe(false);
    expect(showLikedPercent(67, 3)).toBe(true);
    expect(showLikedPercent(null, 10)).toBe(false);
  });
});

describe('public review moderation (QA-8 P2-3)', () => {
  it('finds phone numbers and emails in review text', async () => {
    const { reviewTextHasContactDetails: has } = await import('../src');
    for (const t of [
      'Call me on 9800000000',
      'Call me on +91 98000 00000 any time',
      'ring 98000-00000',
      'landline 080 2345 6789',
      'mail asha.k@example.com',
      'asha at example dot com is not caught but asha (at) example (dot) com is',
      'नंबर ९८०००००००० पर कॉल करें',
    ]) {
      expect(has(t), t).toBe(true);
    }
    for (const t of [
      'Butter chicken was rich and the naan stayed soft.',
      'Paid ₹1,200 for 4 people, table 12, on 22.10.2026',
      'Visited 2026-10-22 20:00 with 6 friends',
      '',
      null,
    ]) {
      expect(has(t), String(t)).toBe(false);
    }
  });

  it('refuses names that read as the business', async () => {
    const { reviewNameImpersonates: imp } = await import('../src');
    expect(imp('Spice Route Official', 'Spice Route')).toBe(true);
    expect(imp('spice-route', 'Spice Route')).toBe(true);
    expect(imp('SpiceRoute fan', 'Spice Route')).toBe(true);
    expect(imp('The Owner', 'Bean There')).toBe(true);
    expect(imp('Management', 'Bean There')).toBe(true);
    expect(imp('Asha K.', 'Spice Route')).toBe(false);
    expect(imp('Teagan', 'Tea')).toBe(false);
    expect(imp('Ownership fan', 'Bean There')).toBe(false);
    expect(imp('Asha', '')).toBe(false);
  });

  it('publicReviewerName hides an impersonating name when given the business', async () => {
    const { publicReviewerName } = await import('../src');
    expect(publicReviewerName('Spice Route Official', 'Spice Route')).toBeNull();
    expect(publicReviewerName('Asha K.', 'Spice Route')).toBe('Asha K.');
  });
});
