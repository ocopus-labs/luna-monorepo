import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { AuditLogService } from 'src/lib/common';
import { FranchiseModule } from 'src/modules/franchise';
import { PromotionService } from './promotion.service';
import { PromotionController } from './promotion.controller';
import { BrandPromotionController } from './brand-promotion.controller';

/**
 * RX-21: setting schemes up (outlet and brand HQ). Pricing them is the order
 * path's (`src/lib/promotions` + `@ocopus/domain` `resolvePromotions`); this
 * module owns no part of a sale.
 */
@Module({
  imports: [PrismaModule, FranchiseModule],
  controllers: [PromotionController, BrandPromotionController],
  providers: [PromotionService, AuditLogService],
  exports: [PromotionService],
})
export class PromotionModule {}
