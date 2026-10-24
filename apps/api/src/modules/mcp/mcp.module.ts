import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { PrismaModule } from 'src/modules/prisma';
import { OrderModule } from 'src/modules/order';
import { MenuModule } from 'src/modules/menu';
import { InventoryModule } from 'src/modules/inventory';
import { PaymentModule } from 'src/modules/payment';
import { AnalyticsModule } from 'src/modules/analytics';
import { TeamModule } from 'src/modules/team';
import { ExpenseModule } from 'src/modules/expense';
import { SearchModule } from 'src/modules/search';
import { BusinessModule } from 'src/modules/business';
import { CustomerModule } from 'src/modules/customer';
import { LoyaltyModule } from 'src/modules/loyalty';
import { CouponModule } from 'src/modules/coupon';
import { CashDrawerModule } from 'src/modules/cash-drawer';
import { ReceiptDeliveryModule } from 'src/modules/receipt';
import { TaxModule } from 'src/modules/tax';
import { AccountingModule } from 'src/modules/accounting';
import { PurchaseOrderModule } from 'src/modules/purchase-order';
import { SubscriptionModule } from 'src/modules/subscription';
import { FranchiseModule } from 'src/modules/franchise';
// NOTE: the schedule module's class is StaffScheduleModule, not ScheduleModule.
import { StaffScheduleModule } from 'src/modules/schedule';
import { NotificationModule } from 'src/modules/notification';
import { AnnouncementModule } from 'src/modules/announcement';
import { ReviewModule } from 'src/modules/review';
import { OnboardingModule } from 'src/modules/onboarding';
import { MailModule } from 'src/modules/mail';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';
import { ApiKeyController } from './api-key.controller';
import { ApiKeyService } from './api-key.service';
import { McpContextFactory } from './mcp-context.factory';
import { McpSessionStore } from './mcp-session-store';

/**
 * The MCP server and the assistant's tool context. Core only (BND-3b): the
 * vertical packs' tools (tables, reservations, waitlist, delivery, kitchen,
 * QR) are registered by the packs under `MCP_TOOL_PROVIDERS` and found
 * through `DiscoveryModule`, so this module imports no pack.
 */
@Module({
  imports: [
    DiscoveryModule,
    PrismaModule,
    OrderModule,
    MenuModule,
    InventoryModule,
    PaymentModule,
    AnalyticsModule,
    TeamModule,
    ExpenseModule,
    SearchModule,
    BusinessModule,
    CustomerModule,
    LoyaltyModule,
    CouponModule,
    CashDrawerModule,
    ReceiptDeliveryModule,
    TaxModule,
    AccountingModule,
    PurchaseOrderModule,
    SubscriptionModule,
    FranchiseModule,
    StaffScheduleModule,
    NotificationModule,
    AnnouncementModule,
    ReviewModule,
    OnboardingModule,
    MailModule,
  ],
  controllers: [McpController, ApiKeyController],
  providers: [McpService, ApiKeyService, McpContextFactory, McpSessionStore],
  exports: [McpService, ApiKeyService, McpContextFactory],
})
export class McpModule {}
