/**
 * Literal data for the VIZ-6 map stories (callers pass preformatted
 * strings). Places are cities and outlets, never a person's address.
 */
import { cellMoneyText, moneyText } from '../page/format';
import type { GeoDatum } from './options/choropleth';
import type { MapFlow, MapPlace, MapPlaceKind } from './options/flow-map';
import type { MapGroup, MapPoint } from './options/point-map';

const full = (v: number, c = 'INR') => cellMoneyText(v, c)?.short ?? '';
const compact = (v: number, c = 'INR') => moneyText(v, c)?.short ?? '';
const row = (place: string, value: number | null): GeoDatum =>
  value === null
    ? { place, value, display: '—' }
    : { place, value, display: full(value), short: compact(value) };

/** Net sales by state this month, a 40-outlet chain (the small UTs included). */
export const SALES_BY_STATE: GeoDatum[] = [
  row('IN-MH', 4_820_000),
  row('IN-KA', 3_110_000),
  row('IN-DL', 2_640_000),
  row('IN-TN', 2_150_000),
  row('IN-GJ', 1_720_000),
  row('IN-TS', 1_460_000),
  row('IN-WB', 980_000),
  row('IN-UP', 910_000),
  row('IN-HR', 870_000),
  row('IN-KL', 640_000),
  row('IN-RJ', 520_000),
  row('IN-GA', 480_000),
  row('IN-CH', 410_000),
  row('IN-PY', 260_000),
  row('IN-DH', 120_000),
  row('IN-AS', 95_000),
  row('IN-LD', 18_000),
];

/** Every state with a row, every figure zero (a new chain's first morning). */
export const ALL_ZERO: GeoDatum[] = ['IN-MH', 'IN-KA', 'IN-DL', 'IN-GA', 'IN-CH', 'IN-PY'].map(
  (p) => row(p, 0),
);

/** One state only. */
export const ONE_STATE: GeoDatum[] = [row('IN-KA', 1_240_000)];

/** Old codes and spellings (all placed), and three places no map has. */
export const SPELLINGS: GeoDatum[] = [
  row('Orissa', 410_000),
  row('Pondicherry', 220_000),
  row('IN-TG', 1_300_000),
  row('IN-UT', 300_000),
  row('J&K', 150_000),
  row('Daman and Diu', 90_000),
  row('NCT of Delhi', 2_100_000),
  row('Tamil Nādu', 1_800_000),
  row('Bombay Presidency', 500_000),
  row('Atlantis', 10_000),
  row('Online', 760_000),
];

/** Customers by district in Maharashtra (LGD codes and names). */
export const MH_DISTRICTS: GeoDatum[] = [
  { place: '482', value: 3820, display: '3,820 customers', short: '3,820' },
  { place: 'Sub Urban Mumbai', value: 6150, display: '6,150 customers', short: '6,150' },
  { place: 'Thane', value: 2940, display: '2,940 customers', short: '2,940' },
  { place: 'Pune', value: 4410, display: '4,410 customers', short: '4,410' },
  { place: 'Nagpur', value: 1210, display: '1,210 customers', short: '1,210' },
  { place: 'Nashik', value: 980, display: '980 customers', short: '980' },
  { place: 'Aurangabad, Maharashtra', value: 640, display: '640 customers', short: '640' },
  { place: 'Kolhapur', value: 420, display: '420 customers', short: '420' },
  { place: 'Raigad', value: 610, display: '610 customers', short: '610' },
  { place: 'Palghar', value: 330, display: '330 customers', short: '330' },
];

/** Export orders by country, a Dubai-based brand (AED). */
export const EXPORTS_AED: GeoDatum[] = (
  [
    ['AE', 1_840_000],
    ['SA', 920_000],
    ['IN', 610_000],
    ['GB', 480_000],
    ['US', 450_000],
    ['QA', 390_000],
    ['OM', 260_000],
    ['KW', 210_000],
    ['BH', 140_000],
    ['SG', 120_000],
    ['DE', 90_000],
    ['AU', 60_000],
    ['MV', 30_000],
  ] as const
).map(([place, v]) => ({ place, value: v, display: full(v, 'AED'), short: compact(v, 'AED') }));

/** Growth against last year by state, %, around a real midpoint of 0. */
export const GROWTH: GeoDatum[] = (
  [
    ['IN-MH', 12],
    ['IN-KA', 18],
    ['IN-DL', -6],
    ['IN-TN', 4],
    ['IN-GJ', -11],
    ['IN-TS', 22],
    ['IN-WB', -3],
    ['IN-UP', 9],
    ['IN-KL', 0],
    ['IN-RJ', -15],
    ['IN-CH', 7],
    ['IN-PY', -2],
  ] as const
).map(([place, v]) => ({
  place,
  value: v,
  display: `${v > 0 ? '+' : ''}${v}%`,
}));

// ---------------------------------------------------------------- points

type PointRow = readonly [
  id: string,
  label: string,
  lat: number,
  lon: number,
  value: number,
  group: string,
];
const pt = ([id, label, lat, lon, value, group]: PointRow): MapPoint => ({
  id,
  label,
  lat,
  lon,
  value,
  display: full(value),
  group,
});

export const OUTLET_GROUPS: MapGroup[] = [
  { key: 'own', label: 'Company-owned', tone: 3 },
  { key: 'fr', label: 'Franchise', tone: 4 },
];

/** Outlets by sales this month: Mumbai and Delhi NCR crowd into clusters at this size. */
export const OUTLETS: MapPoint[] = (
  [
    ['o1', 'Andheri', 19.12, 72.85, 1_420_000, 'own'],
    ['o2', 'Bandra', 19.06, 72.84, 1_180_000, 'own'],
    ['o3', 'Lower Parel', 18.99, 72.83, 980_000, 'own'],
    ['o4', 'Thane', 19.22, 72.98, 640_000, 'fr'],
    ['o5', 'Pune', 18.52, 73.86, 1_050_000, 'own'],
    ['o6', 'Connaught Place', 28.63, 77.22, 1_310_000, 'own'],
    ['o7', 'Gurugram', 28.46, 77.03, 870_000, 'fr'],
    ['o8', 'Noida', 28.54, 77.39, 560_000, 'fr'],
    ['o9', 'Bengaluru', 12.97, 77.59, 1_610_000, 'own'],
    ['o10', 'Chennai', 13.08, 80.27, 1_120_000, 'own'],
    ['o11', 'Hyderabad', 17.39, 78.49, 990_000, 'own'],
    ['o12', 'Kolkata', 22.57, 88.36, 720_000, 'fr'],
    ['o13', 'Ahmedabad', 23.02, 72.57, 690_000, 'fr'],
    ['o14', 'Jaipur', 26.91, 75.79, 410_000, 'fr'],
    ['o15', 'Kochi', 9.93, 76.27, 380_000, 'own'],
    ['o16', 'Panaji', 15.49, 73.83, 350_000, 'fr'],
    ['o17', 'Chandigarh', 30.73, 76.78, 330_000, 'fr'],
    ['o18', 'Guwahati', 26.14, 91.74, 180_000, 'fr'],
  ] as const satisfies readonly PointRow[]
).map(pt);

/** Customers by city (counts, aggregate only), with one row without a location and one abroad. */
export const CUSTOMERS: MapPoint[] = [
  ...(
    [
      ['c1', 'Pune', 18.52, 73.86, 8420],
      ['c2', 'Mumbai', 19.08, 72.88, 12_300],
      ['c3', 'Nagpur', 21.15, 79.09, 2140],
      ['c4', 'Nashik', 20.0, 73.79, 1610],
      ['c5', 'Indore', 22.72, 75.86, 980],
      ['c6', 'Goa', 15.5, 73.83, 760],
      ['c7', 'Surat', 21.17, 72.83, 640],
      ['c8', 'Hyderabad', 17.39, 78.49, 520],
    ] as const
  ).map(([id, label, lat, lon, v]) => ({
    id,
    label,
    lat,
    lon,
    value: v,
    display: `${v.toLocaleString('en-IN')} customers`,
  })),
  {
    id: 'c9',
    label: 'Unknown city',
    lat: Number.NaN,
    lon: 0,
    value: 300,
    display: '300 customers',
  },
  { id: 'c10', label: 'Dubai', lat: 25.2, lon: 55.27, value: 120, display: '120 customers' },
];

// ----------------------------------------------------------------- flows

export const PLACE_KINDS: MapPlaceKind[] = [
  { key: 'dc', label: 'Warehouse', tone: 3, hub: true },
  { key: 'store', label: 'Store', tone: 'muted' },
];

/** A clothing chain's DCs and stores. */
export const STOCK_PLACES: MapPlace[] = [
  { id: 'dc-bhw', label: 'Bhiwandi DC', lat: 19.3, lon: 73.06, kind: 'dc' },
  { id: 'dc-blr', label: 'Hoskote DC', lat: 13.07, lon: 77.8, kind: 'dc' },
  { id: 's-pune', label: 'Pune', lat: 18.52, lon: 73.86, kind: 'store' },
  { id: 's-surat', label: 'Surat', lat: 21.17, lon: 72.83, kind: 'store' },
  { id: 's-ahm', label: 'Ahmedabad', lat: 23.02, lon: 72.57, kind: 'store' },
  { id: 's-ind', label: 'Indore', lat: 22.72, lon: 75.86, kind: 'store' },
  { id: 's-ngp', label: 'Nagpur', lat: 21.15, lon: 79.09, kind: 'store' },
  { id: 's-hyd', label: 'Hyderabad', lat: 17.39, lon: 78.49, kind: 'store' },
  { id: 's-che', label: 'Chennai', lat: 13.08, lon: 80.27, kind: 'store' },
  { id: 's-koc', label: 'Kochi', lat: 9.93, lon: 76.27, kind: 'store' },
  { id: 's-mys', label: 'Mysuru', lat: 12.3, lon: 76.64, kind: 'store' },
  { id: 's-goa', label: 'Panaji', lat: 15.49, lon: 73.83, kind: 'store' },
];

const units = (n: number) => `${n.toLocaleString('en-IN')} pcs`;
const flow = (from: string, to: string, value: number, pending = false): MapFlow => ({
  from,
  to,
  value,
  display: units(value),
  pending,
});

/** Stock transfers this week; two still in transit; three that can't be drawn. */
export const TRANSFERS: MapFlow[] = [
  flow('dc-bhw', 's-pune', 1840),
  flow('dc-bhw', 's-surat', 1220),
  flow('dc-bhw', 's-ahm', 980),
  flow('dc-bhw', 's-ind', 640, true),
  flow('dc-bhw', 's-ngp', 520),
  flow('dc-bhw', 's-goa', 310),
  flow('dc-blr', 's-hyd', 1460),
  flow('dc-blr', 's-che', 1310),
  flow('dc-blr', 's-koc', 760, true),
  flow('dc-blr', 's-mys', 420),
  flow('s-pune', 'dc-bhw', 140),
  flow('dc-bhw', 's-delhi', 900),
  flow('s-goa', 's-goa', 20),
  flow('dc-blr', 's-goa', 0),
];
