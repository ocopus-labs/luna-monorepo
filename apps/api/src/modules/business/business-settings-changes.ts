import { BadRequestException } from '@nestjs/common';
import { normaliseBusinessHoursInput } from 'src/lib/common/utils/business-hours.util';
import {
  BUSINESS_SETTINGS_FIELD_SECTIONS,
  LABEL_SETTINGS_LIMITS,
  type BusinessSettingsField,
  type SettingsSection,
} from '@ocopus/domain';

/** Object keys a plain-record read would trip over (`chart[k] = v`). */
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A size chart's entries, or null when it isn't a plain record. */
function sizeChartEntries(chart: unknown): [string, unknown][] | null {
  if (!chart || typeof chart !== 'object' || Array.isArray(chart)) return null;
  return Object.entries(chart as Record<string, unknown>);
}

/** A size name: non-blank, within the limit, not a reserved object key. */
function isValidSizeKey(key: string): boolean {
  return (
    key.trim() !== '' &&
    key.length <= LABEL_SETTINGS_LIMITS.sizeKey &&
    !RESERVED_KEYS.has(key)
  );
}

/** A measurement: a non-blank string within the limit. */
function isValidSizeValue(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= LABEL_SETTINGS_LIMITS.sizeValue
  );
}

/** RX-14: `labels.sizeChart` is `{ size: measurement }` within the limits. */
function assertSizeChart(chart: unknown): void {
  const L = LABEL_SETTINGS_LIMITS;
  const entries = sizeChartEntries(chart);
  const ok =
    entries !== null &&
    entries.length <= L.sizeChartEntries &&
    entries.every(([k, v]) => isValidSizeKey(k) && isValidSizeValue(v));
  if (!ok) {
    throw new BadRequestException({
      code: 'LABEL_SIZE_CHART_INVALID',
      message: `The size chart takes up to ${L.sizeChartEntries} sizes, each with a measurement of up to ${L.sizeValue} characters.`,
    });
  }
}

/** The 400 message for each refused week. */
const HOURS_INVALID_MESSAGES: Record<string, (day: string | null) => string> = {
  same_open_close: (day) => `${day}: opening and closing times are the same.`,
  invalid_time: (day) => `${day}: enter both times as HH:MM (24-hour).`,
  unknown_day: (day) => `"${day}" is not a day of the week.`,
};

function hoursInvalidMessage(checked: {
  day: string | null;
  reason: string;
}): string {
  const message = Object.hasOwn(HOURS_INVALID_MESSAGES, checked.reason)
    ? HOURS_INVALID_MESSAGES[checked.reason]
    : undefined;
  return message
    ? message(checked.day)
    : 'Business hours must be an object keyed by weekday.';
}

/** Checks `businessHours` and rewrites it with `Monday`…`Sunday` keys. */
function normaliseHoursChange(changes: Record<string, unknown>): void {
  const result = normaliseBusinessHoursInput(changes.businessHours);
  if (result.ok === false) {
    const checked = result as { day: string | null; reason: string };
    throw new BadRequestException({
      code: 'BUSINESS_HOURS_INVALID',
      message: hoursInvalidMessage(checked),
      details: { day: checked.day, reason: checked.reason },
    });
  }
  changes.businessHours = (result as { hours: unknown }).hours;
}

/** The settings sections a change set touches (undefined keys don't count). */
function touchedSections(changes: Record<string, unknown>): SettingsSection[] {
  const sections = (Object.keys(changes) as BusinessSettingsField[])
    .filter(
      (k) => k in BUSINESS_SETTINGS_FIELD_SECTIONS && changes[k] !== undefined,
    )
    .map((k) => BUSINESS_SETTINGS_FIELD_SECTIONS[k] as SettingsSection);
  return [...new Set(sections)];
}

/**
 * Check a settings change set and return the sections it touches (BE-SET-02,
 * -06). Hours are an open record on the DTOs, so they are checked here (a
 * malformed week is a coded 400) and rewritten with `Monday`…`Sunday` keys.
 * Mutates `changes.businessHours` in place.
 */
export function prepareSettingsChanges(
  changes: Record<string, unknown>,
): SettingsSection[] {
  if (changes.businessHours !== undefined) normaliseHoursChange(changes);
  // RX-14: the size chart is an open record on the DTO, checked here.
  const labels = changes.labels as { sizeChart?: unknown } | undefined;
  if (labels?.sizeChart !== undefined) assertSizeChart(labels.sizeChart);
  return touchedSections(changes);
}
