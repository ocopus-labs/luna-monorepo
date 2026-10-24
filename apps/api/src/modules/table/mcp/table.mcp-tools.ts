import { Injectable } from '@nestjs/common';
import type {
  McpRegister,
  McpToolGroup,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { TableService } from '../table.service';
import { registerTableTools } from './table.tools';
import { registerTableLayoutResource } from './table-layout.resource';

/**
 * The table tools and the table layout resource (BND-3b), registered under `MCP_TOOL_PROVIDERS` so the core MCP
 * module never imports this pack.
 */
@Injectable()
export class TableMcpTools implements McpToolProvider {
  constructor(private readonly tableService: TableService) {}

  readonly toolGroups: readonly McpToolGroup[] = [
    {
      scope: 'tables',
      register: (server, ctx) =>
        registerTableTools(server, { ...ctx, tableService: this.tableService }),
    },
  ];

  readonly resources: readonly McpRegister[] = [
    (server, ctx) =>
      registerTableLayoutResource(server, {
        ...ctx,
        tableService: this.tableService,
      }),
  ];
}
