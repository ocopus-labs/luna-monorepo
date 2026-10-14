import { Module } from '@nestjs/common';
import { AnalyticsController, HomeController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { AnalyticsChannelsService } from './channels.service';
import { HomeService } from './home.service';
import { OwnerHomeController } from './owner-home.controller';
import { OwnerHomeService } from './owner-home.service';
import { AnalyticsTrendsService } from './trends.service';
import { AnalyticsCacheService } from './analytics-cache.service';
import { ReportBuilderController } from './reports/report-builder.controller';
import { ReportBuilderService } from './reports/report-builder.service';
import { ReportsService } from './reports/reports.service';
import { SalesRollupService } from './sales-rollup.service';
import { PredictionController } from './predictions/prediction.controller';
import { PredictionService } from './predictions/prediction.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { PaymentModule } from '../payment/payment.module';
import { CashDrawerModule } from '../cash-drawer/cash-drawer.module';
import { ExpenseModule } from '../expense/expense.module';
import { TableModule } from '../table/table.module';
import { InventoryModule } from '../inventory/inventory.module';
import { TeamModule } from '../team/team.module';

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    PaymentModule,
    CashDrawerModule,
    ExpenseModule,
    TableModule,
    InventoryModule,
    TeamModule,
  ],
  controllers: [
    HomeController,
    OwnerHomeController,
    AnalyticsController,
    ReportBuilderController,
    PredictionController,
  ],
  providers: [
    AnalyticsService,
    AnalyticsChannelsService,
    AnalyticsTrendsService,
    AnalyticsCacheService,
    HomeService,
    OwnerHomeService,
    ReportBuilderService,
    ReportsService,
    SalesRollupService,
    PredictionService,
  ],
  exports: [
    AnalyticsService,
    AnalyticsTrendsService,
    AnalyticsCacheService,
    HomeService,
    ReportBuilderService,
    ReportsService,
    SalesRollupService,
    PredictionService,
  ],
})
export class AnalyticsModule {}
