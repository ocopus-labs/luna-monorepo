import type { BrandSummary, BusinessSummary } from '@ocopus/client-core';

/**
 * QA DSH-7: where the web app opens after sign-in. A manager or cashier who
 * works at exactly one business (and owns none, and has no brand HQ) goes
 * straight to it: the account's Businesses list would only be one extra
 * click. Owners, people with several businesses or a brand keep the list
 * (it is where they start a business, resume a setup or open HQ).
 *
 * `null` = the Businesses list.
 */
export function singleBusinessLanding(
  businesses: readonly BusinessSummary[] | null,
  brands: readonly BrandSummary[] | null,
  userId: string,
): BusinessSummary | null {
  if (!businesses || businesses.length !== 1) return null;
  if (brands === null || brands.length > 0) return null;
  const [only] = businesses;
  if (!only || only.status !== 'active') return null;
  // No `ownerId` (an older payload) is treated as maybe-owned: keep the list.
  if (!only.ownerId || only.ownerId === userId) return null;
  return only;
}
