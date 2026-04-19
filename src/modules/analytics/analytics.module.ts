import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { ReportBuilderController } from './reports/report-builder.controller';
import { ReportBuilderService } from './reports/report-builder.service';
import { PredictionController } from './predictions/prediction.controller';
import { PredictionService } from './predictions/prediction.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';

@Module({
  imports: [PrismaModule, BusinessModule],
  controllers: [
    AnalyticsController,
    ReportBuilderController,
    PredictionController,
  ],
  providers: [AnalyticsService, ReportBuilderService, PredictionService],
  exports: [AnalyticsService, ReportBuilderService, PredictionService],
})
export class AnalyticsModule {}
