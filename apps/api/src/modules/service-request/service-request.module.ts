import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { OrderModule } from 'src/modules/order/order.module';
import { ServiceRequestController } from './service-request.controller';
import { ServiceRequestPublicController } from './service-request-public.controller';
import { ServiceRequestService } from './service-request.service';
import { ServiceRequestSweepService } from './service-request-sweep.service';

/** Call staff from the table QR (restroiq-gaps-brief §2). */
@Module({
  imports: [PrismaModule, OrderModule],
  controllers: [ServiceRequestPublicController, ServiceRequestController],
  providers: [ServiceRequestService, ServiceRequestSweepService],
  exports: [ServiceRequestService],
})
export class ServiceRequestModule {}
