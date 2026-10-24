import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpContext } from '../interfaces';
import type {
  McpRegister,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { scopeHasWriteAccess } from '@ocopus/domain';
import { isMcpMoneyTool, isReadOnlyToolName } from '../destructive-tools';
import { registerOrderTools } from './order.tools';
import { registerMenuTools } from './menu.tools';
import { registerInventoryTools } from './inventory.tools';
import { registerPaymentTools } from './payment.tools';
import { registerAnalyticsTools } from './analytics.tools';
import { registerTeamTools } from './team.tools';
import { registerExpenseTools } from './expense.tools';
import { registerSearchTools } from './search.tools';
import { registerCustomerTools } from './customer.tools';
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
import { presentContactDeep } from 'src/lib/crypto';
import { registerAnnouncementTools } from './announcement.tools';
import { registerReviewTools } from './review.tools';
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
type ToolGroup = [scope: string, register: McpRegister | typeof PACK];

/**
 * A slot a vertical pack fills (BND-3b): the pack registers the group under
 * `MCP_TOOL_PROVIDERS` and it arrives on `ctx.packTools`. The slot only keeps
 * the order the tools are offered in (what a model and an MCP client see)
 * the same as when these groups lived here; with the pack off it is empty.
 */
const PACK = Symbol('pack tool group');

/**
 * Every tool group with the one scope its register function gates on. The
 * scope is repeated here (each module also checks it) so read-only mode can be
 * applied per group without touching the 30 modules.
 */
const TOOL_GROUPS: readonly ToolGroup[] = [
  // Core operations
  ['orders', registerOrderTools],
  ['menu', registerMenuTools],
  ['tables', PACK],
  ['inventory', registerInventoryTools],
  ['payments', registerPaymentTools],
  ['analytics', registerAnalyticsTools],
  ['team', registerTeamTools],
  ['expenses', registerExpenseTools],
  ['search', registerSearchTools],

  // Customer-facing operations
  ['customers', registerCustomerTools],
  ['reservations', PACK],
  ['waitlist', PACK],
  ['delivery', PACK],
  ['kitchen', PACK],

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
  ['qr', PACK],
  ['onboarding', registerOnboardingTools],
];

/**
 * The core groups with the packs' groups in their slots, then any pack group
 * without a slot, in provider order.
 */
function toolGroups(
  packs: readonly McpToolProvider[],
): Array<[string, McpRegister]> {
  const fromPacks = packs.flatMap((p) => p.toolGroups);
  const out: Array<[string, McpRegister]> = [];
  const placed = new Set<unknown>();
  for (const [scope, register] of TOOL_GROUPS) {
    if (register !== PACK) {
      out.push([scope, register]);
      continue;
    }
    for (const g of fromPacks) {
      if (g.scope !== scope) continue;
      out.push([g.scope, g.register]);
      placed.add(g);
    }
  }
  for (const g of fromPacks) {
    if (!placed.has(g)) out.push([g.scope, g.register]);
  }
  return out;
}

/**
 * A tool result with every order/payment `customerInfo` presented as staff
 * screens see it (compliance PR-2): the sealed guest contact copies never
 * reach a model or an MCP client as ciphertext or a blind index, and the
 * phone, email and address go out masked, exactly as over HTTP
 * (`GuestContactInterceptor`). Non-JSON text and other parts pass through.
 */
export function presentToolResultContact(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return result;
  let touched = false;
  const next = content.map((part: unknown) => {
    const p = part as { type?: unknown; text?: unknown };
    if (p?.type !== 'text' || typeof p.text !== 'string') return part;
    if (!p.text.includes('"customerInfo"')) return part;
    try {
      const parsed = JSON.parse(p.text) as unknown;
      touched = true;
      return {
        ...(part as object),
        text: JSON.stringify(presentContactDeep(parsed), null, 2),
      };
    } catch {
      return part;
    }
  });
  return touched ? { ...(result as object), content: next } : result;
}

/** A view of `server` whose tool handlers' results pass `presentToolResultContact`. */
function guestContactView(server: McpServer): McpServer {
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'tool') {
        return (name: string, ...rest: unknown[]) => {
          const last = rest.length - 1;
          const args = [...rest];
          const handler = args[last];
          if (typeof handler === 'function') {
            args[last] = async (...a: unknown[]) =>
              presentToolResultContact(
                await (handler as (...x: unknown[]) => unknown)(...a),
              );
          }
          return (target.tool as (...a: unknown[]) => unknown).call(
            target,
            name,
            ...args,
          );
        };
      }
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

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

/** Wrap a tool handler so each call is audited before it runs (BE-KEY-01). */
function audited(
  name: string,
  handler: (...a: unknown[]) => unknown,
  audit: NonNullable<McpContext['toolAudit']>,
): (...a: unknown[]) => Promise<unknown> {
  return async (...args: unknown[]) => {
    // Fail closed: no audit row, no write. A tool with an input schema gets
    // `(params, extra)`; one without gets only `extra`, which isn't input.
    const auditId = await audit.start(
      name,
      args.length >= 2 ? args[0] : undefined,
    );
    const started = Date.now();
    try {
      const result = await handler(...args);
      const failed =
        !!result &&
        typeof result === 'object' &&
        (result as { isError?: unknown }).isError === true;
      await audit.finish(auditId, {
        status: failed ? 'failed' : 'completed',
        durationMs: Date.now() - started,
      });
      return result;
    } catch (err) {
      await audit.finish(auditId, {
        status: 'failed',
        durationMs: Date.now() - started,
      });
      throw err;
    }
  };
}

/**
 * The MCP write policy for one tool group (BE-KEY-09, AI-08). An API key has
 * no human approving each call, so on MCP a state-changing tool registers
 * only when the key holds a *write* permission of the group's scope, and a
 * money tool (`MCP_MONEY_TOOL_NAMES`) only when it also holds `destructive`.
 * Reads pass untouched. Every write that does register is audited.
 */
function mcpWritePolicyView(
  server: McpServer,
  scope: string,
  ctx: McpContext,
): McpServer {
  const canWrite = scopeHasWriteAccess(scope, ctx.permissions);
  return new Proxy(server, {
    get(target, prop, receiver) {
      if (prop === 'tool') {
        return (name: string, ...rest: unknown[]) => {
          const call = (args: unknown[]): unknown =>
            (target.tool as (...a: unknown[]) => unknown).call(
              target,
              name,
              ...args,
            );
          if (isReadOnlyToolName(name)) return call(rest);
          if (!canWrite) return undefined;
          if (isMcpMoneyTool(name) && !ctx.canDestruct()) return undefined;
          const last = rest.length - 1;
          if (ctx.toolAudit && typeof rest[last] === 'function') {
            const args = [...rest];
            args[last] = audited(
              name,
              rest[last] as (...a: unknown[]) => unknown,
              ctx.toolAudit,
            );
            return call(args);
          }
          return call(rest);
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
 *
 * Outside the assistant (`ctx.source !== 'agent'`) every group also goes through
 * `mcpWritePolicyView`: writes need a write permission in the scope, money
 * writes need `destructive`, and each write is audited (BE-KEY-01/09).
 */
export function registerAllTools(server: McpServer, ctx: McpContext): void {
  const readOnly = new Set(ctx.readOnlyScopes ?? []);
  const sealed = guestContactView(server);
  for (const [scope, register] of toolGroups(ctx.packTools ?? [])) {
    // Fails closed: anything that isn't the in-app assistant (which has its
    // own approval gate) gets the MCP write policy.
    const base =
      ctx.source === 'agent' ? sealed : mcpWritePolicyView(sealed, scope, ctx);
    register(readOnly.has(scope) ? readOnlyView(base) : base, ctx);
  }
}
