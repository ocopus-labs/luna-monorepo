/**
 * RX-15: the fixed data of the retail demo seed (retail-plan §2.6, §7):
 * "Trendz Fashion", an 8-store clothing chain with a central warehouse in
 * Maharashtra and Gujarat. Everything is fake but well-formed: GSTINs carry
 * a valid check character (on an obviously made-up PAN), phones are in the
 * +91 90000 0xxxx test range, emails are `@example.test`.
 *
 * Ids are deterministic (UUID v5 of a fixed name), so a re-run finds its own
 * rows and `--reset` deletes exactly these tenants and nothing else.
 */
import { v5 as uuidv5 } from 'uuid';
import { gstinCheckCharacter } from '@ocopus/domain';
import type { DemoOutlet, DemoSpec, DemoStyle, DemoUser } from './spec';

export type { DemoOutlet, DemoStyle, DemoUser } from './spec';
export { axesOf, styleVariantCount } from './spec';

/** Bumped when the shape of the seed changes: an older seed is re-seeded. */
export const DEMO_SEED_VERSION = 4;

const NS = '6d3b2a7e-1f0c-4c5e-9a51-15e0c0ffee15';

/**
 * RX-41: `RETAIL_DEMO_NS=<a-z0-9, 1-8>` seeds an independent copy of the
 * chain (own ids, slugs `trendz<ns>-…`, emails `trendz<ns>.…`, PAN and
 * franchise), so a load test can reset and top up its copy while other
 * work keeps using the default demo on the same pos_test. Unset = the demo.
 */
export function demoNamespace(raw: string | undefined): string {
  const ns = (raw ?? '').trim();
  if (!ns) return '';
  if (!/^[a-z0-9]{1,8}$/.test(ns)) {
    throw new Error('RETAIL_DEMO_NS: 1-8 lowercase letters or digits.');
  }
  return ns;
}
export const DEMO_NS = demoNamespace(process.env.RETAIL_DEMO_NS);
/** Slug and email prefix: `trendz`, or `trendz<ns>` for a namespaced copy. */
export const DEMO_PREFIX = `trendz${DEMO_NS}`;
export const demoId = (key: string) =>
  uuidv5(DEMO_NS ? `trendz-demo:${DEMO_NS}:${key}` : `trendz-demo:${key}`, NS);
/** A made-up PAN: `AAACT9999T`, or 4 digits of the namespace's id. */
const PAN = DEMO_NS
  ? `AAACT${String((parseInt(demoId('pan').slice(0, 6), 16) % 9000) + 1000)}T`
  : 'AAACT9999T';

export const TZ = 'Asia/Kolkata';
/** Days of sales history before today (today is sold live as well). */
export const HISTORY_DAYS = 30;

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
/** Made-up PAN `AAACT9999T` (a company), one registration per state. */
export const GSTIN_MH = gstin(`27${PAN}1Z`);
export const GSTIN_GJ = gstin(`24${PAN}1Z`);

export const FRANCHISE = {
  id: demoId('franchise'),
  name: DEMO_NS ? `Trendz Fashion (${DEMO_NS})` : 'Trendz Fashion',
  slug: `${DEMO_PREFIX}-fashion`,
};

const mh = { gstin: GSTIN_MH, state: 'Maharashtra' };
export const OUTLETS: DemoOutlet[] = [
  {
    key: 'dc',
    name: 'Trendz DC Bhiwandi',
    kind: 'warehouse',
    prefix: 'WHBW',
    ...mh,
    city: 'Bhiwandi',
    street: 'Gala 14, Rahnal Logistics Park',
    postalCode: '421302',
    weight: 0,
    area: 'mumbai',
  },
  {
    key: 'andheri',
    name: 'Trendz Andheri',
    kind: 'store',
    prefix: 'ANDH',
    ...mh,
    city: 'Mumbai',
    street: 'Shop 3, Link Road, Andheri West',
    postalCode: '400053',
    weight: 1.35,
    area: 'mumbai',
  },
  {
    key: 'bandra',
    name: 'Trendz Bandra',
    kind: 'store',
    prefix: 'BAND',
    ...mh,
    city: 'Mumbai',
    street: '22 Hill Road, Bandra West',
    postalCode: '400050',
    weight: 1.2,
    area: 'mumbai',
  },
  {
    key: 'thane',
    name: 'Trendz Thane',
    kind: 'store',
    prefix: 'THNE',
    ...mh,
    city: 'Thane',
    street: 'Unit 110, Ghodbunder Road',
    postalCode: '400601',
    weight: 0.95,
    area: 'mumbai',
  },
  {
    key: 'pune-fc',
    name: 'Trendz Pune FC Road',
    kind: 'store',
    prefix: 'PFCR',
    ...mh,
    city: 'Pune',
    street: '8 Fergusson College Road, Shivajinagar',
    postalCode: '411004',
    weight: 1.0,
    area: 'west',
  },
  {
    key: 'pune-phoenix',
    name: 'Trendz Pune Phoenix',
    kind: 'store',
    prefix: 'PPHX',
    ...mh,
    city: 'Pune',
    street: 'L1-42, Phoenix Marketcity, Viman Nagar',
    postalCode: '411014',
    weight: 1.15,
    area: 'west',
  },
  {
    key: 'nashik',
    name: 'Trendz Nashik',
    kind: 'store',
    prefix: 'NSIK',
    ...mh,
    city: 'Nashik',
    street: '5 College Road',
    postalCode: '422005',
    weight: 0.7,
    area: 'west',
  },
  {
    key: 'nagpur',
    name: 'Trendz Nagpur',
    kind: 'store',
    prefix: 'NGPR',
    ...mh,
    city: 'Nagpur',
    street: '17 Sitabuldi Main Road',
    postalCode: '440012',
    weight: 0.75,
    area: 'west',
  },
  {
    key: 'ahmedabad',
    name: 'Trendz Ahmedabad',
    kind: 'store',
    prefix: 'AMDV',
    gstin: GSTIN_GJ,
    state: 'Gujarat',
    city: 'Ahmedabad',
    street: '31 CG Road, Navrangpura',
    postalCode: '380009',
    weight: 0.9,
    area: 'west',
  },
];

export const outletId = (key: string) => demoId(`outlet:${key}`);
export const outletSlug = (key: string) => `${DEMO_PREFIX}-${key}`;

/** Demo team. Emails are `@example.test`; names are made up. */
export const OWNER: DemoUser = {
  key: 'owner',
  name: 'Rohan Mehta',
  email: `${DEMO_PREFIX}.owner@example.test`,
};
export const ACCOUNTANT: DemoUser = {
  key: 'accounts',
  name: 'Kavita Joshi',
  email: `${DEMO_PREFIX}.accounts@example.test`,
};
export const AREA_MANAGERS: Record<'mumbai' | 'west', DemoUser> = {
  mumbai: {
    key: 'area-mumbai',
    name: 'Sameer Khan',
    email: `${DEMO_PREFIX}.area.mumbai@example.test`,
  },
  west: {
    key: 'area-west',
    name: 'Neha Kulkarni',
    email: `${DEMO_PREFIX}.area.west@example.test`,
  },
};

const FIRST = [
  'Aarav',
  'Priya',
  'Imran',
  'Sneha',
  'Vikram',
  'Pooja',
  'Rahul',
  'Anjali',
  'Karan',
  'Meera',
  'Arjun',
  'Divya',
  'Nikhil',
  'Ritu',
  'Siddharth',
  'Fatima',
  'Manoj',
  'Swati',
  'Harsh',
  'Lata',
  'Yash',
  'Komal',
  'Tejas',
  'Bhavna',
  'Omkar',
  'Zoya',
  'Parth',
];
const LAST = ['Patil', 'Shah', 'Desai', 'Iyer', 'Pawar', 'Rao', 'Jain'];

/** The outlet's manager and (stores) two cashiers. */
export function outletTeam(o: DemoOutlet): {
  manager: DemoUser;
  cashiers: DemoUser[];
  accountants: DemoUser[];
} {
  const i = OUTLETS.indexOf(o);
  const person = (n: number, role: string): DemoUser => ({
    key: `${o.key}-${role}`,
    name: `${FIRST[(i * 3 + n) % FIRST.length]} ${LAST[(i + n) % LAST.length]}`,
    email: `${DEMO_PREFIX}.${o.key.replace(/-/g, '')}.${role}@example.test`,
  });
  return {
    manager: person(0, 'manager'),
    cashiers:
      o.kind === 'store' ? [person(1, 'cashier1'), person(2, 'cashier2')] : [],
    accountants: [],
  };
}

export const userId = (u: DemoUser) => demoId(`user:${u.key}`);

export function allUsers(): DemoUser[] {
  const out = [OWNER, ACCOUNTANT, AREA_MANAGERS.mumbai, AREA_MANAGERS.west];
  for (const o of OUTLETS) {
    const t = outletTeam(o);
    out.push(t.manager, ...t.cashiers);
  }
  return out;
}

// ── Catalog ──────────────────────────────────────────────────────────────

export const CATEGORIES = [
  { id: 'tz-c-men', name: 'Men' },
  { id: 'tz-c-women', name: 'Women' },
  { id: 'tz-c-kids', name: 'Kids' },
  { id: 'tz-c-acc', name: 'Accessories' },
] as const;

const MEN = ['S', 'M', 'L', 'XL', 'XXL'];
const MEN_JK = ['S', 'M', 'L', 'XL'];
const WAIST = ['30', '32', '34', '36', '38'];
const WOMEN = ['XS', 'S', 'M', 'L', 'XL'];
const W_WAIST = ['26', '28', '30', '32', '34'];
const KIDS = ['2-3Y', '4-5Y', '6-7Y', '8-9Y', '10-11Y'];
const BLAZER = ['38', '40', '42', '44'];
const BELT = ['32', '34', '36', '38'];

/** Which supplier the warehouse buys a style from (`SUPPLIERS` key). */
type SupplierKey = 'tiruppur' | 'mumbai' | 'surat';

const s = (
  id: string,
  category: (typeof CATEGORIES)[number]['id'],
  name: string,
  style: string,
  hsn: string,
  price: number,
  mrp: number,
  sizes: string[] | null,
  colours: string[],
  supplier: SupplierKey,
  rate = 5,
): DemoStyle => ({
  id: `tz-${id}`,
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
 * 40 styles, ~430 variants. Tag prices sit either side of the apparel slab
 * (5% up to ₹2,500 taxable per piece, 18% above), never in the band an
 * inclusive price can't be rated in (₹2,626–₹2,950), retail-plan §3.8.
 * "Slim Fit Oxford Shirt" is the demo's catalog item (§7 step 2).
 */
export const STYLES: DemoStyle[] = [
  // Men
  s(
    'oxford',
    'tz-c-men',
    'Slim Fit Oxford Shirt',
    'MOXF01',
    '6205',
    1799,
    1799,
    MEN,
    ['Navy', 'White', 'Sky'],
    'mumbai',
  ),
  s(
    'linen',
    'tz-c-men',
    'Linen Casual Shirt',
    'MLIN02',
    '6205',
    2299,
    2299,
    MEN,
    ['Beige', 'Olive', 'White'],
    'mumbai',
  ),
  s(
    'tee',
    'tz-c-men',
    'Crew Neck Tee',
    'MTEE03',
    '6109',
    699,
    699,
    MEN,
    ['Black', 'White', 'Grey', 'Navy'],
    'tiruppur',
  ),
  s(
    'polo',
    'tz-c-men',
    'Pique Polo',
    'MPOL04',
    '6105',
    1199,
    1299,
    MEN,
    ['Navy', 'Maroon', 'Green'],
    'tiruppur',
  ),
  s(
    'jeans',
    'tz-c-men',
    'Slim Jeans',
    'MJNS05',
    '6203',
    2499,
    2499,
    WAIST,
    ['Indigo', 'Black'],
    'mumbai',
  ),
  s(
    'chino',
    'tz-c-men',
    'Stretch Chinos',
    'MCHN06',
    '6203',
    1999,
    1999,
    WAIST,
    ['Khaki', 'Navy'],
    'mumbai',
  ),
  s(
    'trouser',
    'tz-c-men',
    'Formal Trousers',
    'MTRS07',
    '6203',
    2199,
    2199,
    WAIST,
    ['Charcoal', 'Navy'],
    'mumbai',
  ),
  s(
    'blazer',
    'tz-c-men',
    'Wool Blend Blazer',
    'MBLZ08',
    '6203',
    5999,
    5999,
    BLAZER,
    ['Navy', 'Charcoal'],
    'mumbai',
  ),
  s(
    'bomber',
    'tz-c-men',
    'Bomber Jacket',
    'MBMB09',
    '6201',
    3499,
    3499,
    MEN_JK,
    ['Olive', 'Black'],
    'mumbai',
  ),
  s(
    'kurta',
    'tz-c-men',
    'Cotton Kurta',
    'MKUR10',
    '6211',
    1499,
    1499,
    MEN,
    ['White', 'Mustard', 'Teal'],
    'surat',
  ),
  s(
    'nehru',
    'tz-c-men',
    'Nehru Jacket',
    'MNEH11',
    '6203',
    2599,
    2599,
    MEN_JK,
    ['Black', 'Maroon'],
    'surat',
  ),
  s(
    'hoodie',
    'tz-c-men',
    'Fleece Hoodie',
    'MHOD12',
    '6110',
    1899,
    1899,
    MEN,
    ['Grey', 'Black'],
    'tiruppur',
  ),
  // Women
  s(
    'anarkali',
    'tz-c-women',
    'Anarkali Kurta',
    'WANK21',
    '6204',
    2499,
    2499,
    WOMEN,
    ['Teal', 'Maroon', 'Mustard'],
    'surat',
  ),
  s(
    'straight',
    'tz-c-women',
    'Straight Kurta',
    'WSTK22',
    '6204',
    1299,
    1299,
    WOMEN,
    ['Indigo', 'Peach', 'Olive'],
    'surat',
  ),
  s(
    'palazzo',
    'tz-c-women',
    'Rayon Palazzo',
    'WPLZ23',
    '6204',
    899,
    899,
    ['S', 'M', 'L', 'XL'],
    ['Black', 'White', 'Beige'],
    'surat',
  ),
  s(
    'wjeans',
    'tz-c-women',
    'High Rise Skinny Jeans',
    'WJNS24',
    '6204',
    2299,
    2299,
    W_WAIST,
    ['Indigo', 'Black'],
    'mumbai',
  ),
  s(
    'maxi',
    'tz-c-women',
    'Floral Maxi Dress',
    'WMAX25',
    '6204',
    2599,
    2599,
    ['XS', 'S', 'M', 'L'],
    ['Blue', 'Pink'],
    'mumbai',
  ),
  s(
    'saree',
    'tz-c-women',
    'Banarasi Silk Saree',
    'WSAR26',
    '5007',
    4999,
    4999,
    null,
    ['Red', 'Emerald', 'Gold', 'Navy'],
    'surat',
  ),
  s(
    'top',
    'tz-c-women',
    'Cotton Top',
    'WTOP27',
    '6206',
    999,
    999,
    WOMEN,
    ['White', 'Coral', 'Sage'],
    'mumbai',
  ),
  s(
    'gown',
    'tz-c-women',
    'Sequin Party Gown',
    'WGWN28',
    '6204',
    6499,
    6499,
    ['S', 'M', 'L'],
    ['Black', 'Wine'],
    'mumbai',
  ),
  s(
    'wdenim',
    'tz-c-women',
    'Cropped Denim Jacket',
    'WDNJ29',
    '6202',
    3299,
    3299,
    ['S', 'M', 'L'],
    ['Light', 'Mid'],
    'mumbai',
  ),
  s(
    'legging',
    'tz-c-women',
    'Ankle Leggings',
    'WLEG30',
    '6104',
    499,
    499,
    ['S', 'M', 'L', 'XL', 'XXL'],
    ['Black', 'Navy', 'Maroon', 'Beige'],
    'tiruppur',
  ),
  s(
    'dupatta',
    'tz-c-women',
    'Chiffon Dupatta',
    'WDUP31',
    '6214',
    799,
    799,
    null,
    ['Pink', 'Mustard', 'Teal', 'Ivory'],
    'surat',
  ),
  s(
    'coord',
    'tz-c-women',
    'Linen Co-ord Set',
    'WCRD32',
    '6204',
    2999,
    3299,
    ['S', 'M', 'L'],
    ['Sage', 'Rust'],
    'surat',
  ),
  // Kids
  s(
    'ktee',
    'tz-c-kids',
    'Boys Graphic Tee',
    'KTEE41',
    '6109',
    499,
    499,
    KIDS,
    ['Red', 'Blue'],
    'tiruppur',
  ),
  s(
    'frock',
    'tz-c-kids',
    'Girls Party Frock',
    'KFRK42',
    '6209',
    899,
    999,
    KIDS,
    ['Pink', 'Yellow'],
    'mumbai',
  ),
  s(
    'kjeans',
    'tz-c-kids',
    'Kids Denim',
    'KJNS43',
    '6203',
    999,
    999,
    KIDS,
    ['Indigo'],
    'mumbai',
  ),
  s(
    'kkurta',
    'tz-c-kids',
    'Boys Kurta Set',
    'KKUR44',
    '6211',
    1299,
    1299,
    KIDS,
    ['Cream', 'Blue'],
    'surat',
  ),
  s(
    'lehenga',
    'tz-c-kids',
    'Girls Lehenga Choli',
    'KLEH45',
    '6204',
    2199,
    2199,
    KIDS,
    ['Pink', 'Peach'],
    'surat',
  ),
  s(
    'khoodie',
    'tz-c-kids',
    'Kids Zip Hoodie',
    'KHOD46',
    '6110',
    999,
    999,
    KIDS,
    ['Grey', 'Navy'],
    'tiruppur',
  ),
  // Accessories
  s(
    'belt',
    'tz-c-acc',
    'Leather Belt',
    'ABLT51',
    '4203',
    1299,
    1299,
    BELT,
    ['Brown', 'Black'],
    'mumbai',
    18,
  ),
  s(
    'socks',
    'tz-c-acc',
    'Cotton Socks (3 pairs)',
    'ASCK52',
    '6115',
    399,
    399,
    null,
    ['Black', 'Grey', 'Navy'],
    'tiruppur',
  ),
  s(
    'stole',
    'tz-c-acc',
    'Silk Blend Stole',
    'ASTL53',
    '6214',
    1199,
    1199,
    null,
    ['Ivory', 'Rust', 'Teal'],
    'surat',
  ),
  s(
    'tote',
    'tz-c-acc',
    'Canvas Tote',
    'ATOT54',
    '4202',
    899,
    899,
    null,
    ['Natural', 'Black'],
    'mumbai',
    18,
  ),
  s(
    'wallet',
    'tz-c-acc',
    'Leather Wallet',
    'AWLT55',
    '4202',
    1499,
    1499,
    null,
    ['Brown', 'Black'],
    'mumbai',
    18,
  ),
  s(
    'cap',
    'tz-c-acc',
    'Cotton Baseball Cap',
    'ACAP56',
    '6505',
    599,
    599,
    null,
    ['Navy', 'White', 'Olive'],
    'tiruppur',
  ),
  s(
    'scarf',
    'tz-c-acc',
    'Printed Scarf',
    'ASCF57',
    '6214',
    699,
    699,
    null,
    ['Blue', 'Pink'],
    'surat',
  ),
  s(
    'handkerchief',
    'tz-c-acc',
    'Handkerchiefs (6 pack)',
    'AHDK58',
    '6213',
    299,
    299,
    null,
    ['White', 'Assorted'],
    'tiruppur',
  ),
  s(
    'tie',
    'tz-c-acc',
    'Silk Tie',
    'ATIE59',
    '6215',
    999,
    999,
    null,
    ['Navy', 'Maroon', 'Silver'],
    'mumbai',
  ),
  s(
    'pocketsq',
    'tz-c-acc',
    'Pocket Square',
    'APSQ60',
    '6213',
    499,
    499,
    null,
    ['Ivory', 'Paisley'],
    'mumbai',
  ),
];

/** The blob the warehouse's catalog starts from (styles without variants). */
export function baseMenu(extra: DemoStyle[] = []) {
  return {
    categories: CATEGORIES.map((c, i) => ({
      id: c.id,
      name: c.name,
      requiresKitchen: false,
      isActive: true,
      sortOrder: i,
    })),
    items: [...STYLES, ...extra].map((st) => ({
      id: st.id,
      categoryId: st.category,
      name: st.name,
      price: st.price,
      mrp: st.mrp,
      taxCode: st.hsn,
      customTaxRate: st.rate,
      styleCode: st.style,
      isAvailable: true,
    })),
    modifierGroups: [],
    groups: [],
  };
}

/** RX-41 load styles: 10 sizes × 20 colours = 200 variants each. */
const LOAD_SIZES = [
  'XS',
  'S',
  'M',
  'L',
  'XL',
  'XXL',
  '3XL',
  '4XL',
  '5XL',
  '6XL',
];
const LOAD_COLOURS = [
  'Black',
  'White',
  'Navy',
  'Grey',
  'Olive',
  'Maroon',
  'Beige',
  'Teal',
  'Rust',
  'Mustard',
  'Sky',
  'Pink',
  'Lilac',
  'Mint',
  'Coral',
  'Khaki',
  'Indigo',
  'Charcoal',
  'Ivory',
  'Wine',
];
export const LOAD_STYLE_VARIANTS = LOAD_SIZES.length * LOAD_COLOURS.length;
/** Tag prices of the load styles, all below the ₹2,626–₹2,950 band. */
const LOAD_PRICES = [399, 499, 599, 799, 999, 1199, 1499, 1799, 1999, 2299];

/**
 * RX-41 (pilot readiness load test): filler styles that top each outlet's
 * catalog up to `target` variants (`seed:retail-demo --variants=20000`).
 * Same shape as a real style (size × colour matrix, SKU, EAN-13, stock
 * link) but never bought, transferred or sold in the seeded history, so
 * the demo's figures are the same with or without them.
 */
export function loadStyles(target: number, existing: number): DemoStyle[] {
  const n = Math.max(0, Math.ceil((target - existing) / LOAD_STYLE_VARIANTS));
  const cats = CATEGORIES.map((c) => c.id);
  return Array.from({ length: n }, (_, i) => ({
    id: `tz-load-${i}`,
    category: cats[i % cats.length],
    name: `Core Basic ${String(i + 1).padStart(3, '0')}`,
    style: `LD${String(i + 1).padStart(4, '0')}`,
    hsn: '6109',
    rate: 5,
    price: LOAD_PRICES[i % LOAD_PRICES.length],
    mrp: LOAD_PRICES[i % LOAD_PRICES.length],
    sizes: LOAD_SIZES,
    colours: LOAD_COLOURS,
    supplier: 'mumbai',
  }));
}

/** Size curve: how many of a size sell relative to the middle sizes. */
export function sizeWeight(size: string | undefined): number {
  if (!size) return 1;
  const w: Record<string, number> = {
    XS: 0.5,
    S: 0.8,
    M: 1.25,
    L: 1.25,
    XL: 0.8,
    XXL: 0.45,
    '26': 0.6,
    '28': 1,
    '30': 1.1,
    '32': 1.25,
    '34': 1,
    '36': 0.6,
    '38': 0.4,
    '40': 1.1,
    '42': 1,
    '44': 0.5,
  };
  return w[size] ?? 1;
}

// ── Suppliers and buyers ───────────────────────────────────────────────

export const SUPPLIERS: Record<
  SupplierKey,
  {
    name: string;
    code: string;
    stateCode: string;
    gstin: string;
    city: string;
    pincode: string;
    address: string;
    creditDays: number;
  }
> = {
  tiruppur: {
    name: 'Tiruppur Knit Mills',
    code: 'TKM',
    stateCode: '33',
    gstin: gstin('33AABCT1111K1Z'),
    city: 'Tiruppur',
    pincode: '641604',
    address: '12 Kumar Nagar Industrial Estate',
    creditDays: 45,
  },
  mumbai: {
    name: 'Mumbai Garment House',
    code: 'MGH',
    stateCode: '27',
    gstin: gstin('27AABCM2222G1Z'),
    city: 'Mumbai',
    pincode: '400013',
    address: 'Unit 7, Kamala Mills, Lower Parel',
    creditDays: 30,
  },
  surat: {
    name: 'Surat Silk & Ethnic',
    code: 'SSE',
    stateCode: '24',
    gstin: gstin('24AABCS3333E1Z'),
    city: 'Surat',
    pincode: '395002',
    address: '44 Ring Road Textile Market',
    creditDays: 30,
  },
};

/** Business buyers (B2B invoices): uniforms and corporate gifting. */
export const B2B_BUYERS = [
  {
    key: 'acme',
    outlet: 'andheri',
    name: 'Acme Hospitality Pvt Ltd',
    gstin: gstin('27AABCA4444H1Z'),
    phone: '+919000010001',
    address: {
      street: '9 MIDC Central Road, Andheri East',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400093',
    },
  },
  {
    key: 'deccan',
    outlet: 'pune-phoenix',
    name: 'Deccan Software Services LLP',
    gstin: gstin('27AAFFD5555D1Z'),
    phone: '+919000010002',
    address: {
      street: '3rd Floor, Tower B, Kharadi',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411014',
    },
  },
  {
    key: 'bandra-events',
    outlet: 'bandra',
    name: 'Seaside Events Co',
    gstin: gstin('27AAGCS6666E1Z'),
    phone: '+919000010003',
    address: {
      street: '14 Carter Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      postalCode: '400050',
    },
  },
  {
    key: 'sabarmati',
    outlet: 'ahmedabad',
    name: 'Sabarmati Schools Trust',
    gstin: gstin('24AAATS7777S1Z'),
    phone: '+919000010004',
    address: {
      street: '2 Ashram Road',
      city: 'Ahmedabad',
      state: 'Gujarat',
      postalCode: '380014',
    },
  },
] as const;

/** Deterministic RNG (mulberry32): the same seed builds the same chain. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}
export type Rng = ReturnType<typeof rng>;

// ── The RX-15 demo as a seed spec ───────────────────────────────────────

const CUSTOMER_FIRST = [
  'Aditi',
  'Rohit',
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
];

/** RX-15 features of an outlet (a warehouse never sells: no Promotions). */
function trendzFeatures(o: DemoOutlet): string[] {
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
    // QA ACC-1 / HQ-1: Books for the accountant, and brand offers that
    // actually apply at the till (Enterprise coverage allows both).
    'accounting-ledgers',
    ...(o.kind === 'store' ? ['promotions'] : []),
  ];
}

/** The RX-15 "Trendz Fashion" demo (pos_test only). */
export const TRENDZ: DemoSpec = {
  label: 'Trendz demo',
  prefix: DEMO_PREFIX,
  version: DEMO_SEED_VERSION,
  marker: 'retail-demo',
  tz: TZ,
  historyDays: HISTORY_DAYS,
  rngSeed: 20261031,
  id: demoId,
  franchise: {
    ...FRANCHISE,
    description: 'Demo clothing chain (pos_test seed, RX-15)',
  },
  legalName: 'Trendz Fashion Retail Pvt Ltd',
  tradeName: 'Trendz Fashion',
  pan: PAN,
  outlets: OUTLETS,
  owner: { seeded: OWNER },
  chainUsers: [{ user: ACCOUNTANT, role: 'accountant' }],
  areaManagers: (['mumbai', 'west'] as const).map((area) => ({
    user: AREA_MANAGERS[area],
    area,
  })),
  outletTeam,
  contact: (o, i) => ({
    phone: `+9190000${String(20000 + i).padStart(5, '0')}`,
    email: `${DEMO_PREFIX}.${o.key.replace(/-/g, '')}@example.test`,
  }),
  categories: CATEGORIES,
  styles: STYLES,
  suppliers: SUPPLIERS,
  buyers: B2B_BUYERS,
  customers: {
    perStore: 24,
    first: CUSTOMER_FIRST,
    last: CUSTOMER_LAST,
    // +91 90000 0xxxx: a made-up test range, unique per outlet.
    phone: (si, i) => `+9190000${String(si * 100 + i).padStart(5, '0')}`,
  },
  catalog: 'outlet',
  features: trendzFeatures,
  directBuy: ['ahmedabad'],
  laterTransfers: [
    {
      key: 'trendz-later-bandra',
      from: 'dc',
      to: 'bandra',
      styleId: 'tz-anarkali',
      qty: 2,
      stage: 'discrepancy',
      note: 'Anarkali top-up',
      at: { daysAgo: 6, hh: 9, mm: 30 },
    },
    {
      key: 'trendz-later-pune',
      from: 'pune-fc',
      to: 'pune-phoenix',
      styleId: 'tz-kurta',
      sizes: ['M', 'L'],
      qty: 1,
      stage: 'received',
      note: 'Weekend demand at Phoenix',
      at: { daysAgo: 10, hh: 18 },
    },
    {
      key: 'trendz-later-andheri',
      from: 'dc',
      to: 'andheri',
      styleId: 'tz-oxford',
      qty: 2,
      stage: 'in_transit',
      note: 'Oxford shirts for the weekend',
    },
    {
      key: 'trendz-later-thane',
      from: 'dc',
      to: 'thane',
      styleId: 'tz-jeans',
      qty: 2,
      stage: 'requested',
      note: 'Jeans running low',
    },
  ],
  topUpStyle: 'tz-oxford',
  directGrnStyle: 'tz-socks',
  b2bStyles: ['tz-polo', 'tz-tee', 'tz-oxford'],
  billsPerDay: 7,
  dayFactor: (_day, weekday) =>
    weekday === 0 || weekday === 6 ? 1.5 : weekday === 5 ? 1.15 : 1,
  scheme: { code: 'FESTIVE10', reason: 'Festive sale scheme' },
  extras: false,
};
