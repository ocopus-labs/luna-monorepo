import { OrderNotificationListener } from './order-notification.listener';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import type { NotificationService } from './notification.service';

function makeListener() {
  const sendSms = jest.fn().mockResolvedValue({ id: 'log-1' });
  const notifications = { sendSms } as unknown as NotificationService;
  return { listener: new OrderNotificationListener(notifications), sendSms };
}

function event(order: Record<string, unknown>, newStatus: string) {
  return new OrderStatusChangedEvent('biz-1', 'ord-1', 'preparing', newStatus, {
    orderNumber: 'A123',
    orderChannel: 'online',
    orderType: 'takeaway',
    customerInfo: { phone: '+91 98765 43210', trackingToken: 'tok-1' },
    ...order,
  });
}

describe('OrderNotificationListener', () => {
  it('SMSes an online customer when the order is ready (pickup wording)', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(event({}, 'ready'));
    expect(sendSms).toHaveBeenCalledTimes(1);
    const [biz, to, body] = sendSms.mock.calls[0];
    expect(biz).toBe('biz-1');
    // Normalized to E.164 before dispatch — gateways reject the spaced form.
    expect(to).toBe('+919876543210');
    expect(body).toContain('#A123');
    expect(body).toMatch(/ready for pickup/i);
  });

  it('uses delivery wording for an out-for-delivery (serving) delivery order', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(
      event({ orderType: 'delivery' }, 'serving'),
    );
    expect(sendSms.mock.calls[0][2]).toMatch(/out for delivery/i);
  });

  it('does not SMS on serving for a takeaway order', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(
      event({ orderType: 'takeaway' }, 'serving'),
    );
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('skips non-online orders (dine-in / staff)', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(
      event({ orderChannel: 'dine_in' }, 'ready'),
    );
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('skips when no usable phone number is present', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(
      event({ customerInfo: { phone: '123' } }, 'ready'),
    );
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('skips statuses the customer does not need an SMS for (e.g. preparing)', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(event({}, 'preparing'));
    expect(sendSms).not.toHaveBeenCalled();
  });

  it('includes a cancellation reason when present', async () => {
    const { listener, sendSms } = makeListener();
    await listener.handleStatusChanged(
      event({ cancelReason: 'Out of stock' }, 'cancelled'),
    );
    expect(sendSms.mock.calls[0][2]).toContain('Out of stock');
  });

  it('never throws if the notification service fails', async () => {
    const { listener, sendSms } = makeListener();
    sendSms.mockRejectedValueOnce(new Error('twilio down'));
    await expect(
      listener.handleStatusChanged(event({}, 'completed')),
    ).resolves.toBeUndefined();
  });
});

/**
 * CX10: the guest's own "orders by SMS" switch (`end_customers.notify_prefs`)
 * is honoured at send time; a guest without an account or prefs still gets
 * the text.
 */
describe('OrderNotificationListener: the guest SMS switch (CX10)', () => {
  function withPrisma(endCustomer: unknown) {
    const sendSms = jest.fn().mockResolvedValue({ id: 'log-1' });
    const notifications = { sendSms } as unknown as NotificationService;
    const prisma = {
      restaurant: { findUnique: jest.fn().mockResolvedValue({ settings: {} }) },
      endCustomer: { findUnique: jest.fn().mockResolvedValue(endCustomer) },
    };
    const listener = new OrderNotificationListener(
      notifications,
      prisma as never,
    );
    return { listener, sendSms, prisma };
  }
  const withAccount = (status: string) =>
    event(
      {
        customerInfo: {
          phone: '+91 98765 43210',
          trackingToken: 'tok-1',
          endCustomerId: 'ec-1',
        },
      },
      status,
    );

  it('orders.sms switched off → no SMS', async () => {
    const { listener, sendSms, prisma } = withPrisma({
      notifyPrefs: { orders: { sms: false } },
    });
    await listener.handleStatusChanged(withAccount('ready'));
    expect(sendSms).not.toHaveBeenCalled();
    expect(prisma.endCustomer.findUnique).toHaveBeenCalledWith({
      where: { id: 'ec-1' },
      select: { notifyPrefs: true },
    });
  });

  it('prefs absent (never chosen) → sent', async () => {
    const { listener, sendSms } = withPrisma({ notifyPrefs: null });
    await listener.handleStatusChanged(withAccount('ready'));
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  it('another switch off (orders.email) does not stop the SMS', async () => {
    const { listener, sendSms } = withPrisma({
      notifyPrefs: { orders: { email: false }, bookings: { sms: false } },
    });
    await listener.handleStatusChanged(withAccount('ready'));
    expect(sendSms).toHaveBeenCalledTimes(1);
  });

  it('no account on the order → sent without reading prefs', async () => {
    const { listener, sendSms, prisma } = withPrisma(null);
    await listener.handleStatusChanged(event({}, 'ready'));
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(prisma.endCustomer.findUnique).not.toHaveBeenCalled();
  });
});
