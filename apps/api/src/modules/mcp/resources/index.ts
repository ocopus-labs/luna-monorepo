import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpContext } from '../interfaces';
import { registerBusinessResource } from './business.resource';
import { registerMenuResource } from './menu.resource';

/** The core resources, then the loaded packs' (BND-3b, `ctx.packTools`). */
export function registerAllResources(server: McpServer, ctx: McpContext): void {
  registerBusinessResource(server, ctx);
  registerMenuResource(server, ctx);
  for (const pack of ctx.packTools ?? []) {
    for (const register of pack.resources ?? []) register(server, ctx);
  }
}
