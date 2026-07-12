import { Module, forwardRef } from '@nestjs/common';
import { KitchenStationController } from './kitchen-station.controller';
import { KitchenStationService } from './kitchen-station.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { BusinessModule } from 'src/modules/business/business.module';
import { MenuModule } from 'src/modules/menu/menu.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    MenuModule,
    forwardRef(() => SubscriptionModule),
  ],
  controllers: [KitchenStationController],
  providers: [KitchenStationService, AuditLogService],
  exports: [KitchenStationService],
})
export class KitchenStationModule {}
