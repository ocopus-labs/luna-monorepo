/**
 * The owner brand seed (`pnpm --filter api seed:brand`, runbook
 * docs/runbooks/brand-seed.md): a fictional Indian clothing brand with a
 * warehouse and five stores in three states, owned by an EXISTING account
 * (looked up by email, never created). Everything is fake but well-formed:
 * GSTINs carry a valid check character on a made-up PAN, phones are in the
 * +91 90001 xxxxx test range, every seeded person's email is
 * `staff+<brand>-<role>-<n>@example.test`.
 *
 * Change the brand in one place: `BRAND` (the key drives ids, slugs and
 * emails, so a different key is a different, independent seed).
 */
import { v5 as uuidv5 } from 'uuid';
import { gstinCheckCharacter } from '@ocopus/domain';
import type {
  LaterTransfer,
  DemoBuyer,
  DemoOutlet,
  DemoSpec,
  DemoStyle,
  DemoSupplier,
  DemoUser,
  OutletTeam,
} from './spec';

/**
 * The brand. "Neelvastra" ("blue garment") is used by several sellers as a
 * product name but not, as far as a web search shows (2026-10-30), as an
 * Indian brand or trademark of its own.
 */
export const BRAND = {
  /** a-z only: slugs `neelvastra-…`, emails `staff+neelvastra-…`. */
  key: 'neelvastra',
  name: 'Neelvastra Clothing Co.',
  short: 'Neelvastra',
  legalName: 'Neelvastra Apparel Private Limited',
  /** Made-up PAN of a company (4th letter C, 5th the name's initial). */
  pan: 'AAACN9999N',
  colour: '#1F3A5F',
  accent: '#C8A24A',
} as const;

/** Bumped when the shape of the brand seed changes. */
export const BRAND_SEED_VERSION = 1;
export const BRAND_TZ = 'Asia/Kolkata';
export const BRAND_HISTORY_DAYS = 75;

const NS = '3b9f6c2e-8a41-4d7b-b0e5-6e1a5eed0b7a';
/** Deterministic ids of a brand key's rows (UUID v5). */
export const brandIdOf = (brandKey: string) => (key: string) =>
  uuidv5(`brand-seed:${brandKey}:${key}`, NS);
export const brandId = brandIdOf(BRAND.key);

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
export const BRAND_GSTIN = {
  MH: gstin(`27${BRAND.pan}1Z`),
  KA: gstin(`29${BRAND.pan}1Z`),
  GJ: gstin(`24${BRAND.pan}1Z`),
};

const mh = { gstin: BRAND_GSTIN.MH, state: 'Maharashtra' };
const ka = { gstin: BRAND_GSTIN.KA, state: 'Karnataka' };
const gj = { gstin: BRAND_GSTIN.GJ, state: 'Gujarat' };

export const BRAND_OUTLETS: DemoOutlet[] = [
  {
    key: 'dc',
    name: `${BRAND.short} DC Bhiwandi`,
    kind: 'warehouse',
    prefix: 'NVDC',
    ...mh,
    city: 'Bhiwandi',
    street:
      'Building B2, Gala 7-9, Vadpe Logistics Park, Mumbai-Nashik Highway',
    postalCode: '421302',
    weight: 0,
    area: 'all',
    lat: 19.2967,
    lng: 73.0631,
  },
  {
    key: 'lower-parel',
    name: `${BRAND.short} Lower Parel`,
    kind: 'store',
    prefix: 'NVLP',
    ...mh,
    city: 'Mumbai',
    street: 'Shop 4, Ground Floor, 241 Senapati Bapat Marg, Lower Parel',
    postalCode: '400013',
    weight: 1.4,
    area: 'all',
    lat: 18.9977,
    lng: 72.8302,
  },
  {
    key: 'koregaon-park',
    name: `${BRAND.short} Koregaon Park`,
    kind: 'store',
    prefix: 'NVKP',
    ...mh,
    city: 'Pune',
    street: '12 North Main Road, Lane 6, Koregaon Park',
    postalCode: '411001',
    weight: 1.05,
    area: 'all',
    lat: 18.5362,
    lng: 73.894,
  },
  {
    key: 'indiranagar',
    name: `${BRAND.short} Indiranagar`,
    kind: 'store',
    prefix: 'NVIN',
    ...ka,
    city: 'Bengaluru',
    street: '642, 100 Feet Road, HAL 2nd Stage, Indiranagar',
    postalCode: '560038',
    weight: 1.3,
    area: 'all',
    lat: 12.9719,
    lng: 77.6412,
  },
  {
    key: 'jayanagar',
    name: `${BRAND.short} Jayanagar`,
    kind: 'store',
    prefix: 'NVJN',
    ...ka,
    city: 'Bengaluru',
    street: '32, 11th Main Road, 4th Block, Jayanagar',
    postalCode: '560011',
    weight: 0.9,
    area: 'all',
    lat: 12.925,
    lng: 77.5938,
  },
  {
    key: 'ahmedabad',
    name: `${BRAND.short} Bodakdev`,
    kind: 'store',
    prefix: 'NVAH',
    ...gj,
    city: 'Ahmedabad',
    street: 'Shop 9, Ground Floor, Sindhu Bhavan Road, Bodakdev',
    postalCode: '380054',
    weight: 0.95,
    area: 'all',
    lat: 23.0395,
    lng: 72.5066,
  },
];

// ── People ─────────────────────────────────────────────────────────────

const FIRST = [
  'Ananya',
  'Rajesh',
  'Farah',
  'Siddhesh',
  'Lakshmi',
  'Prakash',
  'Meenal',
  'Arvind',
  'Deepa',
  'Harish',
  'Shalini',
  'Naveen',
  'Bhavika',
  'Irfan',
  'Gayatri',
  'Mahesh',
  'Rupal',
  'Suresh',
  'Kavya',
  'Jignesh',
  'Rekha',
  'Vinay',
];
const LAST = [
  'Kulkarni',
  'Reddy',
  'Shaikh',
  'Gowda',
  'Patel',
  'Joshi',
  'Nair',
  'Desai',
  'Hegde',
  'Mehta',
];

/** A seeded person's role and number: `staff+<brand>-<role>-<n>@…`. */
export interface StaffSlot {
  role: string;
  n: number;
  brand?: string;
}

/** `staff+<brand>-<role>-<n>@example.test` (receives nothing). */
export const staffEmail = (slot: StaffSlot) =>
  `staff+${slot.brand ?? BRAND.key}-${slot.role}-${slot.n}@example.test`;

/** Matches exactly the emails `staffEmail` makes (the purge's fence). */
export const staffEmailPattern = (brandKey: string = BRAND.key) =>
  new RegExp(String.raw`^staff\+${brandKey}-[a-z]+-\d+@example\.test$`);
export const STAFF_EMAIL_PATTERN = staffEmailPattern();

/** A made-up person in a slot (`seq` picks the name). */
const person = (p: StaffSlot & { key: string; seq: number }): DemoUser => ({
  key: p.key,
  name: `${FIRST[p.seq % FIRST.length]} ${LAST[(p.seq * 3 + 1) % LAST.length]}`,
  email: staffEmail(p),
});

/** Manager + accountant everywhere; two salespeople in each store. */
export function brandTeamOf(team: { brand: string; outlets: DemoOutlet[] }) {
  const { brand, outlets } = team;
  const stores = outlets.filter((x) => x.kind === 'store');
  const salespeople = (o: DemoOutlet, i: number) =>
    [1, 2].map((k) =>
      person({
        brand,
        key: `${o.key}-staff${k}`,
        seq: i * 4 + 2 + k,
        role: 'staff',
        n: stores.indexOf(o) * 2 + k,
      }),
    );
  return {
    areaManager: person({
      brand,
      key: 'area-manager',
      seq: 0,
      role: 'areamanager',
      n: 1,
    }),
    team: (o: DemoOutlet): OutletTeam => {
      const i = outlets.findIndex((x) => x.key === o.key);
      const slot = (role: string, seq: number) =>
        person({ brand, key: `${o.key}-${role}`, seq, role, n: i + 1 });
      return {
        manager: slot('manager', i * 4 + 1),
        accountants: [slot('accountant', i * 4 + 2)],
        cashiers: o.kind === 'store' ? salespeople(o, i) : [],
      };
    },
  };
}

// ── Catalog ────────────────────────────────────────────────────────────

export const BRAND_CATEGORIES = [
  { id: 'nv-c-men', name: 'Men' },
  { id: 'nv-c-women', name: 'Women' },
  { id: 'nv-c-kids', name: 'Kids' },
  { id: 'nv-c-acc', name: 'Accessories' },
] as const;

const MEN = ['S', 'M', 'L', 'XL', 'XXL'];
const MEN_JK = ['S', 'M', 'L', 'XL'];
const CHEST = ['38', '40', '42', '44'];
const WAIST = ['30', '32', '34', '36', '38'];
const WOMEN = ['XS', 'S', 'M', 'L', 'XL'];
const WOMEN_XXL = ['S', 'M', 'L', 'XL', 'XXL'];
const W_WAIST = ['26', '28', '30', '32', '34'];
const KIDS = ['2-3Y', '4-5Y', '6-7Y', '8-9Y', '10-11Y'];
const BABY = ['0-6M', '6-12M', '12-18M'];
const FOOT_M = ['7', '8', '9', '10'];
const FOOT_W = ['5', '6', '7', '8'];
const BELT = ['32', '34', '36', '38'];
const FREE = ['Free'];

type Cat = (typeof BRAND_CATEGORIES)[number]['id'];
/** id, category, name, style code, HSN, tag, MRP, sizes, colours, supplier, rate. */
type StyleRow = [
  string,
  Cat,
  string,
  string,
  string,
  number,
  number,
  string[] | null,
  string[],
  string,
  number?,
];
const st = ([
  id,
  category,
  name,
  style,
  hsn,
  price,
  mrp,
  sizes,
  colours,
  supplier,
  rate = 5,
]: StyleRow): DemoStyle => ({
  id: `nv-${id}`,
  category,
  name,
  style,
  hsn,
  rate,
  price,
  mrp,
  sizes,
  colours,
  supplier,
});

/**
 * 49 styles, ethnic and western. Apparel (HSN ch. 61/62/63) and footwear
 * (6403) follow the ₹2,500 per piece slab (5 % / 18 %, TAX-1) on the value
 * back-calculated from the GST-inclusive tag (TAX-2); no tag sits in the
 * ₹2,626–₹2,950 band where only 18 % is consistent. Silk and cotton saree
 * fabric (5007 / 5208) are 5 %, leather goods 18 %, imitation jewellery 3 %.
 */
export const BRAND_STYLES: DemoStyle[] = [
  // Men
  st([
    'oxford',
    'nv-c-men',
    'Classic Oxford Shirt',
    'NVMOX01',
    '6205',
    1699,
    1699,
    MEN,
    ['White', 'Sky', 'Navy'],
    'bhiwandi',
  ]),
  st([
    'linen',
    'nv-c-men',
    'Linen Mandarin Shirt',
    'NVMLN02',
    '6205',
    2299,
    2499,
    MEN,
    ['Ecru', 'Olive'],
    'bhiwandi',
  ]),
  st([
    'tee',
    'nv-c-men',
    'Supima Crew Tee',
    'NVMTE03',
    '6109',
    599,
    599,
    MEN,
    ['Black', 'White', 'Grey'],
    'tiruppur',
  ]),
  st([
    'polo',
    'nv-c-men',
    'Pique Polo',
    'NVMPL04',
    '6105',
    1099,
    1299,
    MEN,
    ['Navy', 'Maroon'],
    'tiruppur',
  ]),
  st([
    'jeans',
    'nv-c-men',
    'Slim Tapered Jeans',
    'NVMJN05',
    '6203',
    2399,
    2399,
    WAIST,
    ['Indigo', 'Black'],
    'bhiwandi',
  ]),
  st([
    'chino',
    'nv-c-men',
    'Stretch Chinos',
    'NVMCH06',
    '6203',
    1899,
    1899,
    WAIST,
    ['Khaki', 'Navy'],
    'bhiwandi',
  ]),
  st([
    'kurta',
    'nv-c-men',
    'Cotton Straight Kurta',
    'NVMKU07',
    '6211',
    1399,
    1499,
    MEN,
    ['White', 'Mustard', 'Teal'],
    'jaipur',
  ]),
  st([
    'kurtaset',
    'nv-c-men',
    'Kurta Pyjama Set',
    'NVMKP08',
    '6211',
    2499,
    2499,
    MEN,
    ['Ivory', 'Maroon'],
    'jaipur',
  ]),
  st([
    'nehru',
    'nv-c-men',
    'Brocade Nehru Jacket',
    'NVMNJ09',
    '6203',
    3199,
    3499,
    MEN_JK,
    ['Black', 'Wine'],
    'surat',
  ]),
  st([
    'bandhgala',
    'nv-c-men',
    'Bandhgala Jacket',
    'NVMBG10',
    '6203',
    7999,
    7999,
    CHEST,
    ['Navy', 'Ivory'],
    'surat',
  ]),
  st([
    'sherwani',
    'nv-c-men',
    'Wedding Sherwani',
    'NVMSH11',
    '6203',
    12999,
    12999,
    CHEST,
    ['Ivory', 'Gold'],
    'surat',
  ]),
  st([
    'bomber',
    'nv-c-men',
    'Bomber Jacket',
    'NVMBM12',
    '6201',
    3499,
    3499,
    MEN_JK,
    ['Olive', 'Black'],
    'bhiwandi',
  ]),
  st([
    'hoodie',
    'nv-c-men',
    'Fleece Hoodie',
    'NVMHD13',
    '6110',
    1799,
    1799,
    MEN,
    ['Grey', 'Navy'],
    'tiruppur',
  ]),
  // Women
  st([
    'anarkali',
    'nv-c-women',
    'Anarkali Kurta',
    'NVWAK21',
    '6204',
    2499,
    2499,
    WOMEN,
    ['Teal', 'Maroon', 'Mustard'],
    'jaipur',
  ]),
  st([
    'straight',
    'nv-c-women',
    'Block Print Straight Kurta',
    'NVWSK22',
    '6204',
    1199,
    1199,
    WOMEN_XXL,
    ['Indigo', 'Peach', 'Olive'],
    'jaipur',
  ]),
  st([
    'wkurtaset',
    'nv-c-women',
    'Kurta Set with Dupatta',
    'NVWKS23',
    '6204',
    2299,
    2599,
    WOMEN,
    ['Rani', 'Sage'],
    'jaipur',
  ]),
  st([
    'chikan',
    'nv-c-women',
    'Chikankari Kurti',
    'NVWCK24',
    '6204',
    1599,
    1599,
    WOMEN,
    ['White', 'Powder Blue'],
    'jaipur',
  ]),
  st([
    'palazzo',
    'nv-c-women',
    'Rayon Palazzo',
    'NVWPZ25',
    '6204',
    799,
    799,
    ['S', 'M', 'L', 'XL'],
    ['Black', 'Beige', 'White'],
    'jaipur',
  ]),
  st([
    'cigarette',
    'nv-c-women',
    'Cigarette Pants',
    'NVWCP26',
    '6204',
    999,
    999,
    WOMEN,
    ['Black', 'Navy'],
    'bhiwandi',
  ]),
  st([
    'saree',
    'nv-c-women',
    'Banarasi Silk Saree',
    'NVWBS27',
    '5007',
    5999,
    6499,
    null,
    ['Red', 'Emerald', 'Gold'],
    'surat',
  ]),
  st([
    'handloom',
    'nv-c-women',
    'Cotton Handloom Saree',
    'NVWHS28',
    '5208',
    1899,
    1899,
    null,
    ['Indigo', 'Mustard', 'Grey'],
    'surat',
  ]),
  st([
    'lehenga',
    'nv-c-women',
    'Festive Lehenga Set',
    'NVWLH29',
    '6204',
    8999,
    9999,
    ['S', 'M', 'L'],
    ['Rani', 'Peach'],
    'surat',
  ]),
  st([
    'maxi',
    'nv-c-women',
    'Floral Maxi Dress',
    'NVWMX30',
    '6204',
    2399,
    2399,
    ['XS', 'S', 'M', 'L'],
    ['Blue', 'Pink'],
    'bhiwandi',
  ]),
  st([
    'coord',
    'nv-c-women',
    'Linen Co-ord Set',
    'NVWCO31',
    '6204',
    3299,
    3299,
    ['S', 'M', 'L'],
    ['Sage', 'Rust'],
    'bhiwandi',
  ]),
  st([
    'top',
    'nv-c-women',
    'Cotton Peplum Top',
    'NVWTP32',
    '6206',
    899,
    899,
    WOMEN,
    ['White', 'Coral'],
    'bhiwandi',
  ]),
  st([
    'wjeans',
    'nv-c-women',
    'High Rise Jeans',
    'NVWJN33',
    '6204',
    2199,
    2199,
    W_WAIST,
    ['Indigo', 'Black'],
    'bhiwandi',
  ]),
  st([
    'legging',
    'nv-c-women',
    'Ankle Leggings',
    'NVWLG34',
    '6104',
    449,
    449,
    WOMEN_XXL,
    ['Black', 'Maroon', 'Beige'],
    'tiruppur',
  ]),
  st([
    'dupatta',
    'nv-c-women',
    'Chiffon Dupatta',
    'NVWDP35',
    '6214',
    699,
    699,
    FREE,
    ['Pink', 'Mustard', 'Ivory'],
    'jaipur',
  ]),
  st([
    'blouse',
    'nv-c-women',
    'Readymade Saree Blouse',
    'NVWBL36',
    '6206',
    999,
    999,
    ['32', '34', '36', '38'],
    ['Gold', 'Black'],
    'surat',
  ]),
  // Kids
  st([
    'ktee',
    'nv-c-kids',
    'Boys Graphic Tee',
    'NVKTE41',
    '6109',
    449,
    449,
    KIDS,
    ['Red', 'Blue'],
    'tiruppur',
  ]),
  st([
    'frock',
    'nv-c-kids',
    'Girls Party Frock',
    'NVKFR42',
    '6209',
    999,
    1099,
    KIDS,
    ['Pink', 'Lemon'],
    'bhiwandi',
  ]),
  st([
    'kdenim',
    'nv-c-kids',
    'Kids Denim',
    'NVKDN43',
    '6203',
    899,
    899,
    KIDS,
    ['Indigo'],
    'bhiwandi',
  ]),
  st([
    'kkurta',
    'nv-c-kids',
    'Boys Kurta Pyjama',
    'NVKKP44',
    '6211',
    1199,
    1199,
    KIDS,
    ['Cream', 'Sky'],
    'jaipur',
  ]),
  st([
    'klehenga',
    'nv-c-kids',
    'Girls Lehenga Choli',
    'NVKLC45',
    '6204',
    1999,
    2199,
    KIDS,
    ['Pink', 'Peach'],
    'surat',
  ]),
  st([
    'khoodie',
    'nv-c-kids',
    'Kids Zip Hoodie',
    'NVKHD46',
    '6110',
    899,
    899,
    KIDS,
    ['Grey', 'Navy'],
    'tiruppur',
  ]),
  st([
    'kleggings',
    'nv-c-kids',
    'Girls Leggings',
    'NVKLG47',
    '6104',
    349,
    349,
    KIDS,
    ['Black', 'Pink'],
    'tiruppur',
  ]),
  st([
    'dhoti',
    'nv-c-kids',
    'Dhoti Kurta Set',
    'NVKDK48',
    '6211',
    1299,
    1299,
    KIDS,
    ['Yellow', 'White'],
    'jaipur',
  ]),
  st([
    'romper',
    'nv-c-kids',
    'Baby Cotton Romper',
    'NVKRM49',
    '6209',
    599,
    599,
    BABY,
    ['Mint', 'Lemon'],
    'tiruppur',
  ]),
  // Accessories
  st([
    'belt',
    'nv-c-acc',
    'Leather Belt',
    'NVABT51',
    '4203',
    1199,
    1199,
    BELT,
    ['Brown', 'Black'],
    'kanpur',
    18,
  ]),
  st([
    'socks',
    'nv-c-acc',
    'Cotton Socks (3 pairs)',
    'NVASK52',
    '6115',
    349,
    349,
    null,
    ['Black', 'Grey', 'Navy'],
    'tiruppur',
  ]),
  st([
    'stole',
    'nv-c-acc',
    'Silk Blend Stole',
    'NVAST53',
    '6214',
    1099,
    1099,
    FREE,
    ['Ivory', 'Rust', 'Teal'],
    'surat',
  ]),
  st([
    'tote',
    'nv-c-acc',
    'Canvas Tote',
    'NVATT54',
    '4202',
    799,
    799,
    null,
    ['Natural', 'Black'],
    'kanpur',
    18,
  ]),
  st([
    'wallet',
    'nv-c-acc',
    'Leather Wallet',
    'NVAWL55',
    '4202',
    1399,
    1399,
    null,
    ['Tan', 'Black'],
    'kanpur',
    18,
  ]),
  st([
    'cap',
    'nv-c-acc',
    'Cotton Baseball Cap',
    'NVACP56',
    '6505',
    499,
    499,
    null,
    ['Navy', 'Olive'],
    'tiruppur',
  ]),
  st([
    'kolhapuri',
    'nv-c-acc',
    'Kolhapuri Chappals',
    'NVAKO57',
    '6403',
    1499,
    1499,
    FOOT_M,
    ['Tan'],
    'kanpur',
  ]),
  st([
    'jutti',
    'nv-c-acc',
    'Embroidered Juttis',
    'NVAJT58',
    '6403',
    1799,
    1999,
    FOOT_W,
    ['Gold', 'Maroon'],
    'jaipur',
  ]),
  st([
    'tie',
    'nv-c-acc',
    'Silk Tie',
    'NVATI59',
    '6215',
    899,
    899,
    null,
    ['Navy', 'Maroon'],
    'surat',
  ]),
  st([
    'pocketsq',
    'nv-c-acc',
    'Pocket Square',
    'NVAPS60',
    '6213',
    399,
    399,
    null,
    ['Ivory', 'Paisley'],
    'surat',
  ]),
  st([
    'jhumka',
    'nv-c-acc',
    'Oxidised Jhumkas',
    'NVAJH61',
    '7117',
    599,
    599,
    null,
    ['Silver', 'Gold'],
    'jaipur',
    3,
  ]),
];

// ── Suppliers and buyers ──────────────────────────────────────────────

/** Made-up bank details: a test bank code (format-valid IFSC, no branch). */
const bank = (last4: string) => ({
  holder: 'Accounts',
  accountNumber: `91020000${last4}`,
  ifsc: `NVTB000${last4}`,
});

export const BRAND_SUPPLIERS: Record<string, DemoSupplier> = {
  tiruppur: {
    name: 'Noyyal Knitwear Exports',
    code: 'NKE',
    stateCode: '33',
    gstin: gstin('33AAFCN1111K1Z'),
    city: 'Tiruppur',
    pincode: '641602',
    address: '18 SIDCO Industrial Estate, Mudalipalayam',
    creditDays: 45,
    bank: bank('1111'),
  },
  jaipur: {
    name: 'Sanganer Block Prints',
    code: 'SBP',
    stateCode: '08',
    gstin: gstin('08AAFFS2222P1Z'),
    city: 'Jaipur',
    pincode: '302029',
    address: 'Plot 41, Sanganer Industrial Area',
    creditDays: 30,
    bank: bank('2222'),
  },
  surat: {
    name: 'Tapi Silk Weavers',
    code: 'TSW',
    stateCode: '24',
    gstin: gstin('24AABCT3333W1Z'),
    city: 'Surat',
    pincode: '395003',
    address: '210 Ring Road Textile Hub, Salabatpura',
    creditDays: 30,
    bank: bank('3333'),
  },
  bhiwandi: {
    name: 'Kalyan Denim & Garments',
    code: 'KDG',
    stateCode: '27',
    gstin: gstin('27AABCK4444D1Z'),
    city: 'Bhiwandi',
    pincode: '421302',
    address: 'Unit 3, Kamatghar Industrial Estate',
    creditDays: 21,
    bank: bank('4444'),
  },
  kanpur: {
    name: 'Ganga Leather Crafts',
    code: 'GLC',
    stateCode: '09',
    gstin: gstin('09AAFFG5555L1Z'),
    city: 'Kanpur',
    pincode: '208012',
    address: '7 Jajmau Leather Cluster',
    creditDays: 30,
    bank: bank('5555'),
  },
};

export const BRAND_BUYERS: DemoBuyer[] = [
  {
    key: 'marine-hospitality',
    outlet: 'lower-parel',
    name: 'Marine Drive Hospitality Pvt Ltd',
    gstin: gstin('27AAECM6666H1Z'),
    phone: '+919000110001',
    address: {
      street: '4th Floor, 22 Netaji Subhash Road, Marine Lines',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400020',
    },
    creditLimit: 150000,
    creditDays: 30,
  },
  {
    key: 'deccan-school',
    outlet: 'koregaon-park',
    name: 'Deccan Public School Trust',
    gstin: gstin('27AAATD7777S1Z'),
    phone: '+919000110002',
    address: {
      street: '5 Bund Garden Road',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411001',
    },
    creditLimit: 200000,
    creditDays: 45,
  },
  {
    key: 'indiranagar-labs',
    outlet: 'indiranagar',
    name: 'Indiranagar Software Labs LLP',
    gstin: gstin('29AAJFI8888L1Z'),
    phone: '+919000110003',
    address: {
      street: '3rd Floor, 80 Feet Road, Koramangala',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560034',
    },
    creditLimit: 150000,
    creditDays: 30,
  },
  {
    // Out of state: an IGST B2B sale from a Karnataka store.
    key: 'hosur-uniforms',
    outlet: 'jayanagar',
    name: 'Hosur Uniforms & Workwear',
    gstin: gstin('33AAFFH9999U1Z'),
    phone: '+919000110004',
    address: {
      street: '14 SIPCOT Phase 1',
      city: 'Hosur',
      state: 'Tamil Nadu',
      postalCode: '635126',
    },
    creditLimit: 120000,
    creditDays: 30,
  },
  {
    key: 'sabarmati-weddings',
    outlet: 'ahmedabad',
    name: 'Sabarmati Wedding Planners',
    gstin: gstin('24AAKFS1212W1Z'),
    phone: '+919000110005',
    address: {
      street: '11 Judges Bungalow Road, Bodakdev',
      city: 'Ahmedabad',
      state: 'Gujarat',
      postalCode: '380054',
    },
    creditLimit: 100000,
    creditDays: 30,
  },
];

const CUSTOMER_FIRST = [
  'Aditi',
  'Rohan',
  'Sana',
  'Varun',
  'Nisha',
  'Kunal',
  'Ishita',
  'Aman',
  'Tanvi',
  'Gaurav',
  'Riya',
  'Sahil',
  'Pallavi',
  'Dev',
  'Naina',
  'Kabir',
  'Mitali',
  'Akash',
  'Shreya',
  'Vivek',
  'Pooja',
  'Arjun',
  'Divya',
  'Imran',
  'Keerthi',
  'Manjunath',
  'Hetal',
  'Chirag',
  'Swati',
  'Yusuf',
  'Asha',
];
const CUSTOMER_LAST = [
  'Sharma',
  'Kapoor',
  'Naik',
  'Bhatt',
  'Gupta',
  'Menon',
  'Sawant',
  'Trivedi',
  'Rao',
  'Shetty',
  'Iyer',
  'Shah',
  'Pillai',
  'Khan',
  'Parikh',
];

// ── The calendar ──────────────────────────────────────────────────────

/** Festive and salary-week footfall by calendar day (`MM-DD` windows). */
const FESTIVE: Array<{ from: string; to: string; factor: number }> = [
  { from: '08-14', to: '08-16', factor: 1.4 }, // Independence Day sales
  { from: '08-25', to: '08-28', factor: 1.5 }, // Raksha Bandhan
  { from: '09-12', to: '09-14', factor: 1.3 }, // Ganesh Chaturthi
  { from: '10-10', to: '10-20', factor: 1.6 }, // Navratri, Dussehra
  { from: '10-25', to: '11-08', factor: 1.8 }, // Diwali run-up
  { from: '12-20', to: '12-31', factor: 1.4 }, // Christmas, New Year
  { from: '01-10', to: '01-15', factor: 1.2 }, // Sankranti
];

/** The festive multiplier of a day (1 outside every window). */
export function festiveFactor(day: string): number {
  const md = day.slice(5);
  return FESTIVE.find((f) => md >= f.from && md <= f.to)?.factor ?? 1;
}

function brandDayFactor(day: string, weekday: number): number {
  const week = weekday === 0 || weekday === 6 ? 1.45 : weekday === 5 ? 1.1 : 1;
  const salary = Number(day.slice(8)) <= 5 ? 1.15 : 1;
  return week * salary * festiveFactor(day);
}

function brandFeatures(o: DemoOutlet): string[] {
  return [
    'pos',
    'orders',
    'customers',
    'analytics',
    'menu',
    'inventory',
    'team',
    'expenses',
    'purchasing',
    'stock-transfers',
    'einvoice',
    'accounting-ledgers',
    // A warehouse never sells: no schemes, tailoring or points there.
    ...(o.kind === 'store' ? ['promotions', 'alterations', 'loyalty'] : []),
  ];
}

/** What a smaller copy changes (the e2e's quick seed); unset = the brand. */
export interface BrandSpecOptions {
  /** a-z only; another key is an independent seed (ids, slugs, emails). */
  key?: string;
  outletKeys?: string[];
  styleIds?: string[];
  historyDays?: number;
  extras?: boolean;
}

/** The brand seed's spec, owned by the account with `ownerEmail`. */
export function brandSpec(
  ownerEmail: string,
  opts: BrandSpecOptions = {},
): DemoSpec {
  const key = opts.key ?? BRAND.key;
  if (!/^[a-z]{3,16}$/.test(key))
    throw new Error('brand key: 3-16 lowercase letters');
  const id = brandIdOf(key);
  const outlets = opts.outletKeys
    ? BRAND_OUTLETS.filter((o) => opts.outletKeys.includes(o.key))
    : BRAND_OUTLETS;
  const styles = opts.styleIds
    ? BRAND_STYLES.filter((s) => opts.styleIds.includes(s.id))
    : BRAND_STYLES;
  const people = brandTeamOf({ brand: key, outlets });
  const has = (k: string) => outlets.some((o) => o.key === k);
  return {
    label: `${BRAND.short} brand`,
    prefix: key,
    version: BRAND_SEED_VERSION,
    marker: `brand-seed:${key}`,
    tz: BRAND_TZ,
    historyDays: opts.historyDays ?? BRAND_HISTORY_DAYS,
    rngSeed: 20261030,
    id,
    franchise: brandFranchise(key),
    legalName: BRAND.legalName,
    tradeName: BRAND.name,
    pan: BRAND.pan,
    outlets,
    owner: { email: ownerEmail },
    chainUsers: [],
    areaManagers: [{ user: people.areaManager, area: 'all' }],
    outletTeam: people.team,
    contact: (o, i) => ({
      phone: `+9190001${String(20000 + i).padStart(5, '0')}`,
      email: `${key}.${o.key.replace(/-/g, '')}@example.in`,
    }),
    categories: BRAND_CATEGORIES,
    styles,
    suppliers: BRAND_SUPPLIERS,
    buyers: BRAND_BUYERS.filter((b) => has(b.outlet)),
    customers: BRAND_CUSTOMERS,
    catalog: 'brand',
    features: brandFeatures,
    directBuy: [],
    laterTransfers: laterTransfers(key).filter((t) => has(t.from) && has(t.to)),
    ...BRAND_SELLING,
    extras: opts.extras ?? true,
  };
}

/** How the brand sells (styles it re-orders, B2B, footfall, its scheme). */
const BRAND_SELLING = {
  topUpStyle: 'nv-oxford',
  directGrnStyle: 'nv-socks',
  b2bStyles: ['nv-polo', 'nv-tee', 'nv-oxford', 'nv-kurta'],
  billsPerDay: 8,
  replenishEveryDays: 12,
  stockDepth: 1.8,
  dayFactor: brandDayFactor,
  scheme: { code: 'NVFEST10', reason: 'Festive season scheme' },
};

const BRAND_CUSTOMERS: DemoSpec['customers'] = {
  perStore: 60,
  first: CUSTOMER_FIRST,
  last: CUSTOMER_LAST,
  // +91 90001 0xxxx: a made-up test range, unique per outlet.
  phone: (si, i) => `+9190001${String(si * 1000 + i).padStart(5, '0')}`,
};

/** The brand's franchise row (identity and branding). */
function brandFranchise(key: string): DemoSpec['franchise'] {
  return {
    id: brandIdOf(key)('franchise'),
    name: key === BRAND.key ? BRAND.name : `${BRAND.name} (${key})`,
    slug: `${key}-clothing`,
    description: `${BRAND.name}: ethnic and western wear for men, women and kids. Seeded brand (brand-seed v${BRAND_SEED_VERSION}).`,
    branding: {
      color: BRAND.colour,
      accent: BRAND.accent,
      tagline: 'Everyday Indian, made well',
      legalName: BRAND.legalName,
      pan: BRAND.pan,
    },
  };
}

function laterTransfers(key: string): LaterTransfer[] {
  return [
    {
      key: `${key}-later-lp`,
      from: 'dc',
      to: 'lower-parel',
      styleId: 'nv-anarkali',
      qty: 2,
      stage: 'discrepancy',
      note: 'Anarkali top-up for Navratri',
      at: { daysAgo: 8, hh: 9, mm: 30 },
    },
    {
      key: `${key}-later-kp-lp`,
      from: 'koregaon-park',
      to: 'lower-parel',
      styleId: 'nv-kurta',
      sizes: ['M', 'L'],
      qty: 1,
      stage: 'received',
      note: 'Weekend demand at Lower Parel',
      at: { daysAgo: 12, hh: 18 },
    },
    {
      key: `${key}-later-in-jn`,
      from: 'indiranagar',
      to: 'jayanagar',
      styleId: 'nv-chikan',
      sizes: ['S', 'M'],
      qty: 1,
      stage: 'received',
      note: 'Chikankari for the Jayanagar festive window',
      at: { daysAgo: 5, hh: 11 },
    },
    {
      key: `${key}-later-in`,
      from: 'dc',
      to: 'indiranagar',
      styleId: 'nv-oxford',
      qty: 2,
      stage: 'in_transit',
      note: 'Oxford shirts for the weekend (branch transfer invoice)',
    },
    {
      key: `${key}-later-kp`,
      from: 'dc',
      to: 'koregaon-park',
      styleId: 'nv-jeans',
      qty: 2,
      stage: 'requested',
      note: 'Jeans running low',
    },
  ];
}
