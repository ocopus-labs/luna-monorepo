import { Module } from '@nestjs/common';
import {
  WaitlistController,
  WaitlistPublicController,
  WaitlistTrackingController,
} from './waitlist.controller';
import { WaitlistService } from './waitlist.service';
import { WaitlistGateway } from './waitlist.gateway';
import { PrismaModule } from 'src/modules/prisma/prisma.module';

@Module({
  imports: [PrismaModule],
  controllers: [
    WaitlistController,
    WaitlistTrackingController,
    WaitlistPublicController,
  ],
  providers: [WaitlistService, WaitlistGateway],
  exports: [WaitlistService],
})
export class WaitlistModule {}
