import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import type { JobsOptions, Queue } from 'bullmq';
import { PUSH_LIMITS } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import {
  CATALOG_STOCK_STATE_EVENT,
  COUNT_VARIANCE_ALERT_EVENT,
  CatalogStockStateEvent,
  CountVarianceAlertEvent,
} from 'src/lib/events/inventory.events';
import {
  DEVICE_REVOKED_EVENT,
  DeviceRevokedEvent,
} from 'src/lib/events/device.events';
import {
  APPROVAL_REQUESTED_EVENT,
  ApprovalRequestedEvent,
  DAILY_SUMMARY_READY_EVENT,
  DEVICE_ATTENTION_EVENT,
  ORDER_AWAITING_APPROVAL_EVENT,
  SERVICE_REQUEST_CREATED_EVENT,
  DailySummaryReadyEvent,
  DeviceAttentionEvent,
  OrderAwaitingApprovalEvent,
  ServiceRequestCreatedEvent,
} from 'src/lib/events/push.events';
import { PushConfigService } from './config/push-config.service';
import {
  PUSH_FANOUT_QUEUE,
  escalationJobId,
  pushJobId,
  type PushFanoutJob,
} from './push-queues';

/** E5 changes within this window are batched into one push (pwa-brief §6.2). */
export const LOW_STOCK_BATCH_MS = 10 * 60_000;

/** Who marked an order ready, from its audit trail (E3 self-suppression). */
export function readyActorOf(order: unknown): string | null {
  const trail = (order as { auditTrail?: unknown } | null)?.auditTrail;
  if (!Array.isArray(trail)) return null;
  for (let i = trail.length - 1; i >= 0; i--) {
    const e = trail[i] as { action?: unknown; performedBy?: unknown } | null;
    if (
      e?.action === 'order.status_ready' ||
      e?.action === 'order.auto_status_ready'
    ) {
      const by = e.performedBy;
      return typeof by === 'string' && by !== 'system' && by !== 'customer'
        ? by
        : null;
    }
  }
  return null;
}

function acceptedByOf(order: unknown): string | null {
  const by = (order as { acceptedById?: unknown } | null)?.acceptedById;
  return typeof by === 'string' ? by : null;
}

/**
 * Domain events → `push-fanout` jobs (pwa-brief §6.1, native-apps-brief §6.3).
 * Runs after commit and **never throws**: push is a nudge, and a queue
 * hiccup must not touch the order or count that triggered it. Each event
 * gets a job id, so a duplicate emit is a no-op.
 *
 * | Event | Push |
 * |---|---|
 * | `order.awaiting_approval` (QR dine-in) | E1, plus E2 after 3 min if still waiting |
 * | `order.awaiting_approval` (online) | E2 |
 * | `order.status_changed` → `ready` | E3 to its waiter / acceptor |
 * | `order.status_changed` from `pending_approval` | cancels the E2 escalation |
 * | `inventory.count_variance_alert` | E4 (ported from the old listener) |
 * | `catalog.stock_state` low/out | E5, batched 10 min |
 * | `service_request.created` | E6 |
 * | `daily_summary.ready` | E7 |
 * | `manager_approval.requested` | E8 (BE-NAT-01) |
 * | `device.attention` | E9 (skeleton: no producer yet) |
 * | `device.revoked` | deletes that device's subscriptions |
 */
@Injectable()
export class PushEventsListener {
  private readonly logger = new Logger(PushEventsListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushConfigService,
    @InjectQueue(PUSH_FANOUT_QUEUE)
    private readonly fanout: Queue<PushFanoutJob>,
  ) {}

  private async enqueue(
    data: PushFanoutJob,
    jobId: string,
    opts: JobsOptions = {},
  ): Promise<void> {
    if (!this.push.enabled) return;
    try {
      await this.fanout.add(data.event, data, { jobId, ...opts });
    } catch (err) {
      this.logger.warn(`push ${data.event} not queued: ${String(err)}`);
    }
  }

  @OnEvent(ORDER_AWAITING_APPROVAL_EVENT)
  async onAwaitingApproval(event: OrderAwaitingApprovalEvent): Promise<void> {
    if (!this.push.enabled) return;
    try {
      const order = await this.prisma.order.findFirst({
        where: { id: event.orderId, restaurantId: event.businessId },
        select: { orderSource: true, orderType: true },
      });
      if (!order) return;
      const qrDineIn =
        order.orderSource === 'customer_qr' && order.orderType === 'dine_in';
      if (qrDineIn) {
        await this.enqueue(
          {
            event: 'qr_waiting',
            businessId: event.businessId,
            orderId: event.orderId,
          },
          pushJobId('e1', event.orderId),
        );
        // D-B11: still waiting after 3 min → managers (cancelled on decide).
        await this.enqueue(
          {
            event: 'manager_approval',
            businessId: event.businessId,
            orderId: event.orderId,
            escalation: true,
          },
          escalationJobId(event.orderId),
          { delay: PUSH_LIMITS.escalationMs },
        );
      } else {
        await this.enqueue(
          {
            event: 'manager_approval',
            businessId: event.businessId,
            orderId: event.orderId,
          },
          pushJobId('e2', event.orderId),
        );
      }
    } catch (err) {
      this.logger.warn(
        `push for order ${event.orderId} skipped: ${String(err)}`,
      );
    }
  }

  @OnEvent('order.status_changed')
  async onStatusChanged(event: OrderStatusChangedEvent): Promise<void> {
    if (!this.push.enabled) return;
    try {
      if (event.previousStatus === 'pending_approval') {
        // Decided: the escalation would be noise. The fan-out re-checks the
        // status anyway, so a failed removal can't send a stale E2.
        await this.fanout.remove(escalationJobId(event.orderId)).catch(() => 0);
      }
      if (event.newStatus === 'ready') {
        await this.enqueue(
          {
            event: 'order_ready',
            businessId: event.businessId,
            orderId: event.orderId,
            // Accepting an order of only ready-to-serve lines makes it
            // `ready` at once (performedBy: system): that's the acceptor's
            // own action, so they aren't told (review L2).
            actorUserId:
              readyActorOf(event.order) ??
              (event.previousStatus === 'pending_approval'
                ? acceptedByOf(event.order)
                : null),
          },
          pushJobId('e3', event.orderId, Date.now()),
        );
      }
    } catch (err) {
      this.logger.warn(
        `push for order ${event.orderId} skipped: ${String(err)}`,
      );
    }
  }

  @OnEvent(COUNT_VARIANCE_ALERT_EVENT)
  async onCountVariance(event: CountVarianceAlertEvent): Promise<void> {
    await this.enqueue(
      {
        event: 'count_variance',
        businessId: event.restaurantId,
        countId: event.countId,
      },
      pushJobId('e4', event.countId),
    );
  }

  @OnEvent(CATALOG_STOCK_STATE_EVENT)
  async onStockState(event: CatalogStockStateEvent): Promise<void> {
    if (!event.changes.some((c) => c.state === 'low' || c.state === 'out'))
      return;
    // One delayed job per business per 10-minute window batches the burst.
    const bucket = Math.floor(Date.now() / LOW_STOCK_BATCH_MS);
    await this.enqueue(
      { event: 'low_stock', businessId: event.businessId },
      pushJobId('e5', event.businessId, bucket),
      { delay: LOW_STOCK_BATCH_MS },
    );
  }

  @OnEvent(SERVICE_REQUEST_CREATED_EVENT)
  async onServiceRequest(event: ServiceRequestCreatedEvent): Promise<void> {
    await this.enqueue(
      {
        event: 'waiter_call',
        businessId: event.businessId,
        requestId: event.requestId,
      },
      pushJobId('e6', event.requestId),
    );
  }

  @OnEvent(DAILY_SUMMARY_READY_EVENT)
  async onDailySummary(event: DailySummaryReadyEvent): Promise<void> {
    await this.enqueue(
      {
        event: 'daily_summary',
        businessId: event.businessId,
        businessDay: event.businessDay,
      },
      pushJobId('e7', event.businessId, event.businessDay),
    );
  }

  /** E8: a till asked for a remote approval (BE-NAT-01). */
  @OnEvent(APPROVAL_REQUESTED_EVENT)
  async onApprovalRequested(event: ApprovalRequestedEvent): Promise<void> {
    await this.enqueue(
      {
        event: 'approval_request',
        businessId: event.businessId,
        requestId: event.requestId,
        actorUserId: event.actorUserId,
      },
      pushJobId('e8', event.requestId),
    );
  }

  /** E9 skeleton: at most one per device and issue per hour. */
  @OnEvent(DEVICE_ATTENTION_EVENT)
  async onDeviceAttention(event: DeviceAttentionEvent): Promise<void> {
    const hour = Math.floor(Date.now() / 3_600_000);
    await this.enqueue(
      {
        event: 'device_attention',
        businessId: event.businessId,
        deviceId: event.deviceId,
        deviceIssue: event.issue,
      },
      pushJobId('e9', event.deviceId, event.issue, hour),
    );
  }

  /** A revoked device stops getting alerts at once (TAURI-03). */
  @OnEvent(DEVICE_REVOKED_EVENT)
  async onDeviceRevoked(event: DeviceRevokedEvent): Promise<void> {
    try {
      const { count } = await this.prisma.pushSubscription.deleteMany({
        where: { deviceId: event.deviceId },
      });
      if (count)
        this.logger.log(
          `Removed ${count} push subscription(s) of revoked device ${event.deviceId}`,
        );
    } catch (err) {
      this.logger.warn(
        `Push cleanup for device ${event.deviceId} failed: ${String(err)}`,
      );
    }
  }
}
