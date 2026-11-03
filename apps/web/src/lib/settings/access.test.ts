import { describe, expect, it } from 'vitest';
import {
  RAIL_ITEMS,
  paymentsLabel,
  visibleRail,
  type SectionAccess,
  type SettingsAccess,
  type SettingsSectionId,
} from './access';

/** Every section readable; QR ordering as given. */
function access(qr: boolean): SettingsAccess {
  const open: SectionAccess = { read: true, reason: null, write: true };
  const sections = Object.fromEntries(RAIL_ITEMS.map((i) => [i.id, open])) as Record<
    SettingsSectionId,
    SectionAccess
  >;
  return {
    role: 'business_owner',
    isOwner: true,
    billingInvoices: true,
    billingDetailsWrite: true,
    sections,
    identityWrite: true,
    logoWrite: true,
    defaultsWrite: true,
    credentialsVerify: true,
    credentialsDelete: true,
    qrOrdering: qr ? open : { read: false, reason: 'feature_disabled', write: false },
    typeChange: true,
    apiKeysCreate: true,
    apiKeysPlan: true,
    graceReadOnly: false,
    readiness: true,
    taxRead: true,
    enabledFeatures: [],
  };
}

const ids = (groups: ReturnType<typeof visibleRail>) =>
  groups.flatMap((g) => g.items.map((i) => i.id));

describe('settings rail by vertical (UI-4f)', () => {
  it('a restaurant keeps the order board', () => {
    expect(ids(visibleRail(access(true), 'restaurant'))).toContain('order-board');
  });

  it('a shop or a salon does not see the order board; nothing else is hidden', () => {
    for (const vertical of ['retail', 'services', 'default'] as const) {
      const shown = ids(visibleRail(access(false), vertical));
      expect(shown).not.toContain('order-board');
      expect(shown).toHaveLength(RAIL_ITEMS.length - 1);
    }
  });

  it('names the UPI section by what it holds', () => {
    expect(paymentsLabel(access(true))).toBe('UPI and QR ordering');
    expect(paymentsLabel(access(false))).toBe('UPI payments');
    const item = visibleRail(access(false), 'retail')
      .flatMap((g) => g.items)
      .find((i) => i.id === 'payments');
    expect(item?.label).toBe('UPI payments');
  });
});
