import { checkBusinessPin, type PinVerdict } from '@ocopus/domain';

/**
 * MAP-3: the re-geocode report over businesses' (and so outlets': each is
 * its own `businesses` row) stored pins, shared by
 * `scripts/regeocode-businesses.ts`. Pure: rows in, verdicts and files out.
 *
 * What the report holds: slug, status, type, whether it is a brand outlet,
 * city/state/pincode, the pin and the verdict. Never a name, phone, email,
 * owner or street line (the street goes only to the geocoder, on --apply).
 */

/** One `businesses` row as the script reads it. */
export interface PinRow {
  id: string;
  slug: string;
  status: string;
  type: string;
  franchiseId: string | null;
  address: unknown;
  locationSource: string | null;
  /** The row's `updated_at` as read: --apply writes only if it is unchanged. */
  updatedAt: Date;
}

/** Worst first: the order the report lists them in. */
export const VERDICT_ORDER: readonly ReportVerdict[] = [
  'missing',
  'default',
  'outside_india',
  'pincode_mismatch',
  'shared',
  'coarse',
  'ok',
];

/** `shared`: an otherwise fine pin that 3+ businesses have to the 6th decimal (a copied default). */
export type ReportVerdict = PinVerdict | 'shared';
export const SHARED_PIN_MIN = 3;

export interface PinFinding {
  id: string;
  slug: string;
  status: string;
  type: string;
  outlet: boolean;
  verdict: ReportVerdict;
  source: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
  /** The typed street line, kept in memory for --apply; never written to a report. */
  street: string;
  lat: number | null;
  lng: number | null;
  /** Whether --apply would re-pin it, and why not (see `applyVerdict`). */
  apply: ApplyVerdict;
  updatedAt: Date;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The stored pin (`address.coordinates`), or null. */
export function storedPin(
  address: unknown,
): { lat: number; lng: number } | null {
  const c = (
    address as { coordinates?: { lat?: unknown; lng?: unknown } } | null
  )?.coordinates;
  if (!c || c.lat == null || c.lng == null) return null;
  const lat = Number(c.lat);
  const lng = Number(c.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

const pinKey = (p: { lat: number; lng: number }) =>
  `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;

/** Every row with its verdict, worst first, then by slug. */
export function classifyPins(rows: readonly PinRow[]): PinFinding[] {
  const findings = rows.map(toFinding);
  markShared(findings);
  for (const f of findings) f.apply = applyVerdict(f);
  const rank = (v: ReportVerdict) => VERDICT_ORDER.indexOf(v);
  return findings.sort(
    (a, b) => rank(a.verdict) - rank(b.verdict) || a.slug.localeCompare(b.slug),
  );
}

function toFinding(row: PinRow): PinFinding {
  const a = (row.address ?? {}) as Record<string, unknown>;
  const pin = storedPin(row.address);
  const country = text(a.country) || 'IN';
  const pincode = text(a.postalCode);
  const finding: Omit<PinFinding, 'apply'> = {
    id: row.id,
    slug: row.slug,
    status: row.status,
    type: row.type,
    outlet: !!row.franchiseId,
    verdict: checkBusinessPin({ point: pin, country, pincode }),
    source: row.locationSource,
    city: text(a.city),
    state: text(a.state),
    pincode,
    country,
    street: text(a.street),
    lat: pin?.lat ?? null,
    lng: pin?.lng ?? null,
    updatedAt: row.updatedAt,
  };
  return { ...finding, apply: 'ok' };
}

function markShared(findings: PinFinding[]): void {
  const counts = new Map<string, number>();
  const keyOf = (f: PinFinding) =>
    f.lat === null || f.lng === null
      ? null
      : pinKey({ lat: f.lat, lng: f.lng });
  for (const f of findings) {
    const k = keyOf(f);
    if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  for (const f of findings) {
    const k = keyOf(f);
    const shared = k !== null && (counts.get(k) ?? 0) >= SHARED_PIN_MIN;
    if (shared && (f.verdict === 'ok' || f.verdict === 'coarse'))
      f.verdict = 'shared';
  }
}

/** Needs a new pin: anything but `ok`. */
export const needsPin = (f: PinFinding): boolean => f.verdict !== 'ok';

/**
 * Whether `--apply` would re-pin a row:
 * - `yes`;
 * - `ok`: the pin looks right;
 * - `not_active`: closing, closed or suspended (its address doesn't go to
 *   Mapbox for a business that is leaving);
 * - `not_india`: the geocoder is asked for India only;
 * - `person_set`: a `shared` or `coarse` pin a person set (search, GPS or
 *   the map): outlets in one mall share a spot, and a hand-placed pin is
 *   never swapped for a geocode; only a clearly wrong one is;
 * - `no_address`: neither a city nor a PIN to geocode.
 */
export type ApplyVerdict =
  'yes' | 'ok' | 'not_active' | 'not_india' | 'person_set' | 'no_address';

const CLEARLY_WRONG: ReadonlySet<ReportVerdict> = new Set([
  'missing',
  'default',
  'outside_india',
  'pincode_mismatch',
]);
const PERSON_SET = new Set(['search', 'gps', 'pin']);

export function applyVerdict(f: Omit<PinFinding, 'apply'>): ApplyVerdict {
  if (f.verdict === 'ok') return 'ok';
  if (f.status !== 'active') return 'not_active';
  if (f.country.toUpperCase() !== 'IN') return 'not_india';
  const personSet = f.source !== null && PERSON_SET.has(f.source);
  if (personSet && !CLEARLY_WRONG.has(f.verdict)) return 'person_set';
  if (!f.pincode && !f.city) return 'no_address';
  return 'yes';
}

/** The address text the geocoder gets on --apply: the parts only, never a name. */
export function geocodeQuery(f: PinFinding): string | null {
  if (!f.pincode && !f.city) return null;
  return [f.street, f.city, f.state, f.pincode].filter(Boolean).join(', ');
}

const CSV_COLUMNS = [
  'slug',
  'status',
  'type',
  'outlet',
  'verdict',
  'source',
  'city',
  'state',
  'pincode',
  'lat',
  'lng',
  'apply',
] as const;

function csvCell(v: string | number | boolean | null): string {
  const s = v === null ? '' : String(v);
  // A leading = + - @ would be a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function findingsCsv(findings: readonly PinFinding[]): string {
  const lines = [CSV_COLUMNS.join(',')];
  for (const f of findings)
    lines.push(CSV_COLUMNS.map((c) => csvCell(f[c])).join(','));
  return `${lines.join('\n')}\n`;
}

export function verdictCounts(
  findings: readonly PinFinding[],
): Record<ReportVerdict, number> {
  const out = Object.fromEntries(VERDICT_ORDER.map((v) => [v, 0])) as Record<
    ReportVerdict,
    number
  >;
  for (const f of findings) out[f.verdict]++;
  return out;
}

const VERDICT_TEXT: Record<ReportVerdict, string> = {
  missing: 'no pin',
  default: 'on a picker start or an "India" centroid',
  outside_india: 'an Indian address pinned outside India',
  pincode_mismatch: 'outside the states of its PIN code',
  shared: `the same pin as ${SHARED_PIN_MIN - 1}+ other businesses`,
  coarse: 'two decimals or fewer (a city, not a building)',
  ok: 'looks right',
};

/** The markdown summary: counts per verdict, then every row that needs a pin. */
export function findingsMarkdown(
  findings: readonly PinFinding[],
  meta: { database: string; at: string },
): string {
  const counts = verdictCounts(findings);
  const rows = findings.filter(needsPin);
  const out = [
    `# Business pins: re-geocode report (dry run)`,
    '',
    `Database \`${meta.database}\`, ${meta.at}. ${findings.length} businesses (outlets included). Read-only: nothing was changed.`,
    '',
    '| Verdict | Meaning | Count |',
    '|---|---|---|',
    ...VERDICT_ORDER.map(
      (v) => `| \`${v}\` | ${VERDICT_TEXT[v]} | ${counts[v]} |`,
    ),
    '',
  ];
  if (!rows.length) return [...out, 'Every pin looks right.', ''].join('\n');
  return [
    ...out,
    `## Needs a pin (${rows.length})`,
    '',
    `--apply would re-pin ${rows.filter((f) => f.apply === 'yes').length} of them (the \`Apply\` column says why not for the rest).`,
    '',
    '| Slug | Status | Outlet | Verdict | Source | City | State | PIN | Pin | Apply |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      (f) =>
        `| ${md(f.slug)} | ${md(f.status)} | ${f.outlet ? 'yes' : ''} | \`${f.verdict}\` | ${md(f.source ?? '')} | ${md(f.city)} | ${md(f.state)} | ${md(f.pincode)} | ${f.lat === null ? '' : `${f.lat}, ${f.lng}`} | \`${f.apply}\` |`,
    ),
    '',
  ].join('\n');
}

const md = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
