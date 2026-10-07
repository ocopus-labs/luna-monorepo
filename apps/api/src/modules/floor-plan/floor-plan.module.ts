import { Module } from '@nestjs/common';
import { AuditLogService } from 'src/lib/common';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { TableModule } from '../table/table.module';
import { FloorPlanController } from './floor-plan.controller';
import { FloorPlanService } from './floor-plan.service';

@Module({
  imports: [PrismaModule, BusinessModule, TableModule],
  controllers: [FloorPlanController],
  providers: [FloorPlanService, AuditLogService],
  exports: [FloorPlanService],
})
export class FloorPlanModule {}
