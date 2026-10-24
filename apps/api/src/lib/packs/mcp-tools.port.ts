import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpContext } from 'src/modules/mcp';

/**
 * BND-3b: the assistant / MCP tools a vertical pack contributes.
 *
 * The core MCP module knows no pack. A pack registers a provider under this
 * token (`{ provide: MCP_TOOL_PROVIDERS, useExisting: TheTools }`, a
 * multi-provider in the ORD-2 sense, see `findPackProviders`), and
 * `McpContextFactory` hands every loaded provider to `registerAllTools` /
 * `registerAllResources` on the context (`McpContext.packTools`). A pack that
 * isn't booted contributes nothing, so its tools simply aren't offered.
 *
 * A provider closes over its own services: `register` receives the core
 * context and adds what its tool module needs (`{ ...ctx, tableService }`).
 */
export const MCP_TOOL_PROVIDERS = Symbol('MCP_TOOL_PROVIDERS');

export type McpRegister = (server: McpServer, ctx: McpContext) => void;

/** One tool group: the single API-key scope its register function gates on. */
export interface McpToolGroup {
  readonly scope: string;
  readonly register: McpRegister;
}

export interface McpToolProvider {
  readonly toolGroups: readonly McpToolGroup[];
  /** MCP resources (`server.resource(...)`), registered after the core's. */
  readonly resources?: readonly McpRegister[];
}
