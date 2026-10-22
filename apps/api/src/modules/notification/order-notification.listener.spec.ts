import {
  OrderNotificationListener,
  TRACK_LINK_PLACEHOLDER,
} from './order-notification.listener';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import type { NotificationService } from './notification.service';
import { SmsComposerRegistry, type SmsJobData } from './sms-job';

type QueueArgs = {
  recipient: string;
  logBody: string;
  template: string;
  refs: Record<string, string>;
};

function makeListener() {
  const queueSms = jest.fn().mockResolvedValue({ id: 'log-1' });
  const notifications = { queueSms } as unknown as NotificationService;
  return { listener: new OrderNotificationListener(notifications), queueSms };
}
const queued = (m: jest.Mock, i = 0) => m.mock.calls[i] as [string, QueueArgs];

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
  it('queues the order id and status for an online customer, words without the link in the log', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(event({}, 'ready'));
    expect(queueSms).toHaveBeenCalledTimes(1);
    const [biz, p] = queued(queueSms);
    expect(biz).toBe('biz-1');
    // Normalized to E.164: only masked into the history row.
    expect(p.recipient).toBe('+919876543210');
    expect(p.template).toBe('order_status');
    expect(p.refs).toEqual({ orderId: 'ord-1', status: 'ready' });
    expect(p.logBody).toContain('#A123');
    expect(p.logBody).toMatch(/ready for pickup/i);
    expect(p.logBody).not.toContain('tok-1');
  });

  it('the history row names the link as a placeholder when there is one', async () => {
    const prev = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'https://app.example.in';
    try {
      const { listener, queueSms } = makeListener();
      await listener.handleStatusChanged(event({}, 'active'));
      const [, p] = queued(queueSms);
      expect(p.logBody).toContain(TRACK_LINK_PLACEHOLDER);
      expect(p.logBody).not.toContain('tok-1');
      expect(p.logBody).not.toContain('app.example.in');
    } finally {
      if (prev === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = prev;
    }
  });

  it('uses delivery wording for an out-for-delivery (serving) delivery order', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(
      event({ orderType: 'delivery' }, 'serving'),
    );
    expect(queued(queueSms)[1].logBody).toMatch(/out for delivery/i);
  });

  it('does not SMS on serving for a takeaway order', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(
      event({ orderType: 'takeaway' }, 'serving'),
    );
    expect(queueSms).not.toHaveBeenCalled();
  });

  it('skips non-online orders (dine-in / staff)', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(
      event({ orderChannel: 'dine_in' }, 'ready'),
    );
    expect(queueSms).not.toHaveBeenCalled();
  });

  it('skips when no usable phone number is present', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(
      event({ customerInfo: { phone: '123' } }, 'ready'),
    );
    expect(queueSms).not.toHaveBeenCalled();
  });

  it('skips statuses the customer does not need an SMS for (e.g. preparing)', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(event({}, 'preparing'));
    expect(queueSms).not.toHaveBeenCalled();
  });

  it('a cancelled order gets the cancelled text', async () => {
    const { listener, queueSms } = makeListener();
    await listener.handleStatusChanged(event({}, 'cancelled'));
    expect(queued(queueSms)[1].logBody).toMatch(/cancel/i);
  });

  it('never throws if the notification service fails', async () => {
    const { listener, queueSms } = makeListener();
    queueSms.mockRejectedValueOnce(new Error('redis down'));
    await expect(
      listener.handleStatusChanged(event({}, 'completed')),
    ).resolves.toBeUndefined();
  });
});

/**
 * CX10: the guest's own "orders by SMS" switch (`end_customers.notify_prefs`)
 * is honoured; a guest without an account or prefs still gets the text.
 */
describe('OrderNotificationListener: the guest SMS switch (CX10)', () => {
  function withPrisma(endCustomer: unknown) {
    const queueSms = jest.fn().mockResolvedValue({ id: 'log-1' });
    const notifications = { queueSms } as unknown as NotificationService;
    const prisma = {
      restaurant: { findUnique: jest.fn().mockResolvedValue({ settings: {} }) },
      endCustomer: { findUnique: jest.fn().mockResolvedValue(endCustomer) },
    };
    const listener = new OrderNotificationListener(
      notifications,
      prisma as never,
    );
    return { listener, queueSms, prisma };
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
    const { listener, queueSms, prisma } = withPrisma({
      notifyPrefs: { orders: { sms: false } },
    });
    await listener.handleStatusChanged(withAccount('ready'));
    expect(queueSms).not.toHaveBeenCalled();
    expect(prisma.endCustomer.findUnique).toHaveBeenCalledWith({
      where: { id: 'ec-1' },
      select: { notifyPrefs: true },
    });
  });

  it('prefs absent (never chosen) → sent', async () => {
    const { listener, queueSms } = withPrisma({ notifyPrefs: null });
    await listener.handleStatusChanged(withAccount('ready'));
    expect(queueSms).toHaveBeenCalledTimes(1);
  });

  it('another switch off (orders.email) does not stop the SMS', async () => {
    const { listener, queueSms } = withPrisma({
      notifyPrefs: { orders: { email: false }, bookings: { sms: false } },
    });
    await listener.handleStatusChanged(withAccount('ready'));
    expect(queueSms).toHaveBeenCalledTimes(1);
  });

  it('no account on the order → sent without reading prefs', async () => {
    const { listener, queueSms, prisma } = withPrisma(null);
    await listener.handleStatusChanged(event({}, 'ready'));
    expect(queueSms).toHaveBeenCalledTimes(1);
    expect(prisma.endCustomer.findUnique).not.toHaveBeenCalled();
  });
});

/**
 * Send time (CX follow-up): the SMS worker asks the listener to rebuild the
 * text from the job's order id; the number, the words and the tracker link
 * exist only then.
 */
describe('OrderNotificationListener.composeSms (send time)', () => {
  const job = (refs: Record<string, string>): SmsJobData => ({
    restaurantId: 'biz-1',
    notificationLogId: 'log-1',
    template: 'order_status',
    refs,
  });
  function withOrder(order: unknown, endCustomer: unknown = null) {
    const prisma = {
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      restaurant: { findUnique: jest.fn().mockResolvedValue({ settings: {} }) },
      endCustomer: { findUnique: jest.fn().mockResolvedValue(endCustomer) },
    };
    const registry = new SmsComposerRegistry();
    const listener = new OrderNotificationListener(
      {} as NotificationService,
      prisma as never,
      registry,
    );
    return { listener, prisma, registry };
  }
  const order = {
    orderNumber: 'A123',
    orderChannel: 'online',
    orderType: 'delivery',
    customerInfo: { phone: '98765 43210', trackingToken: 'tok-1' },
  };

  let prevGuest: string | undefined;
  beforeEach(() => {
    prevGuest = process.env.GUEST_ORIGIN;
    process.env.GUEST_ORIGIN = 'https://guest.example.in';
  });
  afterEach(() => {
    if (prevGuest === undefined) delete process.env.GUEST_ORIGIN;
    else process.env.GUEST_ORIGIN = prevGuest;
  });

  it('registers order_status and rebuilds the number, words and link from the order', async () => {
    const { registry, prisma } = withOrder(order);
    const out = await registry.compose(
      job({ orderId: 'ord-1', status: 'serving' }),
    );
    expect(prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ord-1', restaurantId: 'biz-1' },
      }),
    );
    expect(out).toEqual({
      to: '+919876543210',
      body: expect.stringContaining(
        'https://guest.example.in/track/tok-1',
      ) as unknown,
    });
    expect((out as { body: string }).body).toMatch(/out for delivery/i);
  });

  it('skips an order of another tenant (not found), without a phone, or a status with no text', async () => {
    expect(
      await withOrder(null).listener.composeSms(
        job({ orderId: 'x', status: 'ready' }),
      ),
    ).toEqual({ skip: 'no-order' });
    expect(
      await withOrder({
        ...order,
        customerInfo: { trackingToken: 'tok-1' },
      }).listener.composeSms(job({ orderId: 'ord-1', status: 'ready' })),
    ).toEqual({ skip: 'no-phone' });
    expect(
      await withOrder(order).listener.composeSms(
        job({ orderId: 'ord-1', status: 'preparing' }),
      ),
    ).toEqual({ skip: 'no-text' });
  });

  it('a guest who turned order texts off since it was queued gets nothing', async () => {
    const { listener } = withOrder(
      {
        ...order,
        customerInfo: { ...order.customerInfo, endCustomerId: 'ec-1' },
      },
      { notifyPrefs: { orders: { sms: false } } },
    );
    expect(
      await listener.composeSms(job({ orderId: 'ord-1', status: 'ready' })),
    ).toEqual({ skip: 'prefs' });
  });
});
