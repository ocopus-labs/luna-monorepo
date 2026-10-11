import { OrderService } from 'src/modules/order';
import { MenuService } from 'src/modules/menu';
import { TableService } from 'src/modules/table';
import {
  CountService,
  InventoryService,
  VarianceService,
} from 'src/modules/inventory';
import { PaymentService } from 'src/modules/payment';
import {
  AnalyticsService,
  AnalyticsTrendsService,
} from 'src/modules/analytics';
import { TeamService } from 'src/modules/team';
import { ExpenseService } from 'src/modules/expense';
import { SearchService } from 'src/modules/search';
import { BusinessService } from 'src/modules/business';
import {
  CustomerService,
  SegmentService,
  CampaignService,
} from 'src/modules/customer';
import { ReservationService } from 'src/modules/reservation';
import { WaitlistService } from 'src/modules/waitlist';
import { DeliveryService, DeliveryZoneService } from 'src/modules/delivery';
import { KitchenStationService } from 'src/modules/kitchen-station';
import { LoyaltyService } from 'src/modules/loyalty';
import { CouponService } from 'src/modules/coupon';
import { CashDrawerService } from 'src/modules/cash-drawer';
import { ReceiptDeliveryService } from 'src/modules/receipt';
import { TaxService, TaxExportService, EinvoiceService } from 'src/modules/tax';
import { AccountingService } from 'src/modules/accounting';
import { PurchaseOrderService } from 'src/modules/purchase-order';
import {
  SubscriptionService,
  UsageTrackingService,
} from 'src/modules/subscription';
import { FranchiseService } from 'src/modules/franchise';
import { ScheduleService } from 'src/modules/schedule';
import { NotificationService } from 'src/modules/notification';
import { AnnouncementService } from 'src/modules/announcement';
import { ReviewService } from 'src/modules/review';
import { QrService } from 'src/modules/qr';
import { OnboardingService } from 'src/modules/onboarding';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface McpContext {
  businessId: string;
  userId: string;
  userName: string;
  /**
   * Absent when the caller is the in-process assistant rather than an external
   * MCP client — it authenticates as the operator's session, so there is no key
   * to name. Only `audit()` implementations read these.
   */
  apiKeyId?: string;
  apiKeyName?: string;
  scopes: string[];
  permissions: string[];
  /**
   * The caller's business role, when the transport knows it (the API-key
   * path does). Tools gate on `permissions`; this only feeds services that
   * record who acted (e.g. `CustomerViewer`). Absent means "unknown".
   */
  role?: string;
  /**
   * Scopes whose tool groups register read tools only — the business is in
   * its feature grace period (L3). Absent/empty means no restriction.
   */
  readOnlyScopes?: readonly string[];

  /**
   * Where the call comes from. Anything but `agent` (the in-app assistant,
   * which has its own approval gate and audit) gets the MCP write-scope
   * policy and per-call audit in `registerAllTools` (BE-KEY-01/09). Fails
   * closed: a context that forgets to say gets the policy.
   */
  source?: 'mcp' | 'agent';
  /**
   * Audit hooks for state-changing MCP tool calls (BE-KEY-01). `start` writes
   * the row before the tool runs and throws if it can't, so an unaudited write
   * never happens; `finish` records the outcome, best-effort.
   */
  toolAudit?: {
    start(toolName: string, params: unknown): Promise<string>;
    finish(
      auditId: string,
      outcome: { status: 'completed' | 'failed'; durationMs: number },
    ): Promise<void>;
  };

  hasScope(scope: string): boolean;
  hasPermission(perm: string): boolean;
  /**
   * True only when the key was minted with the explicit `destructive` scope.
   * Tools that delete data, move money, close a financial period, or fire an
   * irreversible outbound message must be registered behind this. Tools gated
   * this way are not registered at all for keys without the scope — the model
   * never sees them, so it cannot attempt them.
   */
  canDestruct(): boolean;
  audit(
    action: string,
    resource: string,
    resourceId: string | null,
    details?: Record<string, unknown>,
  ): Promise<void>;

  // Injected services
  orderService: OrderService;
  menuService: MenuService;
  tableService: TableService;
  inventoryService: InventoryService;
  /** Stock counts and the variance report (phase B). */
  countService?: CountService;
  varianceService?: VarianceService;
  paymentService: PaymentService;
  analyticsService: AnalyticsService;
  /** Trend, breakdown and heatmap on the one definition of sales (BE-ANA-24). */
  analyticsTrendsService?: AnalyticsTrendsService;
  teamService: TeamService;
  expenseService: ExpenseService;
  searchService: SearchService;
  businessService: BusinessService;
  customerService: CustomerService;
  segmentService: SegmentService;
  campaignService: CampaignService;
  reservationService: ReservationService;
  waitlistService: WaitlistService;
  deliveryService: DeliveryService;
  deliveryZoneService: DeliveryZoneService;
  kitchenStationService: KitchenStationService;
  loyaltyService: LoyaltyService;
  couponService: CouponService;
  cashDrawerService: CashDrawerService;
  receiptDeliveryService: ReceiptDeliveryService;
  taxService: TaxService;
  taxExportService: TaxExportService;
  einvoiceService: EinvoiceService;
  accountingService: AccountingService;
  purchaseOrderService: PurchaseOrderService;
  subscriptionService: SubscriptionService;
  usageTrackingService: UsageTrackingService;
  franchiseService: FranchiseService;
  scheduleService: ScheduleService;
  notificationService: NotificationService;
  announcementService: AnnouncementService;
  reviewService: ReviewService;
  qrService: QrService;
  onboardingService: OnboardingService;
  prisma: PrismaService;
}
