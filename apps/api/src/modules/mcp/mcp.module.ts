import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/modules/prisma/prisma.module';
import { OrderModule } from 'src/modules/order/order.module';
import { MenuModule } from 'src/modules/menu/menu.module';
import { TableModule } from 'src/modules/table/table.module';
import { InventoryModule } from 'src/modules/inventory/inventory.module';
import { PaymentModule } from 'src/modules/payment/payment.module';
import { AnalyticsModule } from 'src/modules/analytics/analytics.module';
import { TeamModule } from 'src/modules/team/team.module';
import { ExpenseModule } from 'src/modules/expense/expense.module';
import { SearchModule } from 'src/modules/search';
import { BusinessModule } from 'src/modules/business/business.module';
import { CustomerModule } from 'src/modules/customer';
import { ReservationModule } from 'src/modules/reservation';
import { WaitlistModule } from 'src/modules/waitlist';
import { DeliveryModule } from 'src/modules/delivery';
import { KitchenStationModule } from 'src/modules/kitchen-station';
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
import { QrModule } from 'src/modules/qr';
import { OnboardingModule } from 'src/modules/onboarding';
import { MailModule } from 'src/modules/mail';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';
import { ApiKeyController } from './api-key.controller';
import { ApiKeyService } from './api-key.service';
import { McpContextFactory } from './mcp-context.factory';
import { McpSessionStore } from './mcp-session-store';

@Module({
  imports: [
    PrismaModule,
    OrderModule,
    MenuModule,
    TableModule,
    InventoryModule,
    PaymentModule,
    AnalyticsModule,
    TeamModule,
    ExpenseModule,
    SearchModule,
    BusinessModule,
    CustomerModule,
    ReservationModule,
    WaitlistModule,
    DeliveryModule,
    KitchenStationModule,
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
    QrModule,
    OnboardingModule,
    MailModule,
  ],
  controllers: [McpController, ApiKeyController],
  providers: [McpService, ApiKeyService, McpContextFactory, McpSessionStore],
  exports: [McpService, ApiKeyService, McpContextFactory],
})
export class McpModule {}
