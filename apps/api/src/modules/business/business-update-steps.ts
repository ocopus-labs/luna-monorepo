import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeFssaiNumber, type SettingsSection } from '@ocopus/domain';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  type BusinessSettings,
} from 'src/lib/common/utils/business-settings.util';
import { CloudinaryService } from 'src/lib/common/upload';
import { UpdateBusinessDto } from './dto';
import {
  addressRecord,
  assertIndianPincode,
  contactRecord,
  locationColumns,
  settingsColumns,
} from './business-records';

/**
 * CH-3: the per-section steps of `BusinessService.update` (identity
 * columns, address, contact, logo, nested settings) and `updateSettings`
 * (section versions, key-by-key merges). The service owns the transaction.
 */

/**
 * CH-3b: every refusal an update can make before its transaction opens
 * (expectedVersion scope, Indian pincode, nested settings shape). Runs
 * before the logo upload, so a refused request leaves no orphaned asset.
 * Returns the nested settings sections the write bumps.
 */
export function validateUpdate(
  dto: UpdateBusinessDto,
  touchesIdentity: boolean,
  prepareSections: (settings: Record<string, unknown>) => SettingsSection[],
): SettingsSection[] {
  assertExpectedVersionScope(dto, touchesIdentity);
  fssaiUpdateOf(dto.fssaiNumber);
  if (dto.address) assertIndianPincode(dto.address);
  // A nested `settings` write gets the same checks and version bumps as
  // `PATCH …/settings` (BE-SET-06), without a version check of its own.
  return dto.settings
    ? prepareSections(dto.settings as unknown as Record<string, unknown>)
    : [];
}

/**
 * The columns an update writes from its identity, address, contact and logo
 * fields. `status` is deliberately absent: it is platform-admin state
 * (suspension, deletion) and is rejected by UpdateBusinessDto (IDT-03).
 * `logo` is the value to store (an uploaded logo's URL, already resolved).
 */
export function updateColumns(
  dto: UpdateBusinessDto,
  logo: string | undefined,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (dto.name) data.name = dto.name;
  if (dto.type) data.type = dto.type;
  if (dto.description !== undefined) data.description = dto.description;
  if (logo) data.logo = logo;
  if (dto.address) {
    data.address = addressRecord(dto.address);
    Object.assign(data, locationColumns(dto.address));
  }
  if (dto.contact) data.contact = contactRecord(dto.contact);
  return data;
}

/** A logo ready to store, and the asset to delete if the write fails. */
export interface PreparedLogo {
  value: string | undefined;
  uploadedPublicId?: string;
}

/**
 * CH-3b: a base64 logo is uploaded (last, after every validation) and its
 * public id kept so the caller can delete it when the transaction fails;
 * anything else is stored as sent.
 */
export async function prepareLogo(
  cloudinary: CloudinaryService,
  logo: string | undefined,
): Promise<PreparedLogo> {
  if (!logo?.startsWith('data:')) return { value: logo };
  const uploaded = await cloudinary.uploadImage(logo, 'business-logos');
  return { value: uploaded.url, uploadedPublicId: uploaded.publicId };
}

/**
 * Identity = what the General › Identity form edits. A type change or a
 * nested settings write from older callers isn't identity.
 */
export function isIdentityChange(dto: UpdateBusinessDto): boolean {
  return [
    dto.name,
    dto.description,
    dto.address,
    dto.contact,
    dto.fssaiNumber,
  ].some((field) => field !== undefined);
}

/**
 * CQ-16: the FSSAI number an update stores (`businessInfo.fssaiNumber`):
 * 14 digits once spaces and dashes are removed, or null to clear it
 * (`null`/`''`); undefined when the update doesn't touch it. The DTO checks
 * the same for HTTP; this covers every other caller.
 */
export function fssaiUpdateOf(
  value: string | null | undefined,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value.trim() === '') return null;
  const number = normalizeFssaiNumber(value);
  if (!number) {
    throw new BadRequestException(
      'Enter the 14-digit FSSAI licence or registration number.',
    );
  }
  return number;
}

/** CQ-16: `businessInfo` with the FSSAI number set or cleared, other keys kept. */
export function withFssaiNumber(
  businessInfo: unknown,
  fssai: string | null,
): Prisma.InputJsonValue {
  const info =
    businessInfo &&
    typeof businessInfo === 'object' &&
    !Array.isArray(businessInfo)
      ? { ...(businessInfo as Record<string, unknown>) }
      : {};
  if (fssai) info.fssaiNumber = fssai;
  else delete info.fssaiNumber;
  return info as Prisma.InputJsonValue;
}

export function assertExpectedVersionScope(
  dto: UpdateBusinessDto,
  touchesIdentity: boolean,
): void {
  if (dto.expectedVersion !== undefined && !touchesIdentity) {
    throw new BadRequestException(
      'expectedVersion applies to identity fields (name, description, address, contact, fssaiNumber).',
    );
  }
}

/** The before-row a currency change and the warehouse check read. */
export function readCatalogBefore(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<{
  currency: string;
  franchiseId: string | null;
  businessKind: string;
} | null> {
  return tx.business.findUnique({
    where: { id },
    select: { currency: true, franchiseId: true, businessKind: true },
  });
}

/** The locked row an update reads before writing (CH-3b). */
export interface UpdateBefore {
  currency: string;
  franchiseId: string | null;
  businessKind: string;
  type: string;
  enabledFeatures: string[];
}

/**
 * The row as committed, read under the update's row lock: a currency change
 * (LOC-1) compares against it, and a type change revalidates its features
 * from it in the same transaction (CH-3b).
 */
export function readUpdateBefore(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<UpdateBefore | null> {
  return tx.business.findUnique({
    where: { id },
    select: {
      currency: true,
      franchiseId: true,
      businessKind: true,
      type: true,
      enabledFeatures: true,
    },
  });
}

/** The type an update moves the locked row to, or null when it stays. */
export function changedType(
  before: UpdateBefore | null,
  newType: string | undefined,
): string | null {
  if (!newType) return null;
  return before?.type === newType ? null : newType;
}

/**
 * A nested `settings` write merged into the blob as committed, its sections'
 * versions bumped, and the currency/timezone columns mirrored from the
 * merged result.
 */
export function nestedSettingsUpdate(
  currentSettings: BusinessSettings,
  settings: NonNullable<UpdateBusinessDto['settings']>,
  nestedSections: SettingsSection[],
): Record<string, unknown> {
  const mergedSettings = bumpSettingsVersions(
    {
      ...currentSettings,
      ...settings,
      taxRate:
        settings.taxRate ||
        (currentSettings.taxRate as string | undefined) ||
        '0',
    },
    nestedSections,
  );
  return { settings: mergedSettings, ...settingsColumns(mergedSettings) };
}

/** Every touched section's expected version matches (BE-SET-02). */
export function assertSectionVersions(
  currentSettings: BusinessSettings,
  sections: SettingsSection[],
  expectedVersions: unknown,
): void {
  const expected = expectedVersions as
    Record<string, number | undefined> | undefined;
  for (const section of new Set(sections)) {
    assertSettingsVersion(currentSettings, section, expected?.[section]);
  }
}

/**
 * Sections merged key by key rather than replaced: a save of the `display`
 * switch alone must not reset the ready window (BE-PUB-01); RX-14 `labels`
 * too (the size chart is replaced whole); `privacy` too (clearing the phone
 * must not drop the email).
 */
const KEYWISE_SECTIONS = ['display', 'labels', 'privacy'] as const;

/** The stored section with the change's defined keys on top. */
function mergeSection(before: unknown, change: object): object {
  return {
    ...(before && typeof before === 'object' ? before : {}),
    ...Object.fromEntries(
      Object.entries(change).filter(([, v]) => v !== undefined),
    ),
  };
}

/** A `PATCH …/settings` change set merged into the stored blob. */
export function mergeSettingsChanges(
  currentSettings: BusinessSettings,
  changes: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...currentSettings, ...changes };
  for (const key of KEYWISE_SECTIONS) {
    const change = changes[key];
    if (change !== undefined) {
      merged[key] = mergeSection(currentSettings[key], change as object);
    }
  }
  return merged;
}
