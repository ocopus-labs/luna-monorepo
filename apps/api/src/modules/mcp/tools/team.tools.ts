import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';

export function registerTeamTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('team')) return;

  // D8 / BE-TEAM-29: colleagues' emails and permission lists only for callers
  // who manage staff. MCP has no business role, so the permission decides.
  const viewer = {
    userId: ctx.userId,
    role: ctx.hasPermission('staff:manage') ? 'manager' : 'staff',
  };

  if (ctx.hasPermission('business:read')) {
    server.tool(
      'list-team-members',
      'List all team members with their roles and status',
      {
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(50)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async ({ limit, offset }) => {
        const page = await ctx.teamService.findAll(ctx.businessId, {
          limit,
          offset,
        });
        const result = {
          total: page.total,
          members: page.members.map((m) => ctx.teamService.present(m, viewer)),
        };
        await ctx.audit('team.list', 'team', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-team-member',
      'Get details of a specific team member',
      { memberId: z.string().describe('The team member (BusinessUser) UUID') },
      async ({ memberId }) => {
        const result = ctx.teamService.present(
          await ctx.teamService.findByIdOrFail(ctx.businessId, memberId),
          viewer,
        );
        await ctx.audit('team.read', 'team', memberId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
