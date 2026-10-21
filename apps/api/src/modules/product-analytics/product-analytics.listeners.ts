import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  countBucket,
  planSlugToTier,
  type ProductEventProps,
} from '@ocopus/domain';
import { OrderCreatedEvent } from 'src/lib/events/order.events';
import { SubscriptionPlanChangedEvent } from 'src/lib/events/subscription.events';
import {
  BUSINESS_CREATED_EVENT,
  BusinessCreatedEvent,
  DEVICE_PAIRED_EVENT,
  DevicePairedEvent,
  OFFLINE_BATCH_SYNCED_EVENT,
  OfflineBatchSyncedEvent,
} from 'src/lib/events/usage.events';
import { ProductAnalyticsService } from './product-analytics.service';

/**
 * Server events (PostHog plan §1.5, §1.7): after-commit domain events turned
 * into catalog events about a business. `{ async: true }`, so they run after
 * the emitting request has moved on; each reads only the event's own fields
 * (no DB, no network) and `capture()` only queues. Values outside the
 * catalog's enums are dropped by `productEventProps`, never sent.
 */
@Injectable()
export class ProductAnalyticsListeners {
  constructor(private readonly analytics: ProductAnalyticsService) {}

  @OnEvent('order.created', { async: true })
  onOrderCreated(event: OrderCreatedEvent): void {
    if (!this.analytics.enabled) return;
    const order = (event.order ?? {}) as {
      orderSource?: unknown;
      offlineDeviceId?: unknown;
    };
    this.analytics.capture(event.businessId, 'order_created', {
      channel: (typeof order.orderSource === 'string'
        ? order.orderSource
        : 'pos') as ProductEventProps<'order_created'>['channel'],
      order_type:
        event.orderType as ProductEventProps<'order_created'>['order_type'],
      offline: typeof order.offlineDeviceId === 'string',
    });
  }

  @OnEvent('subscription.plan_changed', { async: true })
  onPlanChanged(event: SubscriptionPlanChangedEvent): void {
    if (!this.analytics.enabled) return;
    const from = planSlugToTier(event.previousPlan);
    const to = planSlugToTier(event.newPlan);
    const change: ProductEventProps<'subscription_changed'>['change'] =
      to === 'FREE'
        ? 'cancelled'
        : from === 'FREE'
          ? 'started'
          : event.isUpgrade
            ? 'upgraded'
            : 'downgraded';
    this.analytics.capture(event.businessId, 'subscription_changed', {
      plan_tier: to.toLowerCase(),
      change,
    });
  }

  @OnEvent(BUSINESS_CREATED_EVENT, { async: true })
  onBusinessCreated(event: BusinessCreatedEvent): void {
    if (!this.analytics.enabled) return;
    this.analytics.capture(event.businessId, 'business_created', {
      business_type:
        event.businessType as ProductEventProps<'business_created'>['business_type'],
    });
  }

  @OnEvent(DEVICE_PAIRED_EVENT, { async: true })
  onDevicePaired(event: DevicePairedEvent): void {
    if (!this.analytics.enabled) return;
    this.analytics.capture(event.businessId, 'device_paired', {
      kind: event.kind as ProductEventProps<'device_paired'>['kind'],
    });
  }

  @OnEvent(OFFLINE_BATCH_SYNCED_EVENT, { async: true })
  onOfflineBatchSynced(event: OfflineBatchSyncedEvent): void {
    if (!this.analytics.enabled) return;
    this.analytics.capture(event.businessId, 'offline_batch_synced', {
      count: countBucket(event.appliedCount),
    });
  }
}
