import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpContext } from '../interfaces';
import { registerOrderTools } from './order.tools';
import { registerMenuTools } from './menu.tools';
import { registerTableTools } from './table.tools';
import { registerInventoryTools } from './inventory.tools';
import { registerPaymentTools } from './payment.tools';
import { registerAnalyticsTools } from './analytics.tools';
import { registerTeamTools } from './team.tools';
import { registerExpenseTools } from './expense.tools';
import { registerSearchTools } from './search.tools';
import { registerCustomerTools } from './customer.tools';
import { registerReservationTools } from './reservation.tools';
import { registerWaitlistTools } from './waitlist.tools';
import { registerDeliveryTools } from './delivery.tools';
import { registerKitchenStationTools } from './kitchen-station.tools';
import { registerLoyaltyTools } from './loyalty.tools';
import { registerCouponTools } from './coupon.tools';
import { registerCashDrawerTools } from './cash-drawer.tools';
import { registerReceiptTools } from './receipt.tools';
import { registerTaxTools } from './tax.tools';
import { registerPurchaseOrderTools } from './purchase-order.tools';
import { registerAccountingTools } from './accounting.tools';
import { registerSubscriptionTools } from './subscription.tools';
import { registerFranchiseTools } from './franchise.tools';
import { registerStaffScheduleTools } from './staff-schedule.tools';
import { registerNotificationTools } from './notification.tools';
import { registerAnnouncementTools } from './announcement.tools';
import { registerReviewTools } from './review.tools';
import { registerQrTools } from './qr.tools';
import { registerOnboardingTools } from './onboarding.tools';

/**
 * Registers every tool group on a per-session MCP server.
 *
 * Each register* function is responsible for its own gating and returns early
 * when the API key lacks the relevant scope, so a tool the key cannot use is
 * never registered — the model does not see it at all.
 *
 * Destructive tools (delete / cancel / refund / irreversible sends) are
 * additionally gated on `ctx.canDestruct()`, which is true only when the key
 * was minted with the explicit `destructive` scope.
 */
export function registerAllTools(server: McpServer, ctx: McpContext): void {
  // Core operations
  registerOrderTools(server, ctx);
  registerMenuTools(server, ctx);
  registerTableTools(server, ctx);
  registerInventoryTools(server, ctx);
  registerPaymentTools(server, ctx);
  registerAnalyticsTools(server, ctx);
  registerTeamTools(server, ctx);
  registerExpenseTools(server, ctx);
  registerSearchTools(server, ctx);

  // Customer-facing operations
  registerCustomerTools(server, ctx);
  registerReservationTools(server, ctx);
  registerWaitlistTools(server, ctx);
  registerDeliveryTools(server, ctx);
  registerKitchenStationTools(server, ctx);

  // Money & loyalty
  registerLoyaltyTools(server, ctx);
  registerCouponTools(server, ctx);
  registerCashDrawerTools(server, ctx);
  registerReceiptTools(server, ctx);
  registerTaxTools(server, ctx);

  // Back office
  registerPurchaseOrderTools(server, ctx);
  registerAccountingTools(server, ctx);
  registerSubscriptionTools(server, ctx);
  registerFranchiseTools(server, ctx);
  registerStaffScheduleTools(server, ctx);

  // Comms & configuration
  registerNotificationTools(server, ctx);
  registerAnnouncementTools(server, ctx);
  registerReviewTools(server, ctx);
  registerQrTools(server, ctx);
  registerOnboardingTools(server, ctx);
}
