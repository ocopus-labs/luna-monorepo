import { describe, expect, it } from 'vitest';
import {
  CONSUMER_APP_POLICY,
  DEFAULT_STOREFRONT_SETTINGS,
  STOREFRONT_HOME_ACTIONS,
  resolveHomeActions,
  resolveHomeLanding,
  resolveStorefrontHome,
  resolveStorefrontReviews,
  resolveStorefrontSettings,
  type HomeActionAvailability,
} from '../src/index';

const all: HomeActionAvailability = {
  ordering: true,
  onlineBookings: true,
  publicReviews: true,
  phone: true,
  location: true,
};
const none: HomeActionAvailability = {
  ordering: false,
  onlineBookings: false,
  publicReviews: false,
  phone: false,
  location: false,
};

describe('customer app defaults (one constant each)', () => {
  it('landing auto, public reviews off, dish ratings on once public', () => {
    expect(DEFAULT_STOREFRONT_SETTINGS.home).toEqual({ landing: 'auto', hidden: [] });
    expect(DEFAULT_STOREFRONT_SETTINGS.reviews).toEqual({ public: false, dishReviews: true });
  });

  it('records the answers to the open questions', () => {
    expect(CONSUMER_APP_POLICY).toEqual({
      hubDiscovery: false,
      reviewHideNeedsApproval: false,
      bookingNeedsVerifiedPhone: true,
      guestAppointments: false,
      encryptGuestAddresses: true,
      riderLiveLocation: 'optional',
      codCap: 2000,
      codNeedsVerifiedPhone: true,
    });
  });
});

describe('resolveStorefrontHome / Reviews', () => {
  it('reads garbage as the defaults', () => {
    for (const raw of [undefined, null, 7, 'x', [], { landing: 'menu', hidden: 'order' }]) {
      expect(resolveStorefrontHome(raw)).toEqual(DEFAULT_STOREFRONT_SETTINGS.home);
      expect(resolveStorefrontReviews(raw)).toEqual(DEFAULT_STOREFRONT_SETTINGS.reviews);
    }
  });

  it('keeps known actions once, in page order', () => {
    expect(resolveStorefrontHome({ landing: 'home', hidden: ['call', 'nope', 'order', 'call', 3] })).toEqual({
      landing: 'home',
      hidden: ['order', 'call'],
    });
    expect(resolveStorefrontReviews({ public: true, dishReviews: 'yes' })).toEqual({ public: true, dishReviews: true });
  });

  it('is part of the section, and an old section reads with the defaults', () => {
    const s = resolveStorefrontSettings({ about: 'Hi' });
    expect(s.home).toEqual(DEFAULT_STOREFRONT_SETTINGS.home);
    expect(s.reviews).toEqual(DEFAULT_STOREFRONT_SETTINGS.reviews);
    expect(resolveStorefrontSettings({ home: { landing: 'order' }, reviews: { public: true } })).toMatchObject({
      home: { landing: 'order', hidden: [] },
      reviews: { public: true, dishReviews: true },
    });
  });
});

describe('resolveHomeLanding', () => {
  it.each([
    ['auto', true, 'order'],
    ['auto', false, 'home'],
    ['order', true, 'order'],
    ['order', false, 'home'],
    ['home', true, 'home'],
    ['home', false, 'home'],
  ] as const)('%s with ordering %s opens %s', (landing, ordering, expected) => {
    expect(resolveHomeLanding(landing, ordering)).toBe(expected);
  });
});

describe('resolveHomeActions', () => {
  it('offers every action that can work, in page order', () => {
    expect(resolveHomeActions({ landing: 'auto', hidden: [] }, all)).toEqual([...STOREFRONT_HOME_ACTIONS]);
  });

  it('menu needs nothing switched on', () => {
    expect(resolveHomeActions({ landing: 'auto', hidden: [] }, none)).toEqual(['menu']);
  });

  it('drops what is unavailable and what the owner hid', () => {
    expect(
      resolveHomeActions(
        { landing: 'auto', hidden: ['call'] },
        { ...all, onlineBookings: false, publicReviews: false },
      ),
    ).toEqual(['order', 'menu', 'directions']);
    expect(resolveHomeActions({ landing: 'auto', hidden: ['menu'] }, none)).toEqual([]);
  });
});
