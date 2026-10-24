import type { McpToolProvider } from 'src/lib/packs/mcp-tools.port';
import { DeliveryMcpTools } from 'src/modules/delivery/mcp/delivery.mcp-tools';
import { KitchenStationMcpTools } from 'src/modules/kitchen-station/mcp/kitchen-station.mcp-tools';
import { QrMcpTools } from 'src/modules/qr/mcp/qr.mcp-tools';
import { ReservationMcpTools } from 'src/modules/reservation/mcp/reservation.mcp-tools';
import { TableMcpTools } from 'src/modules/table/mcp/table.mcp-tools';
import { WaitlistMcpTools } from 'src/modules/waitlist/mcp/waitlist.mcp-tools';

/**
 * Every pack's MCP tool provider (BND-3b), as the full-pack app registers them
 * under `MCP_TOOL_PROVIDERS`, over the given service stand-ins (registration
 * reads none of them; a handler under test may). Put the result on the
 * context as `packTools` to register the whole tool surface in a spec.
 */
export function allPackMcpTools(
  services: Record<string, unknown> = {},
): McpToolProvider[] {
  const s = (name: string) => (services[name] ?? {}) as never;
  return [
    new TableMcpTools(s('tableService')),
    new ReservationMcpTools(s('reservationService')),
    new WaitlistMcpTools(s('waitlistService')),
    new DeliveryMcpTools(s('deliveryService'), s('deliveryZoneService')),
    new KitchenStationMcpTools(s('kitchenStationService')),
    new QrMcpTools(s('qrService'), s('upiService')),
  ];
}
