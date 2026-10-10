import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpContext } from '../interfaces';
import { isReadOnlyToolName } from '../destructive-tools';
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
import { registerCampaignTools } from './campaign.tools';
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
type ToolGroup = [
  scope: string,
  register: (s: McpServer, c: McpContext) => void,
];

/**
 * Every tool group with the one scope its register function gates on. The
 * scope is repeated here (each module also checks it) so read-only mode can be
 * applied per group without touching the 30 modules.
 */
const TOOL_GROUPS: readonly ToolGroup[] = [
  // Core operations
  ['orders', registerOrderTools],
  ['menu', registerMenuTools],
  ['tables', registerTableTools],
  ['inventory', registerInventoryTools],
  ['payments', registerPaymentTools],
  ['analytics', registerAnalyticsTools],
  ['team', registerTeamTools],
  ['expenses', registerExpenseTools],
  ['search', registerSearchTools],

  // Customer-facing operations
  ['customers', registerCustomerTools],
  ['reservations', registerReservationTools],
  ['waitlist', registerWaitlistTools],
  ['delivery', registerDeliveryTools],
  ['kitchen', registerKitchenStationTools],

  // Money & loyalty
  ['loyalty', registerLoyaltyTools],
  ['coupons', registerCouponTools],
  ['campaigns', registerCampaignTools],
  ['cash-drawer', registerCashDrawerTools],
  ['receipts', registerReceiptTools],
  ['tax', registerTaxTools],

  // Back office
  ['purchase-orders', registerPurchaseOrderTools],
  ['accounting', registerAccountingTools],
  ['subscription', registerSubscriptionTools],
  ['franchise', registerFranchiseTools],
  ['staff-schedule', registerStaffScheduleTools],

  // Comms & configuration
  ['notifications', registerNotificationTools],
  ['announcements', registerAnnouncementTools],
  ['reviews', registerReviewTools],
  ['qr', registerQrTools],
  ['onboarding', registerOnboardingTools],
];

/**
 * A view of `server` that registers only read-only tools (`list-`, `get-`, …;
 * see `isReadOnlyToolName`). Everything other than `tool()` passes through.
 */
function readOnlyView(server: McpServer): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'tool') {
        return (name: string, ...rest: unknown[]) => {
          if (!isReadOnlyToolName(name)) return undefined;
          const result: unknown = (
            target.tool as (...a: unknown[]) => unknown
          ).call(target, name, ...rest);
          return result;
        };
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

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
 *
 * Groups whose scope is in `ctx.readOnlyScopes` register their read tools only
 * — the MCP and assistant equivalent of the HTTP feature grace period, where
 * extras stay readable but writes 403 `FEATURE_GRACE_READONLY` (L3).
 */
export function registerAllTools(server: McpServer, ctx: McpContext): void {
  const readOnly = new Set(ctx.readOnlyScopes ?? []);
  for (const [scope, register] of TOOL_GROUPS) {
    register(readOnly.has(scope) ? readOnlyView(server) : server, ctx);
  }
}
