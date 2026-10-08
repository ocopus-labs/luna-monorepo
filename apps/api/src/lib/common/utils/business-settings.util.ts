import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  SETTINGS_SECTIONS,
  settingsVersionOf,
  type SettingsSection,
} from '@ocopus/domain';
import type { Prisma } from '@prisma/client';

/**
 * Safe writes to `Restaurant.settings`.
 *
 * `settings` is one JSON blob shared by many screens (general settings,
 * payment methods and credentials, UPI, GST/tax, loyalty, ordering, online
 * ordering). Every writer used to read the blob, change its own key and write
 * the whole blob back, so two saves in parallel (payment methods + UPI, say)
 * each wrote a blob that lacked the other's change: the last one won and the
 * other was silently lost.
 *
 * Every writer now does its read-modify-write inside a transaction that first
 * takes the business row lock, so concurrent writers serialise and each one
 * merges into the blob the previous one committed.
 */

export type BusinessSettings = Record<string, any>;

type SettingsTx = Pick<
  Prisma.TransactionClient,
  'restaurant' | '$queryRawUnsafe'
>;

/**
 * Lock the business row (`SELECT … FOR UPDATE`) and read its settings. Call
 * inside `prisma.$transaction`, then write the merged blob with
 * `tx.restaurant.update` in the same transaction.
 */
export async function readSettingsForUpdate(
  tx: SettingsTx,
  restaurantId: string,
): Promise<BusinessSettings> {
  await tx.$queryRawUnsafe(
    'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
    restaurantId,
  );
  const row = await tx.restaurant.findUnique({
    where: { id: restaurantId },
    select: { settings: true },
  });
  if (!row) throw new NotFoundException('Business not found');
  return { ...((row.settings ?? {}) as BusinessSettings) };
}

/**
 * Optimistic concurrency per settings section (PRD 16, BE-SET-02).
 *
 * The row lock above stops two writers from losing each other's keys, but it
 * cannot stop the second of two people editing the *same* section from
 * silently overwriting the first: both forms loaded version N, both save. Each
 * versioned write bumps `settings.versions[section]`; a save that carries the
 * version it loaded (`expectedVersion`) is refused with 409 SETTINGS_CONFLICT
 * when the section moved on in between. Saves without a version still bump it
 * (older clients, onboarding), so a versioned editor sees their change too.
 */
export function assertSettingsVersion(
  settings: BusinessSettings,
  section: SettingsSection,
  expectedVersion: number | undefined,
): void {
  if (expectedVersion === undefined || expectedVersion === null) return;
  const currentVersion = settingsVersionOf(settings, section);
  if (currentVersion !== expectedVersion) {
    throw new ConflictException({
      code: 'SETTINGS_CONFLICT',
      message:
        'Someone else saved these settings since you opened them. Reload to see their changes, then try again.',
      details: { section, currentVersion },
    });
  }
}

/** The settings blob with each section's version bumped by one. */
export function bumpSettingsVersions(
  settings: BusinessSettings,
  sections: readonly SettingsSection[],
): BusinessSettings {
  if (sections.length === 0) return settings;
  const versions: Record<string, number> = {};
  for (const s of SETTINGS_SECTIONS) {
    const v = settingsVersionOf(settings, s);
    if (v > 0) versions[s] = v;
  }
  for (const s of new Set(sections)) {
    versions[s] = settingsVersionOf(settings, s) + 1;
  }
  return { ...settings, versions };
}

/**
 * A business row safe to send to a client (BE-SET-05): without
 * `settings.paymentCredentials`, which holds the gateway secrets (encrypted,
 * but ciphertext is still a secret) and is read only through the masked
 * `GET …/payment-credentials`. Every business response goes through this.
 */
export function withoutSecrets<T>(business: T): T {
  if (!business || typeof business !== 'object') return business;
  const row = business as Record<string, unknown>;
  const settings = row.settings;
  if (
    !settings ||
    typeof settings !== 'object' ||
    !('paymentCredentials' in settings)
  ) {
    return business;
  }
  const { paymentCredentials: _secret, ...rest } = settings as Record<
    string,
    unknown
  >;
  return { ...row, settings: rest } as T;
}
