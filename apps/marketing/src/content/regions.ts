import type { RegionCode } from './claims';

/**
 * Where the product is offered (landing v3 §3, D3). One source for the /abroad
 * page, the footer region line and, later, per-country pricing and the
 * hreflang routing. Status words only, never dates.
 *
 * A country is `available` only once its country pack ships, i.e. it is in
 * `LAUNCH_CONFIG.launchCountries` (test/claims.test.ts). Until then it is
 * `preparing` (work started) or `planned`.
 */
export type RegionStatus = 'available' | 'preparing' | 'planned';

export interface Region {
  readonly code: RegionCode;
  readonly name: string;
  readonly status: RegionStatus;
}

export const REGIONS: readonly Region[] = [
  { code: 'IN', name: 'India', status: 'available' },
  { code: 'AE', name: 'United Arab Emirates', status: 'preparing' },
  { code: 'GB', name: 'United Kingdom', status: 'planned' },
  { code: 'SG', name: 'Singapore', status: 'planned' },
  { code: 'MY', name: 'Malaysia', status: 'planned' },
  { code: 'SA', name: 'Saudi Arabia', status: 'planned' },
];

/**
 * Other names copy might use for a country outside India. Country names may
 * appear only on /abroad and in the legal pages (test/claims.test.ts).
 */
export const COUNTRY_ALIASES: readonly string[] = ['UAE', 'Dubai', 'Abu Dhabi', 'UK', 'Britain', 'KSA', 'United States', 'USA'];
