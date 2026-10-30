import type {
  BulletRow,
  GaugeBand,
  RadarAxis,
  RadarSeries,
  RadialBarItem,
} from '@ocopus/ui/charts';
import { rs } from './parts-samples';

/**
 * Sample data for the gallery's radial and KPI family (VIZ-3), adapted from
 * *Charts/Radial and KPI*: a four-outlet chain against October's targets.
 */

export const BANDS: GaugeBand[] = [
  { to: 30_000, tone: 'destructive', label: 'Behind' },
  { to: 45_000, tone: 'warning', label: 'Close' },
  { to: 60_000, tone: 'primary', label: 'On track' },
];

type Outlet = [id: string, label: string, value: number, target: number];
const OUTLET_ROWS: Outlet[] = [
  ['and', 'Andheri', 4_82_000, 4_50_000],
  ['ban', 'Bandra', 3_64_000, 4_20_000],
  ['pow', 'Powai', 2_10_000, 3_20_000],
  ['thn', 'Thane West food court', 2_96_500, 3_00_000],
];

export const RINGS: RadialBarItem[] = OUTLET_ROWS.map(([id, label, value, target]) => ({
  id,
  label,
  value,
  target,
  display: rs(value),
  targetDisplay: rs(target),
}));

/** Bands at roughly 65 %, 88 % and 120 % of each outlet's target. */
export const OUTLETS: BulletRow[] = RINGS.map((r) => ({
  ...r,
  bands: [0.65, 0.88, 1.2].map((k) => Math.round((r.target * k) / 10_000) * 10_000),
}));

export const AXES: RadarAxis[] = [
  { key: 'sales', label: 'Sales per cover' },
  { key: 'rating', label: 'Guest rating', max: 5 },
  { key: 'repeat', label: 'Repeat guests', max: 100 },
  { key: 'speed', label: 'Ticket time (lower is better)', max: 30, invert: true },
  { key: 'waste', label: 'Food waste (lower is better)', max: 10, invert: true },
  { key: 'online', label: 'Online share', max: 100 },
];

type Profile = [
  sales: number,
  rating: number,
  repeat: number,
  speed: number,
  waste: number,
  online: number,
];
const profile = (
  key: string,
  label: string,
  tone: RadarSeries['tone'],
  p: Profile,
): RadarSeries => {
  const [sales, rating, repeat, speed, waste, online] = p;
  return {
    key,
    label,
    tone,
    values: { sales, rating, repeat, speed, waste, online },
    display: {
      sales: rs(sales),
      rating: String(rating),
      repeat: `${repeat}%`,
      speed: `${speed} min`,
      waste: `${waste}%`,
      online: `${online}%`,
    },
  };
};
export const PROFILES: RadarSeries[] = [
  profile('and', 'Andheri', 1, [612, 4.6, 41, 11, 3.2, 34]),
  profile('avg', 'Chain average', 8, [540, 4.2, 33, 15, 4.8, 28]),
];
