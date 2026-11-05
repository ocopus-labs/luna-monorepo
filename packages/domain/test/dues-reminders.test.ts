import { describe, expect, it } from 'vitest';
import {
  DUES_REMINDER_DEFAULTS,
  USER_ROLES,
  canManageDuesReminders,
  canSendDuesReminders,
  duesReminderSettingsOf,
  duesReminderWeekKey,
  guestSmsTemplateFor,
  isDuesReminderTime,
  isQuietHour,
} from '../src';

/**
 * RX-69 dues reminders, the pure rules the API enforces:
 * - the settings reader is lenient (anything malformed is the default, the
 *   schedule stays off unless `enabled === true`);
 * - quiet hours are `[start, end)` and may wrap midnight;
 * - the ISO week key is the scheduled reminder's idempotency key, so it must
 *   be right across year boundaries;
 * - STAFF never sends, ACCOUNTANT sends but never changes the schedule;
 * - a Hindi/Marathi text needs its own DLT id, else English on the base id.
 */

const at = (hh: number, mm = 0) => hh * 60 + mm;

describe('duesReminderSettingsOf (lenient reader)', () => {
  it('gives the defaults (schedule off) for null, junk and an empty object', () => {
    for (const raw of [null, undefined, {}, 'nope', 42, []]) {
      expect(duesReminderSettingsOf(raw)).toEqual(DUES_REMINDER_DEFAULTS);
    }
    expect(DUES_REMINDER_DEFAULTS.enabled).toBe(false);
  });

  it('turns the schedule on only for an exact true', () => {
    expect(duesReminderSettingsOf({ enabled: true }).enabled).toBe(true);
    for (const v of ['true', 1, 'on', {}]) {
      expect(duesReminderSettingsOf({ enabled: v }).enabled).toBe(false);
    }
  });

  it('keeps in-range whole numbers and falls back for anything else', () => {
    const ok = duesReminderSettingsOf({ overdueDays: 30, linkDays: 60 });
    expect(ok.overdueDays).toBe(30);
    expect(ok.linkDays).toBe(60);
    expect(duesReminderSettingsOf({ overdueDays: 1, linkDays: 1 })).toMatchObject({
      overdueDays: 1,
      linkDays: 1,
    });
    expect(duesReminderSettingsOf({ overdueDays: 365 }).overdueDays).toBe(365);
    for (const bad of [0, 366, 7.5, '10', -1, NaN]) {
      expect(duesReminderSettingsOf({ overdueDays: bad }).overdueDays).toBe(7);
    }
    for (const bad of [0, 61, 2.5, '14']) {
      expect(duesReminderSettingsOf({ linkDays: bad }).linkDays).toBe(14);
    }
  });

  it('accepts HH:mm quiet hours only', () => {
    const s = duesReminderSettingsOf({ quietStart: '22:30', quietEnd: '07:15' });
    expect(s.quietStart).toBe('22:30');
    expect(s.quietEnd).toBe('07:15');
    for (const bad of ['24:00', '9:00', '21:60', '2100', '', null]) {
      expect(isDuesReminderTime(bad)).toBe(false);
      expect(duesReminderSettingsOf({ quietStart: bad }).quietStart).toBe('21:00');
    }
    expect(isDuesReminderTime('00:00')).toBe(true);
    expect(isDuesReminderTime('23:59')).toBe(true);
  });

  it('keeps only known channels, in canonical order, and an explicit empty list stays empty', () => {
    expect(duesReminderSettingsOf({ channels: ['whatsapp', 'bogus', 'email'] }).channels).toEqual([
      'email',
      'whatsapp',
    ]);
    expect(duesReminderSettingsOf({ channels: [] }).channels).toEqual([]);
    expect(duesReminderSettingsOf({ channels: 'sms' }).channels).toEqual(['email']);
  });

  it('never shares the defaults array with a result (mutation-safe)', () => {
    const s = duesReminderSettingsOf(null);
    s.channels.push('sms');
    expect(DUES_REMINDER_DEFAULTS.channels).toEqual(['email']);
  });
});

describe('isQuietHour', () => {
  it('wraps midnight: 21:00–09:00 is quiet at 22:30 and 03:00, not at 09:00 or 20:59', () => {
    expect(isQuietHour(at(22, 30), '21:00', '09:00')).toBe(true);
    expect(isQuietHour(at(3), '21:00', '09:00')).toBe(true);
    expect(isQuietHour(at(21), '21:00', '09:00')).toBe(true); // start is inclusive
    expect(isQuietHour(at(8, 59), '21:00', '09:00')).toBe(true);
    expect(isQuietHour(at(9), '21:00', '09:00')).toBe(false); // end is exclusive
    expect(isQuietHour(at(20, 59), '21:00', '09:00')).toBe(false);
    expect(isQuietHour(at(12), '21:00', '09:00')).toBe(false);
  });

  it('a same-day window 13:00–14:00', () => {
    expect(isQuietHour(at(12, 59), '13:00', '14:00')).toBe(false);
    expect(isQuietHour(at(13), '13:00', '14:00')).toBe(true);
    expect(isQuietHour(at(13, 59), '13:00', '14:00')).toBe(true);
    expect(isQuietHour(at(14), '13:00', '14:00')).toBe(false);
  });

  it('start == end means no quiet hours at all', () => {
    for (const m of [0, at(9), at(23, 59)]) expect(isQuietHour(m, '09:00', '09:00')).toBe(false);
  });
});

describe('duesReminderWeekKey (ISO 8601 week)', () => {
  it('mid-year: Thu 5 Nov 2026 is 2026-W45, Mon and Sun of the same week agree', () => {
    expect(duesReminderWeekKey('2026-11-05')).toBe('2026-W45');
    expect(duesReminderWeekKey('2026-11-02')).toBe('2026-W45');
    expect(duesReminderWeekKey('2026-11-08')).toBe('2026-W45');
    expect(duesReminderWeekKey('2026-11-09')).toBe('2026-W46');
  });

  it('year boundaries belong to the ISO year of the week Thursday', () => {
    expect(duesReminderWeekKey('2021-01-03')).toBe('2020-W53'); // a Sunday
    expect(duesReminderWeekKey('2021-01-04')).toBe('2021-W01');
    expect(duesReminderWeekKey('2024-12-30')).toBe('2025-W01'); // Monday
    expect(duesReminderWeekKey('2026-12-31')).toBe('2026-W53'); // 2026 starts on a Thursday
    expect(duesReminderWeekKey('2027-01-03')).toBe('2026-W53');
    expect(duesReminderWeekKey('2025-12-29')).toBe('2026-W01');
  });

  it('zero-pads single-digit weeks', () => {
    expect(duesReminderWeekKey('2026-01-07')).toBe('2026-W02');
  });
});

describe('dues reminder roles', () => {
  it('send by hand: MANAGER+ and ACCOUNTANT, never STAFF or nobody', () => {
    expect(canSendDuesReminders(USER_ROLES.SUPER_ADMIN)).toBe(true);
    expect(canSendDuesReminders(USER_ROLES.FRANCHISE_OWNER)).toBe(true);
    expect(canSendDuesReminders(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canSendDuesReminders(USER_ROLES.MANAGER)).toBe(true);
    expect(canSendDuesReminders(USER_ROLES.ACCOUNTANT)).toBe(true);
    expect(canSendDuesReminders(USER_ROLES.STAFF)).toBe(false);
    expect(canSendDuesReminders(null)).toBe(false);
    expect(canSendDuesReminders(undefined)).toBe(false);
    expect(canSendDuesReminders('')).toBe(false);
  });

  it('change the schedule: MANAGER and above only (not ACCOUNTANT, not STAFF)', () => {
    expect(canManageDuesReminders(USER_ROLES.MANAGER)).toBe(true);
    expect(canManageDuesReminders(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canManageDuesReminders(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canManageDuesReminders(USER_ROLES.STAFF)).toBe(false);
    expect(canManageDuesReminders(null)).toBe(false);
  });
});

describe('guestSmsTemplateFor (one DLT id per language)', () => {
  const ON = { DUES_SMS_ENABLE: 'on', SMS_DLT_TEMPLATE_DUES_REMINDER: '1107000000000000069' };

  it('is null with the flag off, or on without a registered id', () => {
    expect(guestSmsTemplateFor('dues_reminder', 'en', {})).toBeNull();
    expect(
      guestSmsTemplateFor('dues_reminder', 'en', { SMS_DLT_TEMPLATE_DUES_REMINDER: '1107' }),
    ).toBeNull();
    expect(guestSmsTemplateFor('dues_reminder', 'en', { DUES_SMS_ENABLE: 'on' })).toBeNull();
    expect(
      guestSmsTemplateFor('dues_reminder', 'hi', {
        DUES_SMS_ENABLE: 'off',
        SMS_DLT_TEMPLATE_DUES_REMINDER: '1',
        SMS_DLT_TEMPLATE_DUES_REMINDER_HI: '2',
      }),
    ).toBeNull();
  });

  it('English on the base id', () => {
    expect(guestSmsTemplateFor('dues_reminder', 'en', ON)).toEqual({
      id: '1107000000000000069',
      locale: 'en',
    });
  });

  it('Hindi on its own id when registered, else English text on the base id', () => {
    expect(
      guestSmsTemplateFor('dues_reminder', 'hi', {
        ...ON,
        SMS_DLT_TEMPLATE_DUES_REMINDER_HI: ' 1107000000000000070 ',
      }),
    ).toEqual({ id: '1107000000000000070', locale: 'hi' });
    expect(guestSmsTemplateFor('dues_reminder', 'hi', ON)).toEqual({
      id: '1107000000000000069',
      locale: 'en',
    });
    // A Marathi id doesn't answer for Hindi.
    expect(
      guestSmsTemplateFor('dues_reminder', 'hi', { ...ON, SMS_DLT_TEMPLATE_DUES_REMINDER_MR: '3' }),
    ).toEqual({ id: '1107000000000000069', locale: 'en' });
    // A blank local id is no id.
    expect(
      guestSmsTemplateFor('dues_reminder', 'mr', { ...ON, SMS_DLT_TEMPLATE_DUES_REMINDER_MR: '  ' }),
    ).toEqual({ id: '1107000000000000069', locale: 'en' });
  });
});
