import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { SettingsSection } from '@ocopus/domain';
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
  settingsColumns,
  uploadLogoIfData,
} from './business-records';

/**
 * CH-3: the per-section steps of `BusinessService.update` (identity
 * columns, address, contact, logo, nested settings) and `updateSettings`
 * (section versions, key-by-key merges). The service owns the transaction.
 */

/**
 * The columns an update writes from its identity, address, contact and logo
 * fields. `status` is deliberately absent: it is platform-admin state
 * (suspension, deletion) and is rejected by UpdateBusinessDto (IDT-03).
 */
export async function updateColumns(
  cloudinary: CloudinaryService,
  dto: UpdateBusinessDto,
): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = {};
  if (dto.name) data.name = dto.name;
  if (dto.type) data.type = dto.type;
  if (dto.description !== undefined) data.description = dto.description;
  if (dto.logo) data.logo = await uploadLogoIfData(cloudinary, dto.logo);
  if (dto.address) {
    assertIndianPincode(dto.address);
    data.address = addressRecord(dto.address);
  }
  if (dto.contact) data.contact = contactRecord(dto.contact);
  return data;
}

/**
 * Identity = what the General › Identity form edits. A type change or a
 * nested settings write from older callers isn't identity.
 */
export function isIdentityChange(dto: UpdateBusinessDto): boolean {
  return [dto.name, dto.description, dto.address, dto.contact].some(
    (field) => field !== undefined,
  );
}

export function assertExpectedVersionScope(
  dto: UpdateBusinessDto,
  touchesIdentity: boolean,
): void {
  if (dto.expectedVersion !== undefined && !touchesIdentity) {
    throw new BadRequestException(
      'expectedVersion applies to identity fields (name, description, address, contact).',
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
