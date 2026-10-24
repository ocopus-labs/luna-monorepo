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
import { ReportsService } from './reports/reports.service';
import { SalesRollupService } from './sales-rollup.service';
import { PredictionController } from './predictions/prediction.controller';
import { PredictionService } from './predictions/prediction.service';
import { PrismaModule } from '../prisma/prisma.module';
import { BusinessModule } from '../business/business.module';
import { PaymentModule } from '../payment/payment.module';
import { CashDrawerModule } from '../cash-drawer/cash-drawer.module';
import { ExpenseModule } from '../expense/expense.module';
import { InventoryModule } from '../inventory/inventory.module';
import { TeamModule } from '../team/team.module';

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
