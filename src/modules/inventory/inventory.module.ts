import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [InventoryController],
  providers: [InventoryService, AuditLogService],
  exports: [InventoryService],
})
export class InventoryModule {}
