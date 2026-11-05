import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  INDIAN_PINCODE_PATTERN,
  isStoredLocationSource,
  isWarehouse,
  resolveBusinessPalette,
  storedAccuracyM,
} from '@ocopus/domain';
import { CloudinaryService } from 'src/lib/common/upload';

/**
 * CH-3: how a business row's address, contact, logo and settings columns are
 * written, shared by `BusinessService.create`, `update` and `updateSettings`.
 */

/** The business with `settings.palette` filled in (default `luna`). */
export function withPalette<T extends { settings: unknown }>(business: T): T {
  const settings = (business.settings ?? {}) as Record<string, unknown>;
  return {
    ...business,
    settings: {
      ...settings,
      palette: resolveBusinessPalette(settings.palette),
    },
  };
}

/** RX-08: a warehouse has no public order board (no guest surface). */
export function assertNoWarehouseBoard(
  businessKind: string | null | undefined,
  display: { publicBoard?: unknown } | undefined,
): void {
  if (isWarehouse(businessKind) && display?.publicBoard === true) {
    throw new ConflictException({
      code: 'WAREHOUSE_NO_SALES',
      message: 'This business is a warehouse, so it has no public order board.',
    });
  }
}

/** The address fields the create and update DTOs carry. */
export interface AddressInput {
  street?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  lat?: number;
  lng?: number;
  /** MAP-3: how the pin was set; see `locationColumns`. */
  source?: string;
  accuracyM?: number;
}

/** The contact fields the create and update DTOs carry. */
export interface ContactInput {
  email?: string;
  phone?: string;
  website?: string;
}

/**
 * Both coordinates, or null (a lone coordinate is no point). CH-3b: a
 * coordinate of exactly 0 is a real one (the equator, the prime meridian);
 * only a missing one means "no point". Ranges are checked by `AddressDto`.
 */
function coordinatesOf(address: AddressInput) {
  if (address.lat == null || address.lng == null) return null;
  return { lat: address.lat, lng: address.lng };
}

/** The stored `address` JSON: blanks for missing parts, coordinates or null. */
export function addressRecord(address: AddressInput) {
  return {
    street: address.street,
    city: address.city || '',
    state: address.state || '',
    country: address.country,
    postalCode: address.postalCode || '',
    coordinates: coordinatesOf(address),
  };
}

/**
 * MAP-3: the `location_source` / `location_accuracy_m` columns written with
 * every address, so they always describe the pin the same write stores: no
 * pin = both null; a pin without a known source = null ("unknown"); an
 * accuracy only for a GPS fix. Writing the address without them (an older
 * caller) resets them, which is right: the pin may have changed.
 */
export function locationColumns(address: AddressInput): {
  locationSource: string | null;
  locationAccuracyM: number | null;
} {
  if (!coordinatesOf(address)) {
    return { locationSource: null, locationAccuracyM: null };
  }
  const source = isStoredLocationSource(address.source) ? address.source : null;
  return {
    locationSource: source,
    locationAccuracyM: storedAccuracyM(source, address.accuracyM),
  };
}

/** The stored `contact` JSON: a missing website is null. */
export function contactRecord(contact: ContactInput) {
  return {
    email: contact.email,
    phone: contact.phone,
    website: contact.website || null,
  };
}

/** An Indian address with a postcode that isn't six digits. */
function hasBadIndianPincode(address: AddressInput): boolean {
  if (address.country?.toUpperCase() !== 'IN') return false;
  return (
    !!address.postalCode && !INDIAN_PINCODE_PATTERN.test(address.postalCode)
  );
}

/** India-only launch (Q71): an Indian address carries a 6-digit pincode. */
export function assertIndianPincode(address: AddressInput): void {
  if (hasBadIndianPincode(address)) {
    throw new BadRequestException(
      'Enter a 6-digit pincode (for example 400001).',
    );
  }
}

/**
 * A base64 logo goes to Cloudinary and its URL is stored; anything else is
 * stored as sent. Upload failures propagate: silently dropping the logo
 * returned 200 while the image vanished, which is indistinguishable from a
 * rendering bug on the client.
 */
export async function uploadLogoIfData<T extends string | undefined>(
  cloudinary: CloudinaryService,
  logo: T,
): Promise<string | T> {
  if (!logo?.startsWith('data:')) return logo;
  const uploadResult = await cloudinary.uploadImage(logo, 'business-logos');
  return uploadResult.url;
}

/**
 * The `currency` / `timezone` columns mirrored from a settings blob.
 * Analytics and cross-tenant aggregation read the columns; the blob stays
 * for backward compat. Read from the merged result so a partial update that
 * omits currency leaves the column alone.
 */
export function settingsColumns(settings: Record<string, unknown>): {
  currency?: string;
  timezone?: string;
} {
  return {
    ...(typeof settings.currency === 'string'
      ? { currency: settings.currency }
      : {}),
    ...(typeof settings.timezone === 'string'
      ? { timezone: settings.timezone }
      : {}),
  };
}
