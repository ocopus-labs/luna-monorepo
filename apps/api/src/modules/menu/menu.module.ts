import { Module } from '@nestjs/common';
import { MenuController } from './menu.controller';
import { MenuService } from './menu.service';
import { MenuVariantController } from './menu-variant.controller';
import { MenuVariantService } from './menu-variant.service';
import { MenuVariantGenerateService } from './menu-variant-generate.service';
import { MenuStockReadService } from './menu-stock-reads.service';
import { MenuStarterLibraryService } from './menu-starter-library.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { InventoryModule } from 'src/modules/inventory';
import { AuditLogService } from 'src/lib/common';
import { CatalogModule } from 'src/modules/catalog';

@Module({
  imports: [PrismaModule, BusinessModule, InventoryModule, CatalogModule],
  // CAT-9: item variants and the unified code lookup (`MenuVariantController`).
  controllers: [MenuController, MenuVariantController],
  providers: [
    MenuService,
    MenuVariantService,
    MenuVariantGenerateService,
    MenuStockReadService,
    MenuStarterLibraryService,
    AuditLogService,
  ],
  exports: [MenuService, MenuVariantService, MenuVariantGenerateService],
})
export class MenuModule {}
