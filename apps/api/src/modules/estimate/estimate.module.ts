import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma';
import { OrderModule } from 'src/modules/order';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  EstimateController,
  EstimatePublicController,
} from './estimate.controller';
import { EstimateService } from './estimate.service';
import { EstimateConvertService } from './estimate-convert.service';
import { EstimateShareService } from './estimate-share.service';

/**
 * RX-70: estimates / quotations (commerce). `OrderModule` is a plain
 * import: pricing is the till's quote and conversion is `createOrder`;
 * nothing in orders points back here (the estimate is claimed by id
 * through `CreateOrderOptions.estimateId`).
 */
@Module({
  imports: [PrismaModule, OrderModule],
  controllers: [EstimateController, EstimatePublicController],
  providers: [
    EstimateService,
    EstimateConvertService,
    EstimateShareService,
    AuditLogService,
    PdfService,
  ],
  exports: [EstimateService],
})
export class EstimateModule {}
