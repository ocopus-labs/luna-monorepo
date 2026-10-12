import {
  deviceTimeZone,
  formatUserDate,
  formatUserDateTime,
  timeZoneLabel,
  type UserDateStyle,
} from '@ocopus/client-core';
import { DEFAULT_USER_DISPLAY_PREFERENCES } from '@ocopus/domain/browser';

/**
 * How the account area writes dates and times: the user's saved time zone
 * and formats (BE-36, AUTH-FR-24) once they load, the device's zone before
 * that. The account area has no business, so no business zone applies.
 */
const style = $state<{ value: UserDateStyle }>({
  value: {
    timeZone:
      typeof window === 'undefined' ? DEFAULT_USER_DISPLAY_PREFERENCES.timezone : deviceTimeZone(),
    dateFormat: DEFAULT_USER_DISPLAY_PREFERENCES.dateFormat,
    timeFormat: DEFAULT_USER_DISPLAY_PREFERENCES.timeFormat,
  },
});

export function setAccountDateStyle(next: UserDateStyle): void {
  style.value = next;
}

export function accountDateStyle(): UserDateStyle {
  return style.value;
}

export function accountDate(value: string | Date): string {
  return formatUserDate(value, style.value);
}

export function accountDateTime(value: string | Date): string {
  return formatUserDateTime(value, style.value);
}

export function accountZoneLabel(): string {
  return timeZoneLabel(style.value.timeZone);
}
