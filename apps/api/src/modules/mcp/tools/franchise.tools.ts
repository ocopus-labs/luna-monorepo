import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { FRANCHISE_ROLES } from 'src/modules/franchise';
// Franchise DTOs are not re-exported from the module barrel — deep import.
import {
  UpdateFranchiseDto,
  AddBusinessToFranchiseDto,
  InviteFranchiseUserDto,
  UpdateFranchiseUserDto,
  GRANTABLE_FRANCHISE_ROLES,
} from 'src/modules/franchise/dto';
import { BUSINESS_PALETTES, POS_DEFAULT_ORDER_TYPES } from '@ocopus/domain';

/** The `FranchiseSettingsDto` allowlist as a tool schema (B3); nothing else passes. */
const franchiseSettingsSchema = z
  .object({
    receiptFooter: z.string().max(500).optional(),
    receiptHeader: z.string().max(200).optional(),
    defaultOrderType: z.enum(POS_DEFAULT_ORDER_TYPES).nullable().optional(),
    serviceCharge: z.number().min(0).max(100).nullable().optional(),
    palette: z.enum(BUSINESS_PALETTES).optional(),
  })
  .strict();

/** Same wording whether the franchise is absent or simply not yours. */
const NOT_FOUND_MESSAGE = 'Franchise not found';

/**
 * Two checks, both required, before any franchise id from model input is used.
 *
 * **1 — the session's own franchise is the ceiling.** `McpContext.businessId`
 * is the business `BusinessAccessGuard` authorised, and every other tool in
 * this repo is bounded by it. The franchise tools were not: they authorised
 * against franchise membership instead, so an operator working at business A
 * could read and mutate sibling location B and franchise-level config, while
 * the audit row `McpContextFactory` wrote still said business A. The trail
 * could not show where the change actually landed. Requiring the franchise to
 * be the one that owns this business makes `businessId` a real bound again.
 *
 * The cost is deliberate: an owner of two franchises can no longer drive
 * franchise B from business A's assistant. `list-my-franchises` still shows
 * them everything, and opening the assistant from a business inside B works —
 * so the capability is intact, it is just addressed the same way every other
 * tool is.
 *
 * **2 — membership still has to hold.** `findById` / `findByIdOrFail` /
 * `findBySlug` are the only three read paths in `FranchiseService` that take no
 * `userId`; every other method gates itself. They were safe here only because
 * the `franchise` scope had to be ticked by hand when minting an MCP key, and
 * the assistant grants every feature scope from the role — so that accident of
 * configuration stopped being a control.
 *
 * `NotFoundException` rather than the underlying `ForbiddenException` in both
 * cases: a 403 confirms the franchise exists, and slugs are guessable, which is
 * the enumeration oracle this closes.
 */
async function requireFranchiseAccess(
  ctx: McpContext,
  franchiseId: string,
): Promise<void> {
  const business = await ctx.prisma.business.findUnique({
    where: { id: ctx.businessId },
    select: { franchiseId: true },
  });

  if (!business?.franchiseId || business.franchiseId !== franchiseId) {
    throw new NotFoundException(NOT_FOUND_MESSAGE);
  }

  try {
    await ctx.franchiseService.validateFranchiseAccess(
      ctx.userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );
  } catch {
    throw new NotFoundException(NOT_FOUND_MESSAGE);
  }
}

/**
 * Franchise tools.
 *
 * Deliberately omitted: pushMenuToLocations (now the CAT-8b "link to brand"
 * alias, same as update-franchise-menu-template), create (needs an ownerId plus plan gating),
 * getEffectiveSettings (pure sync helper), validateFranchiseAccess (guard
 * helper) and getLocationComparison (duplicate of getAggregatedAnalytics).
 */
export function registerFranchiseTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('franchise')) return;

  if (ctx.hasPermission('franchise:read')) {
    server.tool(
      'list-my-franchises',
      'List the franchises the acting user belongs to',
      {},
      async () => {
        const result = await ctx.franchiseService.getUserFranchises(ctx.userId);
        await ctx.audit('franchise.list', 'franchise', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-franchise',
      'Get a franchise by its UUID',
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.findByIdOrFail(franchiseId);
        await ctx.audit('franchise.read', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-franchise-by-slug',
      'Get a franchise by its URL slug',
      { slug: z.string().describe('The franchise slug') },
      async ({ slug }) => {
        // Resolved first, then access-checked. `findBySlug` is a plain unique
        // lookup with no ownership filter, so the id it returns is not yet
        // proof of anything.
        const found = await ctx.franchiseService.findBySlug(slug);
        if (!found) throw new NotFoundException(NOT_FOUND_MESSAGE);
        await requireFranchiseAccess(ctx, found.id);
        await ctx.audit('franchise.read_by_slug', 'franchise', found.id);
        return {
          content: [{ type: 'text', text: JSON.stringify(found, null, 2) }],
        };
      },
    );

    server.tool(
      'list-franchise-businesses',
      'List the businesses (locations) belonging to a franchise',
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.getBusinesses(
          franchiseId,
          ctx.userId,
        );
        await ctx.audit('franchise.list_businesses', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-franchise-staff',
      'List the staff members attached to a franchise',
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.getStaff(
          franchiseId,
          ctx.userId,
        );
        await ctx.audit('franchise.list_staff', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'check-franchise-access',
      'Check whether the acting user has access to a franchise',
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.checkUserAccess(
          ctx.userId,
          franchiseId,
        );
        await ctx.audit('franchise.check_access', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-franchise-role',
      "Get the acting user's role within a franchise",
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.getUserRole(
          ctx.userId,
          franchiseId,
        );
        await ctx.audit('franchise.read_role', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('franchise:view_franchise_analytics')) {
    server.tool(
      'get-franchise-analytics',
      'Get sales per location (each on its own local dates and in its own currency) and totals per currency for a franchise. Never adds different currencies together.',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('First local date, YYYY-MM-DD (with `to`; ≤ 366 days)'),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe('Last local date, YYYY-MM-DD, inclusive'),
      },
      async ({ franchiseId, from, to }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.getAggregatedAnalytics(
          franchiseId,
          ctx.userId,
          { from, to },
        );
        await ctx.audit('franchise.analytics', 'franchise', franchiseId, {
          from,
          to,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-franchise-audit-trail',
      'Get the audit trail of actions across the franchise locations',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(50)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async ({ franchiseId, limit, offset }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.getAuditTrail(
          franchiseId,
          ctx.userId,
          { limit, offset },
        );
        await ctx.audit('franchise.audit_trail', 'franchise', franchiseId, {
          limit,
          offset,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('franchise:update')) {
    server.tool(
      'update-franchise',
      'Update a franchise profile (name, description, logo, status, settings, branding)',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        name: z.string().min(2).max(100).optional().describe('Franchise name'),
        description: z.string().max(500).optional().describe('Description'),
        logo: z.string().optional().describe('Logo URL'),
        status: z
          .enum(['active', 'suspended'])
          .optional()
          .describe('Franchise status'),
        settings: franchiseSettingsSchema
          .optional()
          .describe(
            'Brand defaults (receipt header/footer, default order type, service charge, palette); replaces the stored ones',
          ),
        branding: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('Branding object'),
      },
      async ({ franchiseId, ...rest }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const dto: UpdateFranchiseDto = rest;
        const result = await ctx.franchiseService.update(
          franchiseId,
          dto,
          ctx.userId,
        );
        await ctx.audit('franchise.update', 'franchise', franchiseId, rest);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'update-franchise-settings',
      'Unavailable until the central brand menu ships (answers FEATURE_UNAVAILABLE). Use update-franchise to store brand defaults.',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        settings: franchiseSettingsSchema.describe('Brand defaults'),
      },
      async ({ franchiseId, settings }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.updateSettings(
          franchiseId,
          settings,
          ctx.userId,
        );
        await ctx.audit(
          'franchise.update_settings',
          'franchise',
          franchiseId,
          settings,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'update-franchise-menu-template',
      'Deprecated: links every outlet to the brand menu (outlets read it directly; the template is ignored, nothing is copied). Edit the brand menu with the brand catalog routes.',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        template: z
          .record(z.string(), z.unknown())
          .describe('Raw menu template object'),
      },
      async ({ franchiseId, template }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.updateMenuTemplate(
          franchiseId,
          template,
          ctx.userId,
        );
        await ctx.audit(
          'franchise.update_menu_template',
          'franchise',
          franchiseId,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('franchise:manage_businesses')) {
    server.tool(
      'add-business-to-franchise',
      'Attach an existing business to a franchise as a location',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        businessId: z.string().describe('The business UUID to attach'),
        configSource: z
          .enum(['local', 'franchise', 'hybrid'])
          .optional()
          .describe('Where this location takes its configuration from'),
      },
      async ({ franchiseId, businessId, configSource }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const dto: AddBusinessToFranchiseDto = { businessId, configSource };
        const result = await ctx.franchiseService.addBusiness(
          franchiseId,
          dto,
          ctx.userId,
        );
        await ctx.audit('franchise.add_business', 'franchise', franchiseId, {
          businessId,
          configSource,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('franchise:manage_franchise_staff')) {
    server.tool(
      'invite-franchise-staff',
      'Invite a user (by email) to a franchise as a viewer, or (founding owner only) as a franchise owner',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        email: z.string().email().describe('Email of the user to invite'),
        role: z
          .enum(GRANTABLE_FRANCHISE_ROLES)
          .describe(
            'Franchise role to grant; franchise_owner only by the founding owner',
          ),
        permissions: z
          .array(z.string())
          .optional()
          .describe('Optional explicit permission list'),
      },
      async ({ franchiseId, email, role, permissions }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const dto: InviteFranchiseUserDto = { email, role, permissions };
        const result = await ctx.franchiseService.inviteStaff(
          franchiseId,
          dto,
          ctx.userId,
        );
        // Ids, never the email (compliance PR-1).
        await ctx.audit('franchise.invite_staff', 'franchise', franchiseId, {
          invitedUserId: result.userId,
          role,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'update-franchise-staff',
      "Update another user's franchise role, permissions or status",
      {
        franchiseId: z.string().describe('The franchise UUID'),
        targetUserId: z
          .string()
          .describe('UUID of the staff member being updated'),
        role: z
          .enum(GRANTABLE_FRANCHISE_ROLES)
          .optional()
          .describe(
            'New franchise role; promotion to franchise_owner only by the founding owner',
          ),
        permissions: z
          .array(z.string())
          .optional()
          .describe('New explicit permission list'),
        status: z
          .enum(['active', 'inactive'])
          .optional()
          .describe('New membership status'),
      },
      async ({ franchiseId, targetUserId, role, permissions, status }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const dto: UpdateFranchiseUserDto = { role, permissions, status };
        const result = await ctx.franchiseService.updateStaff(
          franchiseId,
          targetUserId,
          dto,
          ctx.userId,
        );
        await ctx.audit('franchise.update_staff', 'franchise', franchiseId, {
          targetUserId,
          role,
          status,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('franchise:delete')) {
    server.tool(
      'delete-franchise',
      'Soft-delete a franchise. DESTRUCTIVE: removes the franchise from active use.',
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.delete(
          franchiseId,
          ctx.userId,
        );
        await ctx.audit('franchise.delete', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('franchise:manage_businesses')) {
    server.tool(
      'remove-business-from-franchise',
      'Detach a business from a franchise. DESTRUCTIVE: severs the location link and its inherited configuration.',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        businessId: z.string().describe('The business UUID to detach'),
      },
      async ({ franchiseId, businessId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.removeBusiness(
          franchiseId,
          businessId,
          ctx.userId,
        );
        await ctx.audit('franchise.remove_business', 'franchise', franchiseId, {
          businessId,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('franchise:update')) {
    server.tool(
      'sync-franchise-settings-to-locations',
      'Unavailable until the central brand menu ships (answers FEATURE_UNAVAILABLE).',
      { franchiseId: z.string().describe('The franchise UUID') },
      async ({ franchiseId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.syncSettingsToLocations(
          franchiseId,
          ctx.userId,
        );
        await ctx.audit('franchise.sync_settings', 'franchise', franchiseId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (
    ctx.canDestruct() &&
    ctx.hasPermission('franchise:manage_franchise_staff')
  ) {
    server.tool(
      'remove-franchise-staff',
      'Remove a staff member from a franchise. DESTRUCTIVE: revokes their access to every location.',
      {
        franchiseId: z.string().describe('The franchise UUID'),
        targetUserId: z
          .string()
          .describe('UUID of the staff member being removed'),
      },
      async ({ franchiseId, targetUserId }) => {
        await requireFranchiseAccess(ctx, franchiseId);
        const result = await ctx.franchiseService.removeStaff(
          franchiseId,
          targetUserId,
          ctx.userId,
        );
        await ctx.audit('franchise.remove_staff', 'franchise', franchiseId, {
          targetUserId,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
