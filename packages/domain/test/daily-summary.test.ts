import { describe, expect, it } from 'vitest';
import {
  DAILY_SUMMARY_RECIPIENT_CAPS,
  DAILY_SUMMARY_SECTIONS,
  FEATURE_TIERS,
  USER_ROLES,
  canReceiveDailySummary,
  dailySummarySettingsOf,
  featureGranted,
  getFeatureBySlug,
  isDailySummarySendAt,
  isWhatsappStopKeyword,
  SETTINGS_SECTIONS,
} from '../src';

describe('daily summary (restroiq-gaps-brief §1)', () => {
  it('never lets STAFF receive money figures; MANAGER+ and ACCOUNTANT may', () => {
    expect(canReceiveDailySummary(USER_ROLES.STAFF)).toBe(false);
    expect(canReceiveDailySummary(null)).toBe(false);
    expect(canReceiveDailySummary('viewer')).toBe(false);
    for (const r of [
      USER_ROLES.MANAGER,
      USER_ROLES.ACCOUNTANT,
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.FRANCHISE_OWNER,
    ]) {
      expect(canReceiveDailySummary(r)).toBe(true);
    }
  });

  it('gates WhatsApp at STARTER and email at FREE, both plan-only', () => {
    expect(getFeatureBySlug('daily-summary')).toMatchObject({ minimumTier: 'STARTER', planOnly: true });
    expect(getFeatureBySlug('daily-summary-email')).toMatchObject({ minimumTier: 'FREE', planOnly: true });
    expect(featureGranted('FREE', 'daily-summary')).toBe(false);
    expect(featureGranted('STARTER', 'daily-summary')).toBe(true);
    expect(featureGranted('FREE', 'daily-summary-email')).toBe(true);
  });

  it('has a recipient cap for every tier (D-WA-2: 2/5/10)', () => {
    for (const t of FEATURE_TIERS) expect(DAILY_SUMMARY_RECIPIENT_CAPS[t]).toBeGreaterThan(0);
    expect(DAILY_SUMMARY_RECIPIENT_CAPS.STARTER).toBe(2);
    expect(DAILY_SUMMARY_RECIPIENT_CAPS.GROWTH).toBe(5);
    expect(DAILY_SUMMARY_RECIPIENT_CAPS.PRO).toBe(10);
  });

  it('reads settings leniently with the D-WA-5 defaults', () => {
    expect(dailySummarySettingsOf(null)).toEqual({
      enabled: false,
      sendAt: '09:00',
      sections: [...DAILY_SUMMARY_SECTIONS],
    });
    expect(
      dailySummarySettingsOf({
        notifications: {
          dailySummary: { enabled: true, sendAt: '07:10', sections: ['cash', 'bogus', 'sales'] },
        },
      }),
    ).toEqual({ enabled: true, sendAt: '09:00', sections: ['sales', 'cash'] });
    expect(isDailySummarySendAt('23:45')).toBe(true);
    expect(isDailySummarySendAt('24:00')).toBe(false);
    expect(isDailySummarySendAt('09:05')).toBe(false);
  });

  it('versions its own settings section', () => {
    expect(SETTINGS_SECTIONS).toContain('notifications');
  });

  it('recognises STOP and UNSUBSCRIBE only', () => {
    expect(isWhatsappStopKeyword(' stop ')).toBe(true);
    expect(isWhatsappStopKeyword('Stop.')).toBe(true);
    expect(isWhatsappStopKeyword('UNSUBSCRIBE')).toBe(true);
    expect(isWhatsappStopKeyword('stop sending the bill')).toBe(false);
    expect(isWhatsappStopKeyword(undefined)).toBe(false);
  });
});
