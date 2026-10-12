import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AggregatorSettingsController } from './aggregator.controller';
import { AggregatorSettingsService } from './aggregator-settings.service';

/**
 * Swiggy & Zomato orders, phase A (restroiq-gaps-brief §3): Settings ›
 * Online apps. The order path itself (create, quote, 9(5) tax, paid to the
 * app) lives in the order module (`order/order-aggregator.ts`); phase B's
 * UrbanPiper connection will live here.
 */
@Module({
  imports: [PrismaModule],
  controllers: [AggregatorSettingsController],
  providers: [AggregatorSettingsService],
  exports: [AggregatorSettingsService],
})
export class AggregatorModule {}
