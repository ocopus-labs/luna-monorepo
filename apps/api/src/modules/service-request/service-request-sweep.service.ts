import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { OnEvent } from '@nestjs/event-emitter';
import { CronLock } from 'src/lib/locks';
import type { OrderStatusChangedEvent } from 'src/lib/events';
import { ServiceRequestService } from './service-request.service';

/**
 * The call-staff timers (D-WC-7) and the bill auto-close: every minute,
 * unanswered calls expire after 15 min and acknowledged ones resolve after
 * 10 min; a completed order on a table closes its "Bring the bill" call.
 */
@Injectable()
export class ServiceRequestSweepService {
  private readonly logger = new Logger(ServiceRequestSweepService.name);

  constructor(private readonly service: ServiceRequestService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  @CronLock('service-requests:sweep', { ttlMs: 50_000 })
  async sweep(): Promise<void> {
    const { expired, resolved } = await this.service.sweep();
    if (expired || resolved) {
      this.logger.log(
        `Service requests: ${expired} expired, ${resolved} auto-resolved`,
      );
    }
  }

  @OnEvent('order.status_changed')
  async onOrderStatusChanged(event: OrderStatusChangedEvent): Promise<void> {
    const tableId = (event.order as { tableId?: unknown } | null)?.tableId;
    if (event.newStatus !== 'completed' || typeof tableId !== 'string') return;
    try {
      await this.service.resolveBillCalls(event.businessId, tableId);
    } catch (err) {
      this.logger.warn(
        `bill call auto-close failed: ${(err as Error).message}`,
      );
    }
  }
}
