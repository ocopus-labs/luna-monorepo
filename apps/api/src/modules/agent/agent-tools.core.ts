/**
 * Role-derived tool access, plus the plumbing that turns the MCP tool
 * registrations into something the AI SDK can call directly.
 *
 * Deliberately free of any `ai` or `@modelcontextprotocol/sdk` import. Both are
 * ESM-only and cannot be loaded by the CommonJS Jest transform, and
 * `mcp/interfaces` drags in all 37 feature services. Keeping the decisions here
 * — who may use which tools, and how a tool result is shaped — lets them be
 * unit-tested directly, while `agent-tools.service.ts` does the SDK wiring.
 */

import {
  DESTRUCTIVE_SCOPE,
  FEATURE_SCOPES,
  filterScopesByFeatures,
  graceReadOnlyScopes,
  isAgentRole,
  isWarehouse,
  WAREHOUSE_EXCLUDED_SCOPES,
  type McpScope,
} from '@ocopus/domain';
import {
  USER_ROLES,
  getEffectivePermissions,
  type UserRole,
} from 'src/lib/auth/roles.constants';

/* -------------------------------------------------------------------------- *
 * Access derivation
 * -------------------------------------------------------------------------- */

/**
 * Roles that may reach the tools hidden behind the `destructive` meta-scope.
 *
 * The meta-scope exists to protect *unattended* automation: an external MCP key
 * runs with nobody watching, so deletes and refunds are hidden from it unless
 * someone deliberately minted the key with them. The assistant is the opposite
 * case — a signed-in operator is present, and every one of those tools is in
 * `DESTRUCTIVE_TOOL_NAMES`, which means `requiresApproval` pauses it for their
 * explicit confirmation before it runs.
 *
 * So the meta-scope is not the assistant's real ceiling; the role's permission
 * list is, and it is checked per tool regardless. What this list buys is a
 * second barrier for the roles most likely to be shared or left signed in on a
 * counter terminal. STAFF is excluded for that reason, not because the
 * permission model would otherwise let them through.
 *
 * Reversible: adding STAFF here changes which tools the model can see, not what
 * it can do without approval.
 */
const DESTRUCTIVE_ROLES: ReadonlySet<string> = new Set([
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
]);

export interface AgentAccess {
  scopes: string[];
  permissions: string[];
  /** Scopes limited to read tools while the business is in feature grace. */
  readOnlyScopes?: string[];
}

/**
 * What the assistant may do on this operator's behalf.
 *
 * Every feature scope is granted — the assistant is a window onto the whole
 * product, and hiding a domain wholesale would make it claim a capability
 * doesn't exist when the operator can see the page for it in the sidebar. The
 * actual narrowing happens through `permissions`, which each tool checks with
 * its own `hasPermission` gate.
 *
 * `memberPermissions` is the per-member list from the membership the guard
 * resolved, and it wins when present. That column is not an "extras" list: it
 * is seeded from `getRolePermissions(role)` when the membership is created and
 * then edited by `AuthService.grantPermission` / `revokePermission`, so
 * deriving from the role instead would hand back a permission an owner had
 * explicitly revoked — inside the widest write surface in the product. Empty
 * falls back to the role, for rows created outside those paths (the schema
 * default is `[]`).
 *
 * An unknown role gets nothing. Roles arrive from a plain string column, so a
 * typo, or a role added to the database ahead of the code, must fail closed
 * rather than inherit somebody else's access. So does a known role outside
 * `AGENT_ROLES` (ACCOUNTANT): the controller already refuses it, and the tool
 * layer agrees rather than relying on that one guard (BE-AI-12).
 */
export function deriveAgentAccess(
  role: string,
  memberPermissions?: readonly string[],
  enabledFeatures?: readonly string[],
  featureGraceExpiresAt?: Date | string | null,
  businessKind?: string | null,
): AgentAccess {
  if (!isKnownRole(role) || !isAgentRole(role)) {
    return { scopes: [], permissions: [] };
  }

  // A scope whose feature the business has switched off is dropped (AI-04):
  // with loyalty disabled the loyalty tools are as unreachable here as the
  // loyalty routes are over HTTP. `undefined` means "not known" and keeps the
  // historical all-scopes behaviour for callers that have no feature set.
  // RX-08: a warehouse loses its selling scopes (orders, payments, drawer,
  // customers) even when the feature set is unknown.
  const featureScopes = (
    enabledFeatures
      ? filterScopesByFeatures(FEATURE_SCOPES, enabledFeatures, businessKind)
      : [...FEATURE_SCOPES]
  ).filter(
    (scope) =>
      !isWarehouse(businessKind) || !WAREHOUSE_EXCLUDED_SCOPES.includes(scope),
  );
  const scopes: McpScope[] = [...featureScopes];
  if (DESTRUCTIVE_ROLES.has(role)) scopes.push(DESTRUCTIVE_SCOPE);

  // Role defaults minus revocations; never more than the role (IDT-02).
  const permissions = getEffectivePermissions(role, memberPermissions);

  // Feature grace: gated scopes keep their read tools only, as over HTTP (L3).
  const readOnlyScopes = graceReadOnlyScopes(scopes, featureGraceExpiresAt);

  return readOnlyScopes.length
    ? { scopes, permissions, readOnlyScopes }
    : { scopes, permissions };
}

function isKnownRole(role: string): role is UserRole {
  return (Object.values(USER_ROLES) as string[]).includes(role);
}

/* -------------------------------------------------------------------------- *
 * Tool collection
 * -------------------------------------------------------------------------- */

/** What one `server.tool(...)` call registers. */
export interface CollectedTool {
  name: string;
  description: string;
  /** A Zod raw shape — an object of Zod types, `{}` for a no-argument tool. */
  shape: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

/**
 * Stands in for an `McpServer` while the tool modules register themselves.
 *
 * `registerAllTools` is written against the MCP server API, and it is the only
 * place the 204 tool definitions exist. Re-declaring them for the assistant
 * would guarantee the two drift, so the assistant borrows the registration pass
 * instead and keeps whatever the modules hand over.
 *
 * Only `tool()` is implemented, because that is the only method the tool
 * modules call today. `guard()` wraps the collector in a Proxy that throws on
 * anything else, so a future `server.registerTool(...)` or `server.prompt(...)`
 * fails loudly at startup rather than silently registering nothing.
 */
export class ToolCollector {
  private readonly tools = new Map<string, CollectedTool>();

  tool(
    name: string,
    description: string,
    shape: Record<string, unknown>,
    handler: (args: Record<string, unknown>) => Promise<unknown>,
  ): void {
    this.tools.set(name, { name, description, shape, handler });
  }

  get size(): number {
    return this.tools.size;
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  entries(): CollectedTool[] {
    return [...this.tools.values()];
  }

  /**
   * A view of this collector that rejects any method the tool modules were not
   * written against.
   */
  guard(): ToolCollector {
    return new Proxy(this, {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver);
        if (typeof prop === 'symbol') return undefined;
        throw new Error(
          `MCP tool modules called server.${prop}(), which the agent's tool ` +
            `collector does not implement. Add it to ToolCollector, or those ` +
            `tools will be missing from the assistant.`,
        );
      },
    });
  }
}

/* -------------------------------------------------------------------------- *
 * Result shaping
 * -------------------------------------------------------------------------- */

/**
 * Turn an MCP `CallToolResult` into the value the model and the UI should see.
 *
 * Every tool in this repo returns `{ content: [{ type: 'text', text: JSON }] }`.
 * Through the old MCP client that envelope reached the model verbatim, so the
 * model read a JSON string nested inside a JSON object and the UI rendered an
 * escaped blob. Unwrapping to the underlying value costs nothing here and is
 * what B3's result envelope will replace, one layer up.
 *
 * Anything that isn't that shape is returned untouched — a tool returning an
 * image or several parts is unusual but not wrong, and mangling it would be.
 */
export function unwrapToolResult(result: unknown): unknown {
  if (!isRecord(result)) return result;

  const content: unknown[] = Array.isArray(result.content)
    ? (result.content as unknown[])
    : [];
  if (content.length !== 1) return result;

  const part = content[0];
  if (
    !isRecord(part) ||
    part.type !== 'text' ||
    typeof part.text !== 'string'
  ) {
    return result;
  }

  try {
    return JSON.parse(part.text) as unknown;
  } catch {
    // Plain prose, not JSON. Returning the string bare rather than the envelope
    // keeps short confirmations ("Order cancelled") readable in the transcript.
    return part.text;
  }
}

/**
 * A message worth showing an operator when a tool throws.
 *
 * Nest exceptions carry their operator-facing text either on `message` or, for
 * the object form, on `response.message`. Falling back to the class name rather
 * than stringifying the error avoids leaking a stack or a Prisma query into the
 * transcript, where it would be persisted and rendered.
 */
export function toolErrorMessage(err: unknown): string {
  if (isRecord(err)) {
    const response = err.response;
    if (isRecord(response) && typeof response.message === 'string') {
      return response.message;
    }
    if (isRecord(response) && Array.isArray(response.message)) {
      const joined = response.message.filter((m) => typeof m === 'string');
      if (joined.length) return joined.join('; ');
    }
    if (typeof err.message === 'string' && err.message) return err.message;
  }
  return err instanceof Error ? err.name : 'The tool failed.';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
