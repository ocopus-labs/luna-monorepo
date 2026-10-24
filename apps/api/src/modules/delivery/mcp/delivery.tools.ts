import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import type { McpContext as CoreMcpContext } from 'src/modules/mcp';
import type { DeliveryService } from '../delivery.service';
import type { DeliveryZoneService } from '../delivery-zone.service';

/** The core MCP context plus the delivery services (BND-3b: this pack registers its own tools). */
type McpContext = CoreMcpContext & {
  deliveryService: DeliveryService;
  deliveryZoneService: DeliveryZoneService;
};
import {
  presentDeliveryBoard,
  presentDeliveryBoardItem,
} from '../delivery-board-view';

/**
 * The role the delivery board's guest rule reads (QA-6 P1-2, as CX13 does
 * for bookings): the caller's, but never more than the key's permissions
 * allow (`customers:export` = MANAGER+ full contact). STAFF on the in-app
 * assistant get the board as the STAFF web board does: the phone's last
 * four, no pin, no fee, the balance only as the cash to collect.
 */
function boardRole(ctx: McpContext): string {
  return ctx.hasPermission('customers:export')
    ? (ctx.role ?? USER_ROLES.MANAGER)
    : USER_ROLES.STAFF;
}

export function registerDeliveryTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('delivery')) return;
  // CX5: the same floors as the HTTP routes. Drivers, zones and assigning
  // are MANAGER+ (a STAFF member's in-app assistant can't do them); moving a
  // delivery along stays STAFF+. A transport without a role is an API key,
  // which is MANAGER+ already.
  const managesDelivery =
    !ctx.role || getRoleRank(ctx.role) >= getRoleRank(USER_ROLES.MANAGER);

  if (ctx.hasPermission('operations:read')) {
    server.tool(
      'list-delivery-drivers',
      'List delivery drivers, optionally filtered by their current status',
      {
        status: z
          .string()
          .optional()
          .describe('Filter by driver status: available, busy, offline'),
      },
      async ({ status }) => {
        const result = await ctx.deliveryService.getDrivers(
          ctx.businessId,
          status,
        );
        await ctx.audit('delivery_driver.list', 'delivery_driver', null, {
          status,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-active-deliveries',
      'List all deliveries currently in flight (not yet delivered or failed)',
      {},
      async () => {
        const result = presentDeliveryBoard(
          await ctx.deliveryService.getBoard(ctx.businessId),
          boardRole(ctx),
        );
        await ctx.audit('delivery.list_active', 'delivery', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-delivery-zones',
      'List all delivery zones with their polygons, fees and minimum order amounts',
      {},
      async () => {
        const result = await ctx.deliveryZoneService.getZones(ctx.businessId);
        await ctx.audit('delivery_zone.list', 'delivery_zone', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'calculate-delivery-fee',
      'Calculate the delivery fee for a latitude/longitude point based on the matching zone',
      {
        lat: z.number().describe('Latitude of the delivery address'),
        lng: z.number().describe('Longitude of the delivery address'),
      },
      async ({ lat, lng }) => {
        const result = await ctx.deliveryZoneService.calculateDeliveryFee(
          ctx.businessId,
          lat,
          lng,
        );
        await ctx.audit('delivery_zone.calculate_fee', 'delivery_zone', null, {
          lat,
          lng,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'find-delivery-zone-for-point',
      'Find which delivery zone (if any) contains a given latitude/longitude point',
      {
        lat: z.number().describe('Latitude of the delivery address'),
        lng: z.number().describe('Longitude of the delivery address'),
      },
      async ({ lat, lng }) => {
        const result = await ctx.deliveryZoneService.findZoneForPointByBusiness(
          ctx.businessId,
          lat,
          lng,
        );
        await ctx.audit('delivery_zone.find_for_point', 'delivery_zone', null, {
          lat,
          lng,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('operations:create') && managesDelivery) {
    server.tool(
      'create-delivery-driver',
      'Register a new delivery driver',
      {
        name: z.string().describe('Driver full name'),
        phone: z.string().describe('Driver phone number'),
        vehicleType: z
          .string()
          .optional()
          .describe('Vehicle type, e.g. bike, scooter, car'),
      },
      async (params) => {
        const result = await ctx.deliveryService.createDriver(ctx.businessId, {
          name: params.name,
          phone: params.phone,
          vehicleType: params.vehicleType,
        });
        await ctx.audit(
          'delivery_driver.create',
          'delivery_driver',
          result?.id ?? null,
          { name: params.name },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'create-delivery-zone',
      'Create a delivery zone defined by a polygon of [longitude, latitude] coordinate pairs',
      {
        name: z.string().describe('Zone name'),
        polygon: z
          .array(z.tuple([z.number(), z.number()]))
          .describe(
            'Array of [lat, lng] coordinate pairs forming the zone boundary (3–200 points, not crossing itself)',
          ),
        deliveryFee: z.number().min(0).describe('Delivery fee for this zone'),
        minOrderAmount: z
          .number()
          .min(0)
          .describe('Minimum order amount required for this zone'),
        estimatedMinutes: z
          .number()
          .min(1)
          .describe('Estimated delivery time in minutes'),
      },
      async (params) => {
        const result = await ctx.deliveryZoneService.createZone(
          ctx.businessId,
          {
            name: params.name,
            polygon: params.polygon as [number, number][],
            deliveryFee: params.deliveryFee,
            minOrderAmount: params.minOrderAmount,
            estimatedMinutes: params.estimatedMinutes,
          },
        );
        await ctx.audit(
          'delivery_zone.create',
          'delivery_zone',
          result?.id ?? null,
          { name: params.name },
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'assign-delivery',
      'Assign an order to a delivery driver, creating the delivery record',
      {
        orderId: z.string().describe('The order UUID to deliver'),
        driverId: z.string().describe('The driver UUID to assign'),
      },
      async ({ orderId, driverId }) => {
        const result = presentDeliveryBoardItem(
          await ctx.deliveryService.assignDelivery(
            ctx.businessId,
            orderId,
            driverId,
          ),
          boardRole(ctx),
        );
        await ctx.audit('delivery.assign', 'delivery', result?.id ?? null, {
          orderId,
          driverId,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('operations:update')) {
    if (managesDelivery)
      server.tool(
        'update-delivery-driver',
        'Update a delivery driver record (details, active flag). Availability is derived by the server.',
        {
          driverId: z.string().describe('The driver UUID'),
          name: z.string().optional().describe('Driver full name'),
          phone: z.string().optional().describe('Driver phone number'),
          vehicleType: z
            .string()
            .optional()
            .describe('Vehicle type, e.g. bike, scooter, car'),
          isActive: z
            .boolean()
            .optional()
            .describe('Whether the driver is active'),
        },
        async (params) => {
          const result = await ctx.deliveryService.updateDriver(
            ctx.businessId,
            params.driverId,
            {
              name: params.name,
              phone: params.phone,
              vehicleType: params.vehicleType,
              isActive: params.isActive,
            },
          );
          await ctx.audit(
            'delivery_driver.update',
            'delivery_driver',
            params.driverId,
          );
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );

    server.tool(
      'update-delivery-status',
      'Advance a delivery through its lifecycle. Valid statuses: pending, assigned, picked_up, in_transit, delivered, failed. Note that "delivered" and "failed" are TERMINAL states — once set, the delivery cannot be moved back to an earlier status.',
      {
        deliveryId: z.string().describe('The delivery UUID'),
        status: z
          .string()
          .describe(
            'New status: pending, assigned, picked_up, in_transit, delivered (terminal), or failed (terminal)',
          ),
      },
      async ({ deliveryId, status }) => {
        const result = presentDeliveryBoardItem(
          await ctx.deliveryService.updateDeliveryStatus(
            ctx.businessId,
            deliveryId,
            status,
          ),
          boardRole(ctx),
        );
        await ctx.audit('delivery.update_status', 'delivery', deliveryId, {
          status,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    if (managesDelivery)
      server.tool(
        'update-delivery-zone',
        'Update a delivery zone (name, polygon, fees, ETA, or active flag)',
        {
          zoneId: z.string().describe('The delivery zone UUID'),
          name: z.string().optional().describe('Zone name'),
          polygon: z
            .array(z.tuple([z.number(), z.number()]))
            .optional()
            .describe(
              'Array of [lat, lng] coordinate pairs forming the zone boundary (3–200 points, not crossing itself)',
            ),
          deliveryFee: z
            .number()
            .min(0)
            .optional()
            .describe('Delivery fee for this zone'),
          minOrderAmount: z
            .number()
            .min(0)
            .optional()
            .describe('Minimum order amount required for this zone'),
          estimatedMinutes: z
            .number()
            .min(1)
            .optional()
            .describe('Estimated delivery time in minutes'),
          isActive: z
            .boolean()
            .optional()
            .describe('Whether the zone is active'),
        },
        async (params) => {
          const result = await ctx.deliveryZoneService.updateZone(
            ctx.businessId,
            params.zoneId,
            {
              name: params.name,
              polygon: params.polygon as [number, number][] | undefined,
              deliveryFee: params.deliveryFee,
              minOrderAmount: params.minOrderAmount,
              estimatedMinutes: params.estimatedMinutes,
              isActive: params.isActive,
            },
          );
          await ctx.audit(
            'delivery_zone.update',
            'delivery_zone',
            params.zoneId,
          );
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        },
      );
  }
}
