import { describe, expect, it } from 'vitest';
import { loyaltyBlock, loyaltyTabs, type LoyaltyAccess, type LoyaltyPage } from './access';
import { campaignsTabs, type CampaignsAccess, type CampaignsPage } from '../campaigns/access';

const page: LoyaltyPage = {
  businessId: 'b',
  businessName: 'Masala Junction',
  tenant: '/restaurant/masala',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  role: 'owner',
  noun: 'customers',
};
const owner: LoyaltyAccess = {
  featureOn: true,
  planLocked: false,
  overview: true,
  overviewReason: null,
  topMembers: true,
  tiers: true,
  tiersReason: null,
  editTiers: true,
  promotions: true,
  promotionsReason: null,
  managePromotions: true,
  settings: true,
  canEnableFeature: true,
  graceReadOnly: false,
};

describe('loyalty gate and tabs (UI-4e)', () => {
  it('an open area has three tabs, the current one marked', () => {
    const tabs = loyaltyTabs(page, owner, 'tiers');
    expect(tabs.map((t) => t.href)).toEqual([
      '/restaurant/masala/loyalty',
      '/restaurant/masala/loyalty/tiers',
      '/restaurant/masala/loyalty/promotions',
    ]);
    expect(tabs.find((t) => t.current)?.href).toBe('/restaurant/masala/loyalty/tiers');
  });

  it('a closed area has no tabs, one block: plan before off before role', () => {
    expect(loyaltyTabs(page, { ...owner, featureOn: false }, 'overview')).toEqual([]);
    expect(loyaltyBlock({ ...owner, planLocked: true, featureOn: false }, 'tiers')).toBe('plan');
    expect(loyaltyBlock({ ...owner, featureOn: false }, 'tiers')).toBe('off');
    expect(loyaltyBlock({ ...owner, overview: false }, 'overview')).toBe('role');
    expect(loyaltyBlock(owner, 'promotions')).toBeNull();
  });

  it('STAFF keep the tabs they can read, plus the one they opened', () => {
    const staff = { ...owner, overview: false, topMembers: false, settings: false };
    expect(loyaltyTabs(page, staff, 'tiers').map((t) => t.href)).toEqual([
      '/restaurant/masala/loyalty/tiers',
      '/restaurant/masala/loyalty/promotions',
    ]);
  });
});

describe('campaigns tabs (UI-4e)', () => {
  const cpage: CampaignsPage = {
    businessId: 'b',
    businessName: 'Masala Junction',
    tenant: '/restaurant/masala',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  };
  const access: CampaignsAccess = {
    read: true,
    reason: null,
    graceReadOnly: false,
    create: true,
    send: true,
    segments: true,
    createSegment: true,
    settings: true,
    editSettings: true,
    canEnableFeature: true,
    loyalty: true,
  };
  it('names the settings tab plainly and hides every tab when closed', () => {
    const tabs = campaignsTabs(cpage, access, 'settings');
    expect(tabs.map((t) => t.label)).toContain('Email settings');
    expect(campaignsTabs(cpage, { ...access, read: false, reason: 'plan' }, 'campaigns')).toEqual(
      [],
    );
  });
});
