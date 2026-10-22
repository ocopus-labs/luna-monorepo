import { describe, expect, it } from 'vitest';
import {
  GUEST_CHANNEL_FLAGS,
  GUEST_NOTIFY_MATRIX,
  GUEST_NOTIFY_TYPES,
  GUEST_SMS_TEMPLATES,
  GUEST_WHATSAPP_TEMPLATES,
  compactGuestNotifyPrefs,
  defaultGuestNotifyPrefs,
  guestChannelOn,
  guestNotifyAllows,
  guestNotifyTypeOf,
  guestSmsTemplateId,
  guestWhatsappTemplate,
  resolveGuestNotifyPrefs,
} from '../src';

describe('guest notification preferences (CX10)', () => {
  it('defaults every channel a type uses to on', () => {
    const prefs = defaultGuestNotifyPrefs();
    for (const t of GUEST_NOTIFY_TYPES) {
      for (const c of GUEST_NOTIFY_MATRIX[t]) expect(guestNotifyAllows(prefs, t, c)).toBe(true);
    }
    expect(guestNotifyAllows(null, 'orders', 'email')).toBe(true);
  });

  it('never texts a review reply', () => {
    expect(guestNotifyAllows(defaultGuestNotifyPrefs(), 'reviewReplies', 'sms')).toBe(false);
  });

  it('reads stored prefs leniently: only an exact false turns a switch off', () => {
    const prefs = resolveGuestNotifyPrefs({
      orders: { email: false, push: 'no', sms: 0 },
      reviewReplies: { push: false, sms: false },
      bogus: { email: false },
    });
    expect(guestNotifyAllows(prefs, 'orders', 'email')).toBe(false);
    expect(guestNotifyAllows(prefs, 'orders', 'push')).toBe(true);
    expect(guestNotifyAllows(prefs, 'orders', 'sms')).toBe(true);
    expect(guestNotifyAllows(prefs, 'reviewReplies', 'push')).toBe(false);
    expect(guestNotifyAllows(prefs, 'bookings', 'email')).toBe(true);
    expect(resolveGuestNotifyPrefs('nonsense')).toEqual(defaultGuestNotifyPrefs());
    expect(resolveGuestNotifyPrefs([1, 2])).toEqual(defaultGuestNotifyPrefs());
  });

  it('stores only the switches that are off', () => {
    const prefs = resolveGuestNotifyPrefs({ orders: { push: false }, bookings: { sms: false } });
    expect(compactGuestNotifyPrefs(prefs)).toEqual({ orders: { push: false }, bookings: { sms: false } });
    expect(compactGuestNotifyPrefs(defaultGuestNotifyPrefs())).toEqual({});
  });

  it('maps each message to its preference type', () => {
    expect(guestNotifyTypeOf('order_placed')).toBe('orders');
    expect(guestNotifyTypeOf('refund_started')).toBe('orders');
    expect(guestNotifyTypeOf('booking_confirmed')).toBe('bookings');
    expect(guestNotifyTypeOf('review_reply')).toBe('reviewReplies');
  });
});

describe('guest channel flags (CX10: all off by default)', () => {
  it('every flag is off when unset or not exactly on/1/true', () => {
    for (const flag of Object.keys(GUEST_CHANNEL_FLAGS) as (keyof typeof GUEST_CHANNEL_FLAGS)[]) {
      expect(guestChannelOn(flag, {})).toBe(false);
      expect(guestChannelOn(flag, { [GUEST_CHANNEL_FLAGS[flag]]: 'yes' })).toBe(false);
      expect(guestChannelOn(flag, { [GUEST_CHANNEL_FLAGS[flag]]: ' ON ' })).toBe(true);
    }
  });

  it('an SMS template needs its flag on and a registered id', () => {
    for (const key of Object.keys(GUEST_SMS_TEMPLATES) as (keyof typeof GUEST_SMS_TEMPLATES)[]) {
      const t = GUEST_SMS_TEMPLATES[key];
      const flagVar = GUEST_CHANNEL_FLAGS[t.flag];
      expect(guestSmsTemplateId(key, { [t.env]: '1107000000001' })).toBeNull();
      expect(guestSmsTemplateId(key, { [flagVar]: 'on' })).toBeNull();
      expect(guestSmsTemplateId(key, { [flagVar]: 'on', [t.env]: ' 1107000000001 ' })).toBe('1107000000001');
    }
    // The rider flag doesn't open the booking texts.
    expect(
      guestSmsTemplateId('booking_confirmed', {
        RIDER_SMS_ENABLE: 'on',
        SMS_DLT_TEMPLATE_BOOKING_CONFIRMED: '1',
      }),
    ).toBeNull();
  });

  it('a WhatsApp template needs WHATSAPP_GUEST_ENABLE and an approved name', () => {
    for (const key of Object.keys(GUEST_WHATSAPP_TEMPLATES) as (keyof typeof GUEST_WHATSAPP_TEMPLATES)[]) {
      const env = GUEST_WHATSAPP_TEMPLATES[key].env;
      expect(guestWhatsappTemplate(key, { [env]: 'order_v1' })).toBeNull();
      expect(guestWhatsappTemplate(key, { WHATSAPP_GUEST_ENABLE: 'on' })).toBeNull();
      expect(guestWhatsappTemplate(key, { WHATSAPP_GUEST_ENABLE: 'on', [env]: 'order_v1' })).toBe('order_v1');
    }
  });
});
