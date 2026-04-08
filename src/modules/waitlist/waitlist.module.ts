import { Module } from '@nestjs/common';
import {
  WaitlistController,
  WaitlistTrackingController,
} from './waitlist.controller';
import { WaitlistService } from './waitlist.service';
import { WaitlistGateway } from './waitlist.gateway';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { NotificationModule } from 'src/modules/notification';

@Module({
  imports: [PrismaModule, NotificationModule],
  controllers: [WaitlistController, WaitlistTrackingController],
  providers: [WaitlistService, WaitlistGateway],
  exports: [WaitlistService],
})
export class WaitlistModule {}
