import { Injectable } from '@nestjs/common';
import type {
  McpToolGroup,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { KitchenStationService } from '../kitchen-station.service';
import { registerKitchenStationTools } from './kitchen-station.tools';

/**
 * The kitchen station tools (BND-3b), registered under `MCP_TOOL_PROVIDERS` so the core MCP
 * module never imports this pack.
 */
@Injectable()
export class KitchenStationMcpTools implements McpToolProvider {
  constructor(private readonly kitchenStationService: KitchenStationService) {}

  readonly toolGroups: readonly McpToolGroup[] = [
    {
      scope: 'kitchen',
      register: (server, ctx) =>
        registerKitchenStationTools(server, {
          ...ctx,
          kitchenStationService: this.kitchenStationService,
        }),
    },
  ];
}
