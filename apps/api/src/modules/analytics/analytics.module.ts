import { Module } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService } from '@nestjs/core';
import { TABLE_STATS, tableStatsPort } from 'src/lib/packs/table-stats.port';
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
import { DayCloseService } from './reports/day-close.service';
import { ReportsService } from './reports/reports.service';
import { SalesRollupService } from './sales-rollup.service';
import { SalespeopleService } from './salespeople.service';
import { RetailReportsController } from './retail-reports.controller';
import { RetailReportsService } from './retail-reports.service';
import { PredictionController } from './predictions/prediction.controller';
import { PredictionService } from './predictions/prediction.service';
import { PrismaModule } from 'src/modules/prisma';
import { BusinessModule } from 'src/modules/business';
import { PaymentModule } from 'src/modules/payment';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { ExpenseModule } from 'src/modules/expense';
import { InventoryModule } from 'src/modules/inventory';
import { TeamModule } from 'src/modules/team';
import { TaxModule } from 'src/modules/tax';

@Module({
  imports: [
    PrismaModule,
    BusinessModule,
    PaymentModule,
    CashDrawerModule,
    ExpenseModule,
    DiscoveryModule,
    InventoryModule,
    TeamModule,
    TaxModule,
  ],
  controllers: [
    HomeController,
    OwnerHomeController,
    AnalyticsController,
    ReportBuilderController,
    PredictionController,
    RetailReportsController,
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
    DayCloseService,
    SalesRollupService,
    SalespeopleService,
    RetailReportsService,
    PredictionService,
    // ORD-2: the table pack's figures (registered by TableModule).
    {
      provide: TABLE_STATS,
      inject: [DiscoveryService],
      useFactory: tableStatsPort,
    },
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
