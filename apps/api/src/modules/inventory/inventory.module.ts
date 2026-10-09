import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { RecipeController } from './recipe.controller';
import { InventoryService } from './inventory.service';
import { InventorySettingsService } from './inventory-settings.service';
import { OrderConsumptionService } from './order-consumption.service';
import { RecipeService } from './recipe.service';
import { StockAvailabilityService } from './stock-availability.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [InventoryController, RecipeController],
  providers: [
    InventoryService,
    InventorySettingsService,
    OrderConsumptionService,
    RecipeService,
    StockAvailabilityService,
    AuditLogService,
  ],
  exports: [
    InventoryService,
    OrderConsumptionService,
    RecipeService,
    StockAvailabilityService,
  ],
})
export class InventoryModule {}
