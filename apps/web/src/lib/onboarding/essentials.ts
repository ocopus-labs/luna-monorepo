import {
  INDIAN_PINCODE_PATTERN,
  LAUNCH_CONFIG,
  RESTAURANT_SUBTYPES,
  findIndianState,
  isLaunchBusinessType,
  offeredBusinessTypes,
  type BusinessType,
  type LaunchFlags,
  type StoredLocationSource,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { businessTypeLabel as typeLabel } from '$lib/settings/feature-labels';
import { publicEnv } from '$lib/env';

/**
 * The rollout switches for the types offered: retail is offered unless
 * `PUBLIC_LAUNCH_RETAIL=off` (RX-19 switch; RX-41 made it default on).
 */
export function launchFlags(): LaunchFlags {
  return { retail: publicEnv().PUBLIC_LAUNCH_RETAIL !== 'off' };
}

/** Plain-language type copy for the picker (labels stay the domain's, in the UI language). */
const TYPE_BLURBS: Partial<Record<BusinessType, () => string>> = {
  restaurant: m.onboarding_type_blurb_restaurant,
  cafe: m.onboarding_type_blurb_cafe,
  bar: m.onboarding_type_blurb_bar,
  food_truck: m.onboarding_type_blurb_food_truck,
  retail: m.onboarding_type_blurb_retail,
};

/** The launch types for the picker; call in markup or a `$derived` (i18n). */
export function launchTypeOptions(flags: LaunchFlags = launchFlags()) {
  return offeredBusinessTypes(flags).map((type) => ({
    value: type,
    label: typeLabel(type),
    description: TYPE_BLURBS[type]?.() ?? '',
  }));
}

const SUBTYPE_LABELS: Readonly<Record<string, () => string>> = {
  'fine-dining': m.onboarding_subtype_fine_dining,
  'casual-dining': m.onboarding_subtype_casual_dining,
  'quick-service': m.onboarding_subtype_quick_service,
  'fast-food': m.onboarding_subtype_fast_food,
  buffet: m.onboarding_subtype_buffet,
  'cloud-kitchen': m.onboarding_subtype_cloud_kitchen,
};

/** Restaurant styles for the picker; call in markup or a `$derived` (i18n). */
export function restaurantSubtypeOptions() {
  return Object.values(RESTAURANT_SUBTYPES).map((value) => ({
    value,
    label: SUBTYPE_LABELS[value]?.() ?? value,
  }));
}

/** "Restaurant", "रेस्टोरेंट", … */
export function businessTypeLabel(type: string): string {
  return typeLabel(type);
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
  /** MAP-3: the outlet's pin and how it was set (the draft keeps them too). */
  pin: { lat: number; lng: number } | null;
  pinSource: StoredLocationSource | null;
  pinAccuracyM: number | null;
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
    pin: null,
    pinSource: null,
    pinAccuracyM: null,
    phone: '',
    timezone: LAUNCH_CONFIG.defaultTimezone,
  };
}

export const rules = {
  name: (v: string) => {
    const t = v.trim();
    if (!t) return m.onboarding_rule_name_empty();
    if (t.length < 2) return m.onboarding_rule_min_two();
    if (t.length > 100) return m.onboarding_rule_max_100();
    return null;
  },
  // The schema's launch filter: a forged type outside the launch list is refused client-side.
  type: (v: string) =>
    isLaunchBusinessType(v, LAUNCH_CONFIG, launchFlags()) ? null : m.onboarding_rule_type(),
  description: (v: string) => (v.length > 500 ? m.onboarding_rule_max_500() : null),
  city: (v: string) => (v.trim() ? null : m.onboarding_rule_city()),
  state: (v: string) => (findIndianState(v) ? null : m.onboarding_rule_state()),
  pincode: (v: string) => {
    const t = v.trim();
    if (!t) return m.onboarding_rule_pincode_empty();
    return INDIAN_PINCODE_PATTERN.test(t) ? null : m.onboarding_rule_pincode_bad();
  },
  phone: (v: string) => {
    const digits = v.replace(/[\s()-]/g, '');
    if (!digits) return null;
    return /^(\+91)?[0-9]{10,11}$/.test(digits) ? null : m.onboarding_rule_phone();
  },
  timezone: (v: string) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: v });
      return null;
    } catch {
      return m.onboarding_rule_timezone();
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
    ...(z === first ? { hint: m.onboarding_ist_hint() } : {}),
  }));
}

/**
 * Shrink a picked image to fit 512 × 512 and encode it as WebP (falls back
 * to PNG), so a phone photo doesn't become a multi-megabyte data URL. No
 * crop step: the logo keeps its aspect ratio.
 */
export async function imageToDataUrl(file: File, max = 512): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error(m.onboarding_image_type());
  if (file.size > 5 * 1024 * 1024) throw new Error(m.onboarding_image_size());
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
