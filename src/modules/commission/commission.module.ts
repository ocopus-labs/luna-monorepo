import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { AuditLogService } from 'src/lib/common';
import { CommissionService } from './commission.service';
import { CommissionController } from './commission.controller';

/**
 * Reading and configuring commission only. The earning is written by
 * `OrderService` inside the order transaction — this module deliberately owns
 * no write path to `StaffCommission`, so a payout line cannot exist without the
 * order that produced it.
 */
@Module({
  imports: [PrismaModule],
  controllers: [CommissionController],
  providers: [CommissionService, AuditLogService],
  exports: [CommissionService],
})
export class CommissionModule {}
