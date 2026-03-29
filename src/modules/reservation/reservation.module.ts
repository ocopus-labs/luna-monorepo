import { Module } from '@nestjs/common';
import { ReservationController } from './reservation.controller';
import { ReservationService } from './reservation.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [ReservationController],
  providers: [ReservationService, AuditLogService],
  exports: [ReservationService],
})
export class ReservationModule {}

