import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { SubscriptionModule } from 'src/modules/subscription/subscription.module';

@Module({
  // SubscriptionModule: ownership transfer follows billing (§3.6) and the
  // webhook Retry re-runs the handler (BE-PA-14). It doesn't import us.
  imports: [PrismaModule, SubscriptionModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
