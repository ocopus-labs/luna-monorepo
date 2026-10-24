import { Injectable } from '@nestjs/common';
import type {
  McpToolGroup,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { DeliveryService } from '../delivery.service';
import { DeliveryZoneService } from '../delivery-zone.service';
import { registerDeliveryTools } from './delivery.tools';

/**
 * The delivery tools (BND-3b), registered under `MCP_TOOL_PROVIDERS` so the core MCP
 * module never imports this pack.
 */
@Injectable()
export class DeliveryMcpTools implements McpToolProvider {
  constructor(
    private readonly deliveryService: DeliveryService,
    private readonly deliveryZoneService: DeliveryZoneService,
  ) {}

  readonly toolGroups: readonly McpToolGroup[] = [
    {
      scope: 'delivery',
      register: (server, ctx) =>
        registerDeliveryTools(server, {
          ...ctx,
          deliveryService: this.deliveryService,
          deliveryZoneService: this.deliveryZoneService,
        }),
    },
  ];
}
