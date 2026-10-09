import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { USER_ROLES } from '@ocopus/domain';
import {
  COUNT_VARIANCE_ALERT_EVENT,
  CountVarianceAlertEvent,
} from 'src/lib/events/inventory.events';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { NotificationService } from './notification.service';

/**
 * Tells the owners when a posted stock count's |total variance| reaches the
 * business threshold (inventory-brief D13, default ₹2,000). Never blocks the
 * post: it runs after commit and logs failures.
 */
@Injectable()
export class InventoryNotificationListener {
  private readonly logger = new Logger(InventoryNotificationListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  @OnEvent(COUNT_VARIANCE_ALERT_EVENT)
  async handleCountVariance(event: CountVarianceAlertEvent) {
    try {
      const owners = await this.prisma.businessUser.findMany({
        where: {
          restaurantId: event.restaurantId,
          status: 'active',
          role: {
            in: [USER_ROLES.RESTAURANT_OWNER, USER_ROLES.FRANCHISE_OWNER],
          },
        },
        select: { userId: true },
      });
      const title = `Count ${event.countNumber}: variance ${event.varianceValue}`;
      const body = `${event.postedBy} posted stock count ${event.countNumber} with a total variance of ${event.varianceValue}. Open the variance report to see where it came from.`;
      for (const o of owners) {
        await this.notifications.sendPush(
          event.restaurantId,
          o.userId,
          title,
          body,
          { kind: 'inventory_count_variance', countId: event.countId },
        );
      }
    } catch (err) {
      this.logger.warn(`Count variance alert failed: ${String(err)}`);
    }
  }
}
