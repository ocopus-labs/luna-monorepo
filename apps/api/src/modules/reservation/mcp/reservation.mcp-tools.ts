import { Injectable } from '@nestjs/common';
import type {
  McpToolGroup,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { ReservationService } from '../reservation.service';
import { registerReservationTools } from './reservation.tools';

/**
 * The reservation tools (BND-3b), registered under `MCP_TOOL_PROVIDERS` so the core MCP
 * module never imports this pack.
 */
@Injectable()
export class ReservationMcpTools implements McpToolProvider {
  constructor(private readonly reservationService: ReservationService) {}

  readonly toolGroups: readonly McpToolGroup[] = [
    {
      scope: 'reservations',
      register: (server, ctx) =>
        registerReservationTools(server, {
          ...ctx,
          reservationService: this.reservationService,
        }),
    },
  ];
}
