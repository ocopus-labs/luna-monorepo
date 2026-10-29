/**
 * Stable codes for the places a map draws (VIZ-6). A map never matches on
 * free text: India's states and union territories are ISO 3166-2:IN codes
 * (the 2023 set: `IN-OD`, `IN-CG`, `IN-TS`, `IN-UK`), districts are LGD
 * codes (Local Government Directory, as the Survey of India's layer carries
 * them), countries ISO 3166-1 alpha-2. The lookups below turn what a caller
 * has (an old ISO code, a GST state code, "Orissa", "J&K", "Gurgaon") into
 * that code, and a place they can't place is named in the chart's note.
 *
 * Plain data, no runtime import (unit-tested in
 * `test/chart-options-geo.test.ts`).
 */

export interface IndiaState {
  /** ISO 3166-2:IN. */
  id: string;
  name: string;
  /** A shorter name for a callout beside the map ("DNH and DD"). */
  short?: string;
  /** LGD state code (Census 2011 numbering). */
  lgd: number;
  /** GST state code (place of supply). */
  gst: string;
  ut?: boolean;
  /** Other spellings, old names and old ISO codes. */
  aliases?: readonly string[];
}

export const INDIA_STATES: readonly IndiaState[] = [
  {
    id: 'IN-AN',
    name: 'Andaman and Nicobar Islands',
    short: 'Andaman & Nicobar',
    lgd: 35,
    gst: '35',
    ut: true,
    aliases: ['Andaman & Nicobar', 'Andaman and Nicobar', 'A&N Islands', 'Andaman'],
  },
  { id: 'IN-AP', name: 'Andhra Pradesh', lgd: 28, gst: '37', aliases: ['Andhra'] },
  { id: 'IN-AR', name: 'Arunachal Pradesh', lgd: 12, gst: '12', aliases: ['Arunachal'] },
  { id: 'IN-AS', name: 'Assam', lgd: 18, gst: '18' },
  { id: 'IN-BR', name: 'Bihar', lgd: 10, gst: '10' },
  { id: 'IN-CH', name: 'Chandigarh', lgd: 4, gst: '04', ut: true },
  { id: 'IN-CG', name: 'Chhattisgarh', lgd: 22, gst: '22', aliases: ['Chattisgarh', 'IN-CT'] },
  {
    id: 'IN-DH',
    name: 'Dadra and Nagar Haveli and Daman and Diu',
    short: 'DNH and DD',
    lgd: 38,
    gst: '26',
    ut: true,
    aliases: [
      'DNH and DD',
      'DNHDD',
      'Dadra and Nagar Haveli',
      'Daman and Diu',
      'Daman',
      'Diu',
      'Silvassa',
      'IN-DN',
      'IN-DD',
    ],
  },
  {
    id: 'IN-DL',
    name: 'Delhi',
    lgd: 7,
    gst: '07',
    ut: true,
    aliases: ['NCT of Delhi', 'New Delhi', 'National Capital Territory of Delhi'],
  },
  { id: 'IN-GA', name: 'Goa', lgd: 30, gst: '30' },
  { id: 'IN-GJ', name: 'Gujarat', lgd: 24, gst: '24' },
  { id: 'IN-HR', name: 'Haryana', lgd: 6, gst: '06' },
  { id: 'IN-HP', name: 'Himachal Pradesh', lgd: 2, gst: '02', aliases: ['Himachal'] },
  {
    id: 'IN-JK',
    name: 'Jammu and Kashmir',
    lgd: 1,
    gst: '01',
    ut: true,
    aliases: ['J&K', 'J and K', 'Jammu & Kashmir', 'Kashmir'],
  },
  { id: 'IN-JH', name: 'Jharkhand', lgd: 20, gst: '20' },
  { id: 'IN-KA', name: 'Karnataka', lgd: 29, gst: '29' },
  { id: 'IN-KL', name: 'Kerala', lgd: 32, gst: '32' },
  { id: 'IN-LA', name: 'Ladakh', lgd: 37, gst: '38', ut: true },
  { id: 'IN-LD', name: 'Lakshadweep', lgd: 31, gst: '31', ut: true },
  { id: 'IN-MP', name: 'Madhya Pradesh', lgd: 23, gst: '23' },
  { id: 'IN-MH', name: 'Maharashtra', lgd: 27, gst: '27' },
  { id: 'IN-MN', name: 'Manipur', lgd: 14, gst: '14' },
  { id: 'IN-ML', name: 'Meghalaya', lgd: 17, gst: '17' },
  { id: 'IN-MZ', name: 'Mizoram', lgd: 15, gst: '15' },
  { id: 'IN-NL', name: 'Nagaland', lgd: 13, gst: '13' },
  { id: 'IN-OD', name: 'Odisha', lgd: 21, gst: '21', aliases: ['Orissa', 'IN-OR'] },
  {
    id: 'IN-PY',
    name: 'Puducherry',
    lgd: 34,
    gst: '34',
    ut: true,
    aliases: ['Pondicherry', 'Pondy'],
  },
  { id: 'IN-PB', name: 'Punjab', lgd: 3, gst: '03' },
  { id: 'IN-RJ', name: 'Rajasthan', lgd: 8, gst: '08' },
  { id: 'IN-SK', name: 'Sikkim', lgd: 11, gst: '11' },
  { id: 'IN-TN', name: 'Tamil Nadu', lgd: 33, gst: '33', aliases: ['Tamilnadu'] },
  { id: 'IN-TS', name: 'Telangana', lgd: 36, gst: '36', aliases: ['IN-TG'] },
  { id: 'IN-TR', name: 'Tripura', lgd: 16, gst: '16' },
  { id: 'IN-UP', name: 'Uttar Pradesh', lgd: 9, gst: '09' },
  {
    id: 'IN-UK',
    name: 'Uttarakhand',
    lgd: 5,
    gst: '05',
    aliases: ['Uttaranchal', 'Uttrakhand', 'IN-UT'],
  },
  { id: 'IN-WB', name: 'West Bengal', lgd: 19, gst: '19', aliases: ['Bengal'] },
];

/** "Tamil Nādu", "TAMIL NADU", "tamil-nadu" → "tamilnadu"; "&" reads as "and". */
export function placeKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]/g, '');
}

const STATE_BY_KEY = new Map<string, string>();
for (const s of INDIA_STATES) {
  for (const k of [s.id, s.id.slice(3), s.name, ...(s.aliases ?? [])]) {
    STATE_BY_KEY.set(placeKey(k), s.id);
  }
}
// The old two-letter codes, bare ("OR", "CT", "TG", "UT", "DN", "DD").
for (const [old, id] of [
  ['OR', 'IN-OD'],
  ['CT', 'IN-CG'],
  ['TG', 'IN-TS'],
  ['UT', 'IN-UK'],
  ['DN', 'IN-DH'],
  ['DD', 'IN-DH'],
] as const) {
  STATE_BY_KEY.set(placeKey(old), id);
}

const STATE_BY_ID = new Map(INDIA_STATES.map((s) => [s.id, s]));

/** The state or UT a code, name or common spelling stands for (ISO id), or null. */
export function indiaStateCode(text: string): string | null {
  return STATE_BY_KEY.get(placeKey(text)) ?? null;
}

/** The state or UT of an ISO 3166-2:IN id. */
export function indiaState(id: string): IndiaState | undefined {
  return STATE_BY_ID.get(id);
}

/** A GST state code ("27", "7") → ISO id. 25 (old Daman and Diu) is now DNH&DD. */
export function indiaStateByGst(code: string | number): string | null {
  const n = String(code).trim().padStart(2, '0');
  if (n === '25') return 'IN-DH';
  if (n === '28') return 'IN-AP'; // undivided Andhra Pradesh's old GST code
  return INDIA_STATES.find((s) => s.gst === n)?.id ?? null;
}

/** An LGD state code (Census 2011) → ISO id. */
export function indiaStateByLgd(code: string | number): string | null {
  const n = Number(code);
  return INDIA_STATES.find((s) => s.lgd === n)?.id ?? null;
}

/** District names that changed (and city names people use for them), by state. */
export const DISTRICT_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'IN-HR': { Gurgaon: 'Gurugram' },
  'IN-UP': {
    Allahabad: 'Prayagraj',
    Faizabad: 'Ayodhya',
    Noida: 'Gautambudhnagar',
    'Gautam Buddha Nagar': 'Gautambudhnagar',
  },
  'IN-KA': { Bangalore: 'Bengaluru Urban', Bengaluru: 'Bengaluru Urban', Mysore: 'Mysuru' },
  'IN-MH': {
    Mumbai: 'Mumbai City',
    Bombay: 'Mumbai City',
    'Mumbai Suburban': 'Sub Urban Mumbai',
    Raigad: 'Raygad',
    Ahmednagar: 'Ahamadnagar',
    Ahilyanagar: 'Ahamadnagar',
    Beed: 'Bid',
    Osmanabad: 'Usmanabad',
    Dharashiv: 'Usmanabad',
    'Chhatrapati Sambhajinagar': 'Aurangabad',
    Amravati: 'Amaravati',
  },
  'IN-WB': { Calcutta: 'Kolkata' },
  'IN-TN': { Madras: 'Chennai' },
};

/** Common country names and codes that aren't the map's own (ISO 3166-1 alpha-2). */
export const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  UAE: 'AE',
  'United Arab Emirates': 'AE',
  USA: 'US',
  'United States of America': 'US',
  America: 'US',
  UK: 'GB',
  'Great Britain': 'GB',
  Britain: 'GB',
  England: 'GB',
  Russia: 'RU',
  'South Korea': 'KR',
  Korea: 'KR',
  Burma: 'MM',
  Ceylon: 'LK',
  Holland: 'NL',
  Bharat: 'IN',
};
