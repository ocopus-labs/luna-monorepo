import { Module } from '@nestjs/common';
import { MenuController } from './menu.controller';
import { MenuService } from './menu.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { InventoryModule } from '../inventory/inventory.module';
import { AuditLogService } from 'src/lib/common';
import { CatalogModule } from 'src/modules/catalog';

@Module({
  imports: [PrismaModule, BusinessModule, InventoryModule, CatalogModule],
  controllers: [MenuController],
  providers: [MenuService, AuditLogService],
  exports: [MenuService],
})
export class MenuModule {}
