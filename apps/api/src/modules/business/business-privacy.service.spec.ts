import { NotFoundException } from '@nestjs/common';
import { GUEST_NOTICE_VERSION } from '@ocopus/domain';
import { BusinessPrivacyService } from './business-privacy.service';

/**
 * The per-restaurant guest notice (compliance PR-5): only what the restaurant
 * publishes, nothing for a deleted business, and a notice URL only over https.
 */
const make = (row: unknown) => {
  const prisma = {
    restaurant: { findUnique: jest.fn().mockResolvedValue(row) },
  };
  return { service: new BusinessPrivacyService(prisma as any), prisma };
};

const row = (over: Record<string, unknown> = {}) => ({
  name: 'Spice Route',
  slug: 'spice-route',
  status: 'active',
  address: { street: '12 MG Road', city: 'Pune', state: 'Maharashtra' },
  settings: {
    privacy: {
      contactEmail: 'privacy@spiceroute.test',
      contactPhone: '+91 98200 00000',
      noticeUrl: 'https://spiceroute.test/privacy',
    },
    ordering: { onlineOrdering: { enabled: true } },
  },
  enabledFeatures: ['qr-ordering', 'tables', 'loyalty'],
  ...over,
});

describe('BusinessPrivacyService.guestNotice', () => {
  it('returns the published contact, notice link and where details are collected', async () => {
    const { service, prisma } = make(row());
    await expect(service.guestNotice('spice-route')).resolves.toEqual({
      business: {
        name: 'Spice Route',
        slug: 'spice-route',
        locality: 'Pune, Maharashtra',
      },
      contact: { email: 'privacy@spiceroute.test', phone: '+91 98200 00000' },
      noticeUrl: 'https://spiceroute.test/privacy',
      uses: ['qr', 'online', 'waitlist', 'loyalty'],
      noticeVersion: GUEST_NOTICE_VERSION,
    });
    // Never the street address, staff or guest rows: a narrow select.
    const select = prisma.restaurant.findUnique.mock.calls[0][0].select;
    expect(Object.keys(select).sort()).toEqual(
      [
        'address',
        'enabledFeatures',
        'name',
        'settings',
        'slug',
        'status',
      ].sort(),
    );
  });

  it('drops a non-https notice URL and blank contacts', async () => {
    const { service } = make(
      row({
        settings: {
          privacy: { contactEmail: '  ', noticeUrl: 'http://x.test' },
        },
        enabledFeatures: [],
      }),
    );
    const res = await service.guestNotice('spice-route');
    expect(res.contact).toEqual({ email: null, phone: null });
    expect(res.noticeUrl).toBeNull();
    expect(res.uses).toEqual([]);
  });

  it('404s a deleted or unknown business', async () => {
    await expect(make(null).service.guestNotice('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      make(row({ status: 'deleted' })).service.guestNotice('spice-route'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
