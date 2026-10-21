import { OrderCreatedEvent } from 'src/lib/events/order.events';
import { SubscriptionPlanChangedEvent } from 'src/lib/events/subscription.events';
import {
  BusinessCreatedEvent,
  DevicePairedEvent,
  OfflineBatchSyncedEvent,
} from 'src/lib/events/usage.events';
import { ProductAnalyticsListeners } from './product-analytics.listeners';
import type { ProductAnalyticsService } from './product-analytics.service';

// `@nestjs/event-emitter`'s metadata key (its constants aren't exported).
const EVENT_LISTENER_METADATA = 'EVENT_LISTENER_METADATA';

/** Server events from after-commit domain events: ids, enums, buckets; no amounts. */
function make(enabled = true) {
  const analytics = {
    enabled,
    capture: jest.fn<void, [string, string, Record<string, unknown>]>(),
  };
  const listeners = new ProductAnalyticsListeners(
    analytics as unknown as ProductAnalyticsService,
  );
  return { analytics, listeners };
}

describe('ProductAnalyticsListeners', () => {
  it('order.created → order_created without amounts or names', () => {
    const { analytics, listeners } = make();
    listeners.onOrderCreated(
      new OrderCreatedEvent(
        'b1',
        'o1',
        'ORD-1',
        'takeaway',
        3,
        499,
        'staff-1',
        {
          orderSource: 'customer_qr',
          offlineDeviceId: null,
          customerName: 'Asha',
        },
      ),
    );
    expect(analytics.capture).toHaveBeenCalledWith('b1', 'order_created', {
      channel: 'customer_qr',
      order_type: 'takeaway',
      offline: false,
    });
  });

  it('marks an order a device took offline', () => {
    const { analytics, listeners } = make();
    listeners.onOrderCreated(
      new OrderCreatedEvent('b1', 'o1', 'ORD-1', 'dine_in', 1, 10, null, {
        offlineDeviceId: 'd1',
      }),
    );
    expect(analytics.capture.mock.calls[0][2]).toEqual({
      channel: 'pos',
      order_type: 'dine_in',
      offline: true,
    });
  });

  it('subscription.plan_changed → subscription_changed', () => {
    const { analytics, listeners } = make();
    listeners.onPlanChanged(
      new SubscriptionPlanChangedEvent('b1', 'dodo', 'free', 'pro', true),
    );
    listeners.onPlanChanged(
      new SubscriptionPlanChangedEvent('b1', 'dodo', 'starter', 'pro', true),
    );
    listeners.onPlanChanged(
      new SubscriptionPlanChangedEvent('b1', 'dodo', 'pro', 'starter', false),
    );
    listeners.onPlanChanged(
      new SubscriptionPlanChangedEvent('b1', 'dodo', 'pro', 'free', false),
    );
    expect(analytics.capture.mock.calls.map((c) => c[2])).toEqual([
      { plan_tier: 'pro', change: 'started' },
      { plan_tier: 'pro', change: 'upgraded' },
      { plan_tier: 'starter', change: 'downgraded' },
      { plan_tier: 'free', change: 'cancelled' },
    ]);
  });

  it('business, device and offline batch facts', () => {
    const { analytics, listeners } = make();
    listeners.onBusinessCreated(new BusinessCreatedEvent('b1', 'cafe'));
    listeners.onDevicePaired(new DevicePairedEvent('b1', 'shared'));
    listeners.onOfflineBatchSynced(new OfflineBatchSyncedEvent('b1', 7));
    expect(analytics.capture.mock.calls).toEqual([
      ['b1', 'business_created', { business_type: 'cafe' }],
      ['b1', 'device_paired', { kind: 'shared' }],
      ['b1', 'offline_batch_synced', { count: '6-20' }],
    ]);
  });

  it('every listener runs async, off the emitting request', () => {
    const proto = ProductAnalyticsListeners.prototype as unknown as Record<
      string,
      unknown
    >;
    const handlers = [
      'onOrderCreated',
      'onPlanChanged',
      'onBusinessCreated',
      'onDevicePaired',
      'onOfflineBatchSynced',
    ];
    for (const name of handlers) {
      const meta = Reflect.getMetadata(
        EVENT_LISTENER_METADATA,
        proto[name],
      ) as {
        options?: { async?: boolean };
      }[];
      expect(meta?.length).toBeGreaterThan(0);
      expect(meta.every((m) => m.options?.async === true)).toBe(true);
    }
  });

  it('does nothing with analytics off', () => {
    const { analytics, listeners } = make(false);
    listeners.onBusinessCreated(new BusinessCreatedEvent('b1', 'cafe'));
    listeners.onOfflineBatchSynced(new OfflineBatchSyncedEvent('b1', 1));
    expect(analytics.capture).not.toHaveBeenCalled();
  });
});
