import { Injectable, Logger, Optional } from '@nestjs/common';

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';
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
import { McpContext } from './interfaces';
import { DESTRUCTIVE_SCOPE } from './scopes';

/** Who the tools are running on behalf of, and what they may reach. */
export interface McpContextInput {
  businessId: string;
  userId: string;
  userName: string;
  scopes: string[];
  permissions: string[];
  /** The caller's business role, if known; see McpContext.role. */
  role?: string;
  /** Scopes limited to read tools (feature grace period); see McpContext. */
  readOnlyScopes?: readonly string[];
  /**
   * Where the call came from, recorded on every audit row. `mcp` is an external
   * client holding an API key; `agent` is the in-process assistant, driven by a
   * signed-in operator with no key involved.
   */
  source: 'mcp' | 'agent';
  apiKeyId?: string;
  apiKeyName?: string;
  /** Assistant conversation the call belongs to, for `source: 'agent'`. */
  agentSessionId?: string;
}

/**
 * Builds the context the 204 MCP tools execute against.
 *
 * This class exists to hold the fan-out. Every tool reaches its feature service
 * through `McpContext`, so something has to inject all 37 of them; before B2
 * that was `McpService`, which meant the assistant could not build a context
 * without going through the HTTP loopback and an operator API key. Pulling the
 * wiring out lets `AgentToolsService` build one directly.
 *
 * It does not *reduce* the fan-out — backend audit §4.4 stands, and this class
 * is now the single place that would have to change to fix it.
 */
@Injectable()
export class McpContextFactory {
  private readonly logger = new Logger(McpContextFactory.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderService: OrderService,
    private readonly menuService: MenuService,
    private readonly tableService: TableService,
    private readonly inventoryService: InventoryService,
    private readonly paymentService: PaymentService,
    private readonly analyticsService: AnalyticsService,
    private readonly analyticsTrendsService: AnalyticsTrendsService,
    private readonly teamService: TeamService,
    private readonly expenseService: ExpenseService,
    private readonly searchService: SearchService,
    private readonly businessService: BusinessService,
    private readonly customerService: CustomerService,
    private readonly segmentService: SegmentService,
    private readonly campaignService: CampaignService,
    private readonly reservationService: ReservationService,
    private readonly waitlistService: WaitlistService,
    private readonly deliveryService: DeliveryService,
    private readonly deliveryZoneService: DeliveryZoneService,
    private readonly kitchenStationService: KitchenStationService,
    private readonly loyaltyService: LoyaltyService,
    private readonly couponService: CouponService,
    private readonly cashDrawerService: CashDrawerService,
    private readonly receiptDeliveryService: ReceiptDeliveryService,
    private readonly taxService: TaxService,
    private readonly taxExportService: TaxExportService,
    private readonly einvoiceService: EinvoiceService,
    private readonly accountingService: AccountingService,
    private readonly purchaseOrderService: PurchaseOrderService,
    private readonly subscriptionService: SubscriptionService,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly franchiseService: FranchiseService,
    private readonly scheduleService: ScheduleService,
    private readonly notificationService: NotificationService,
    private readonly announcementService: AnnouncementService,
    private readonly reviewService: ReviewService,
    private readonly qrService: QrService,
    private readonly onboardingService: OnboardingService,
    @Optional() private readonly countService?: CountService,
    @Optional() private readonly varianceService?: VarianceService,
  ) {}

  /**
   * Record that a state-changing tool is *about* to run, and refuse to let it
   * if the record cannot be written.
   *
   * Backend audit §4.2 asked for the audit write on a destructive call to be
   * hard rather than best-effort. It cannot be done at the existing call sites:
   * `ctx.audit` fires after the service has committed, so a throw there
   * announces a failure for a change that already happened and invites a retry
   * that refunds the customer twice.
   *
   * Writing the intent *first* gets the guarantee without that hazard. If this
   * throws, nothing has been changed yet and retrying is safe.
   *
   * The row says `status: 'attempted'`; `completeIntent` appends an outcome
   * row (`<action>.outcome`, `details.intentId` pointing back) with
   * `completed` or `failed`. Audit rows are append-only at the database
   * (compliance PR-6 hash chain), so the intent is never edited. An intent
   * with no outcome row is an explicit, queryable statement that a
   * state-changing call started and its outcome was never observed — the
   * process died, or the outcome write failed — rather than something an
   * auditor has to infer from an absence.
   *
   * This is still not the same as writing inside the service's own transaction.
   * Prisma has no ambient transaction context here, so that would mean either
   * threading a transaction handle through all 37 feature services or adopting
   * a CLS-based propagation layer; both are larger changes than this one and
   * are recorded as still open.
   */
  async recordIntent(args: {
    context: McpContextInput;
    toolName: string;
    toolCallId?: string;
    /** Already redacted by the caller — this row is not a place for PII. */
    arguments?: unknown;
  }): Promise<string> {
    const { context } = args;
    const row = await this.prisma.auditLog.create({
      data: {
        restaurantId: context.businessId,
        userId: context.userId,
        action: 'assistant.tool_intent',
        resource: 'agent_tool',
        resourceId: args.toolCallId ?? null,
        details: {
          tool: args.toolName,
          status: 'attempted',
          arguments: (args.arguments ?? null) as never,
          source: context.source,
          ...(context.agentSessionId
            ? { agentSessionId: context.agentSessionId }
            : {}),
        },
      },
      select: { id: true },
    });
    return row.id;
  }

  /**
   * Record what actually happened to an intent, as a new row beside it.
   *
   * Best-effort by necessity — it runs after the tool has already changed the
   * data, so throwing here would report a failure for something that succeeded.
   * That is exactly why the intent row exists first: the worst case is an
   * intent without an outcome, which overstates uncertainty, never a call
   * with no record at all.
   */
  async completeIntent(
    auditLogId: string,
    outcome: {
      status: 'completed' | 'failed';
      durationMs: number;
      error?: string;
    },
  ): Promise<void> {
    try {
      const intent = await this.prisma.auditLog.findUnique({
        where: { id: auditLogId },
        select: {
          restaurantId: true,
          userId: true,
          action: true,
          resource: true,
          resourceId: true,
          details: true,
        },
      });
      if (!intent) throw new Error('intent row not found');
      const details =
        intent.details && typeof intent.details === 'object'
          ? (intent.details as Record<string, unknown>)
          : {};

      await this.prisma.auditLog.create({
        data: {
          restaurantId: intent.restaurantId,
          userId: intent.userId,
          action: `${intent.action}.outcome`,
          resource: intent.resource,
          resourceId: intent.resourceId,
          details: {
            intentId: auditLogId,
            tool: (details.tool as string | undefined) ?? null,
            source: (details.source as string | undefined) ?? null,
            status: outcome.status,
            durationMs: outcome.durationMs,
            // Append-only for a year: never a raw message with contact details.
            ...(outcome.error
              ? { error: scrubContactDetails(outcome.error) }
              : {}),
          },
        },
      });
    } catch (err) {
      this.logger.error(
        `Failed to record the outcome of audit intent ${auditLogId}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * Audit row for one state-changing MCP tool call (BE-KEY-01), written
   * before the tool runs. It names the key, its minter and the tool, and
   * records only the argument *names*: values can carry customer details.
   * Throws if the row can't be written, so the call doesn't run unaudited.
   */
  async recordMcpToolCall(
    input: McpContextInput,
    toolName: string,
    params: unknown,
  ): Promise<string> {
    const argumentNames =
      params && typeof params === 'object' && !Array.isArray(params)
        ? Object.keys(params).sort()
        : [];
    const row = await this.prisma.auditLog.create({
      data: {
        restaurantId: input.businessId,
        userId: input.userId,
        action: 'mcp.tool_call',
        resource: 'mcp_tool',
        resourceId: input.apiKeyId ?? null,
        details: {
          tool: toolName,
          status: 'attempted',
          source: 'mcp',
          apiKeyId: input.apiKeyId ?? null,
          apiKeyName: input.apiKeyName ?? null,
          argumentNames,
        },
      },
      select: { id: true },
    });
    return row.id;
  }

  build(input: McpContextInput): McpContext {
    const { scopes, permissions } = input;

    // Arrow functions throughout, so `this` stays the factory. The previous
    // shape used object-literal methods reading `this.scopes`, which meant the
    // gate answers depended on the object the tool happened to call them on.
    return {
      businessId: input.businessId,
      userId: input.userId,
      userName: input.userName,
      apiKeyId: input.apiKeyId,
      apiKeyName: input.apiKeyName,
      scopes,
      permissions,
      ...(input.role ? { role: input.role } : {}),
      readOnlyScopes: input.readOnlyScopes ?? [],
      source: input.source,
      ...(input.source === 'mcp'
        ? {
            toolAudit: {
              start: (toolName: string, params: unknown) =>
                this.recordMcpToolCall(input, toolName, params),
              finish: (
                auditId: string,
                outcome: { status: 'completed' | 'failed'; durationMs: number },
              ) => this.completeIntent(auditId, outcome),
            },
          }
        : {}),

      hasScope: (scope: string): boolean => scopes.includes(scope),
      hasPermission: (perm: string): boolean => permissions.includes(perm),
      canDestruct: (): boolean => scopes.includes(DESTRUCTIVE_SCOPE),
      audit: async (
        action: string,
        resource: string,
        resourceId: string | null,
        details?: Record<string, unknown>,
      ): Promise<void> => {
        try {
          await this.prisma.auditLog.create({
            data: {
              restaurantId: input.businessId,
              userId: input.userId,
              action,
              resource,
              resourceId,
              details: {
                ...details,
                source: input.source,
                ...(input.apiKeyId ? { apiKeyId: input.apiKeyId } : {}),
                ...(input.apiKeyName ? { apiKeyName: input.apiKeyName } : {}),
                ...(input.agentSessionId
                  ? { agentSessionId: input.agentSessionId }
                  : {}),
              },
            },
          });
        } catch (err) {
          // Best-effort by necessity: this runs *after* the service call has
          // already committed, so throwing here would report a failure for a
          // change that happened — and invite a retry that applies it twice.
          // The guarantee for mutations comes from `recordIntent` below, which
          // runs before the call and fails closed.
          //
          // Logged at error level rather than warn: an audit row that never
          // arrived is an alertable event, not a curiosity.
          this.logger.error(
            `Failed to write audit row ${action} on ${resource}` +
              `${resourceId ? ` (${resourceId})` : ''} for business ${input.businessId}: ` +
              (err instanceof Error ? err.message : String(err)),
          );
        }
      },

      // Injected services
      orderService: this.orderService,
      menuService: this.menuService,
      tableService: this.tableService,
      inventoryService: this.inventoryService,
      paymentService: this.paymentService,
      analyticsService: this.analyticsService,
      analyticsTrendsService: this.analyticsTrendsService,
      teamService: this.teamService,
      expenseService: this.expenseService,
      searchService: this.searchService,
      businessService: this.businessService,
      customerService: this.customerService,
      segmentService: this.segmentService,
      campaignService: this.campaignService,
      reservationService: this.reservationService,
      waitlistService: this.waitlistService,
      deliveryService: this.deliveryService,
      deliveryZoneService: this.deliveryZoneService,
      kitchenStationService: this.kitchenStationService,
      loyaltyService: this.loyaltyService,
      couponService: this.couponService,
      cashDrawerService: this.cashDrawerService,
      receiptDeliveryService: this.receiptDeliveryService,
      taxService: this.taxService,
      taxExportService: this.taxExportService,
      einvoiceService: this.einvoiceService,
      accountingService: this.accountingService,
      purchaseOrderService: this.purchaseOrderService,
      subscriptionService: this.subscriptionService,
      usageTrackingService: this.usageTrackingService,
      franchiseService: this.franchiseService,
      scheduleService: this.scheduleService,
      notificationService: this.notificationService,
      announcementService: this.announcementService,
      reviewService: this.reviewService,
      qrService: this.qrService,
      onboardingService: this.onboardingService,
      countService: this.countService,
      varianceService: this.varianceService,
      prisma: this.prisma,
    };
  }
}
