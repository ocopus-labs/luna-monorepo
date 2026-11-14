import { verticalOf } from './verticals';

/**
 * CQ-16: the FSSAI licence or registration number on food bills.
 *
 * FSSAI's order of 8 June 2021 makes the 14-digit licence or registration
 * number mandatory on every receipt, invoice, cash memo and bill a food
 * business issues, from 1 October 2021. It is kept in
 * `Business.businessInfo.fssaiNumber` (Settings › General, owners) and printed
 * as "FSSAI Lic. No. …" on the bills of food businesses only (the restaurant
 * vertical: restaurant, cafe, bar, food truck). A salon or a shop never shows
 * it, even when one is stored.
 *
 * It is a launch essential for food businesses, never a block on selling.
 */

/** Digits in an FSSAI licence or registration number. */
export const FSSAI_NUMBER_LENGTH = 14;

/** The stored shape: exactly 14 digits. */
export const FSSAI_NUMBER_PATTERN = /^\d{14}$/;

/** The printed label, before the number. */
export const FSSAI_LABEL = 'FSSAI Lic. No.';

/**
 * The number as stored: spaces and dashes a pasted licence carries removed,
 * then exactly 14 digits; null when it isn't one.
 */
export function normalizeFssaiNumber(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const compact = input.replace(/[\s-]/g, '');
  return FSSAI_NUMBER_PATTERN.test(compact) ? compact : null;
}

/** A valid FSSAI number as entered (spaces and dashes allowed). */
export function isValidFssaiNumber(input: unknown): boolean {
  return normalizeFssaiNumber(input) !== null;
}

/** `businessInfo.fssaiNumber` read leniently: a valid number or null. */
export function fssaiNumberOf(businessInfo: unknown): string | null {
  const v = (businessInfo as { fssaiNumber?: unknown } | null | undefined)
    ?.fssaiNumber;
  return normalizeFssaiNumber(v);
}

/** Bills of this business type carry the FSSAI number (food businesses). */
export function printsFssai(type: string | null | undefined): boolean {
  return verticalOf(type) === 'restaurant';
}

/**
 * The FSSAI number a bill of this business prints, or null: a food business
 * with a valid number saved.
 */
export function billFssaiNumber(business: {
  type?: string | null;
  businessInfo?: unknown;
}): string | null {
  return printsFssai(business.type) ? fssaiNumberOf(business.businessInfo) : null;
}

/** The printed line: `FSSAI Lic. No. 12345678901234`. */
export function fssaiLine(number: string): string {
  return `${FSSAI_LABEL} ${number}`;
}
