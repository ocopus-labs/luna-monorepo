import {
  BUSINESS_TYPE_CONFIG,
  INDIAN_PINCODE_PATTERN,
  LAUNCH_CONFIG,
  RESTAURANT_SUBTYPES,
  findIndianState,
  isLaunchBusinessType,
  type BusinessType,
} from '@ocopus/domain/browser';

/** Plain-language type copy for the picker (labels stay the domain's). */
const TYPE_BLURBS: Partial<Record<BusinessType, string>> = {
  restaurant: 'Dine-in, takeaway and delivery, with tables and a kitchen',
  cafe: 'Coffee, snacks and quick counter service',
  bar: 'Drinks first, food alongside, tabs at the table',
  food_truck: 'Street food on the move, counter orders only',
};

export const LAUNCH_TYPE_OPTIONS = LAUNCH_CONFIG.launchBusinessTypes.map((type) => ({
  value: type,
  label: BUSINESS_TYPE_CONFIG[type].label,
  description: TYPE_BLURBS[type] ?? BUSINESS_TYPE_CONFIG[type].description,
}));

const SUBTYPE_LABELS: Record<string, string> = {
  'fine-dining': 'Fine dining',
  'casual-dining': 'Casual dining',
  'quick-service': 'Quick service (QSR)',
  'fast-food': 'Fast food',
  buffet: 'Buffet',
  'cloud-kitchen': 'Cloud kitchen (delivery only)',
};

export const RESTAURANT_SUBTYPE_OPTIONS = Object.values(RESTAURANT_SUBTYPES).map((value) => ({
  value,
  label: SUBTYPE_LABELS[value] ?? value,
}));

export function businessTypeLabel(type: string): string {
  return BUSINESS_TYPE_CONFIG[type as BusinessType]?.label ?? type;
}

/** The essentials form, also the shape of the pre-create draft (ONB-FR-25). No logo: too big for storage. */
export interface EssentialsDraft {
  name: string;
  type: string;
  subType: string;
  description: string;
  street: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
  timezone: string;
}

export function emptyEssentials(): EssentialsDraft {
  return {
    name: '',
    type: '',
    subType: '',
    description: '',
    street: '',
    city: '',
    state: '',
    pincode: '',
    phone: '',
    timezone: LAUNCH_CONFIG.defaultTimezone,
  };
}

export const rules = {
  name: (v: string) => {
    const t = v.trim();
    if (!t) return 'Enter the name customers know you by.';
    if (t.length < 2) return 'Use at least 2 characters.';
    if (t.length > 100) return 'Use 100 characters or fewer.';
    return null;
  },
  // The schema's launch filter: a forged type outside the launch list is refused client-side.
  type: (v: string) => (isLaunchBusinessType(v) ? null : 'Choose what kind of business this is.'),
  description: (v: string) => (v.length > 500 ? 'Use 500 characters or fewer.' : null),
  city: (v: string) => (v.trim() ? null : 'Enter the city.'),
  state: (v: string) => (findIndianState(v) ? null : 'Choose the state or union territory.'),
  pincode: (v: string) => {
    const t = v.trim();
    if (!t) return 'Enter the 6-digit pincode.';
    return INDIAN_PINCODE_PATTERN.test(t) ? null : 'Pincodes have 6 digits and don’t start with 0.';
  },
  phone: (v: string) => {
    const digits = v.replace(/[\s()-]/g, '');
    if (!digits) return null;
    return /^(\+91)?[0-9]{10,11}$/.test(digits)
      ? null
      : 'Enter a 10-digit number, like 98450 12345.';
  },
  timezone: (v: string) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v });
      return null;
    } catch {
      return 'Choose a time zone from the list.';
    }
  },
};

/** IANA zones for the picker, India first. */
export function timezoneOptions(): { value: string; label: string; hint?: string }[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [LAUNCH_CONFIG.defaultTimezone];
  }
  const first = LAUNCH_CONFIG.defaultTimezone;
  return [first, ...zones.filter((z) => z !== first)].map((z) => ({
    value: z,
    label: z.replace(/_/g, ' '),
    ...(z === first ? { hint: 'India Standard Time (UTC+05:30)' } : {}),
  }));
}

/**
 * Shrink a picked image to fit 512 × 512 and encode it as WebP (falls back
 * to PNG), so a phone photo doesn't become a multi-megabyte data URL. No
 * crop step: the logo keeps its aspect ratio.
 */
export async function imageToDataUrl(file: File, max = 512): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (PNG, JPG or WebP).');
  if (file.size > 5 * 1024 * 1024) throw new Error('Choose an image smaller than 5 MB.');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const webp = canvas.toDataURL('image/webp', 0.85);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
}
