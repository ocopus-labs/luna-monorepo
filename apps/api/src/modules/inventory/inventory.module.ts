import { Module } from '@nestjs/common';
import { InventoryController } from './inventory.controller';
import { RecipeController } from './recipe.controller';
import { InventoryService } from './inventory.service';
import { InventorySettingsService } from './inventory-settings.service';
import { OrderConsumptionService } from './order-consumption.service';
import { RecipeService } from './recipe.service';
import { StockAvailabilityService } from './stock-availability.service';
import { CountService } from './count.service';
import { VarianceService } from './variance.service';
import { RefundRestockService } from './refund-restock.service';
import { CountController } from './count.controller';
import { ProductionController } from './production.controller';
import { ProductionService } from './production.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { AuditLogService } from 'src/lib/common';

@Module({
  imports: [PrismaModule, BusinessModule],
  // CountController and ProductionController first: their static segments
  // (`counts`, `variance`, `wastage`, `prep/*`) must win over the item
  // controller's `:id`.
  controllers: [
    CountController,
    ProductionController,
    InventoryController,
    RecipeController,
  ],
  providers: [
    InventoryService,
    InventorySettingsService,
    OrderConsumptionService,
    RecipeService,
    StockAvailabilityService,
    CountService,
    VarianceService,
    RefundRestockService,
    ProductionService,
    AuditLogService,
  ],
  exports: [
    InventoryService,
    OrderConsumptionService,
    RecipeService,
    StockAvailabilityService,
    CountService,
    VarianceService,
    RefundRestockService,
    ProductionService,
  ],
})
export class InventoryModule {}
