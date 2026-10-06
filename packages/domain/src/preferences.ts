/**
 * Account display preferences (BE-36, PRD 01 `AUTH-FR-24`), stored per user in
 * `User.preferences` next to the notification toggles. The API validates
 * against these lists; the web app offers them.
 */
import { LAUNCH_CONFIG } from './launch-config';

/** How dates render in the account's UI. */
export const USER_DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'] as const;
export type UserDateFormat = (typeof USER_DATE_FORMATS)[number];

/** 12-hour (`2:30 pm`) or 24-hour (`14:30`) clock. */
export const USER_TIME_FORMATS = ['12h', '24h'] as const;
export type UserTimeFormat = (typeof USER_TIME_FORMATS)[number];

/** Values a user gets before they save anything. */
export const DEFAULT_USER_DISPLAY_PREFERENCES = {
  /** BCP 47 tag. */
  language: LAUNCH_CONFIG.defaultLocale,
  /** IANA zone. */
  timezone: LAUNCH_CONFIG.defaultTimezone,
  dateFormat: 'DD/MM/YYYY' as UserDateFormat,
  timeFormat: '12h' as UserTimeFormat,
  /** Business opened after sign-in; null = the business list. */
  defaultBusinessId: null as string | null,
} as const;
