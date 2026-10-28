import { describe, expect, it } from 'vitest';
import { m } from '@ocopus/i18n/messages';
import { notifyResultLabel } from './format';

type Ticket = Parameters<typeof notifyResultLabel>[0];
const label = (notifyResult: string | null, notifyCustomer = true) =>
  notifyResultLabel({ notifyResult, notifyCustomer } as Ticket);

describe('RX-49 notifyResultLabel', () => {
  it('no result yet: pending when the customer asked, else nothing', () => {
    expect(label(null)).toBe(m.orders_alt_notify_pending());
    expect(label(null, false)).toBeNull();
  });

  it.each([
    ['declined', m.orders_alt_notify_declined()],
    ['off', m.orders_alt_notify_off()],
    ['no-contact', m.orders_alt_notify_no_contact()],
    ['no-customer', m.orders_alt_notify_no_contact()],
    ['opted-out', m.orders_alt_notify_opted_out()],
    ['failed', m.orders_alt_notify_failed()],
    ['sms', m.orders_alt_notify_sent()],
    ['whatsapp', m.orders_alt_notify_sent()],
    ['email', m.orders_alt_notify_sent()],
    ['push+email', m.orders_alt_notify_sent()],
    ['push', m.orders_alt_notify_off()],
    ['something-else', m.orders_alt_notify_off()],
  ])('%s', (result, expected) => {
    expect(label(result)).toBe(expected);
  });
});
