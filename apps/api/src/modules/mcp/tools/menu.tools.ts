import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { menuForRole } from '@ocopus/domain';
import { z } from 'zod';
import { CATALOG_MAX_PRICE } from 'src/modules/menu';
import { McpContext } from '../interfaces';
import {
  paginatedTableResult,
  recordResult,
  tableResult,
  type ColumnOptions,
} from './envelope';

/**
 * A catalog price, as the REST DTOs take it: ≥ 0, ≤ CATALOG_MAX_PRICE, at
 * most two decimals (CAT-3: the rows store exact decimals, so a value they
 * can't hold is refused instead of guessed at).
 */
const catalogPrice = () =>
  z
    .number()
    .min(0)
    .max(CATALOG_MAX_PRICE)
    .refine(
      (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6,
      'at most two decimal places',
    );

const MENU_ITEM_COLUMNS: ColumnOptions = {
  prefer: ['name', 'category', 'price', 'isAvailable', 'preparationTime'],
  labels: { isAvailable: 'Available', preparationTime: 'Prep (min)' },
  formats: { preparationTime: 'number' },
};

export function registerMenuTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('menu')) return;

  if (ctx.hasPermission('catalog:read')) {
    server.tool(
      'get-full-menu',
      'Get the complete menu with all categories and items',
      {},
      async () => {
        const result = menuForRole(
          await ctx.menuService.getMenu(ctx.businessId),
          ctx.role,
        );
        await ctx.audit('menu.read', 'menu', null);
        // Rendered as the item list; categories, modifier groups and the
        // version counters ride along as meta rather than being dropped.
        return paginatedTableResult(result, 'items', {
          ...MENU_ITEM_COLUMNS,
          title: 'Menu',
        });
      },
    );

    server.tool(
      'list-menu-items',
      'List menu items with optional category filter and pagination',
      {
        categoryId: z.string().optional().describe('Filter by category ID'),
        limit: z
          .number()
          .min(1)
          .max(100)
          .default(50)
          .describe('Number of results'),
        offset: z.number().min(0).default(0).describe('Pagination offset'),
      },
      async (params) => {
        const result = await ctx.menuService.getItems(
          ctx.businessId,
          params.categoryId,
          {
            limit: params.limit,
            offset: params.offset,
          },
        );
        await ctx.audit('menu.list_items', 'menu', null, {
          categoryId: params.categoryId,
        });
        return paginatedTableResult(result, 'items', {
          ...MENU_ITEM_COLUMNS,
          title: 'Menu items',
        });
      },
    );

    server.tool(
      'get-menu-item',
      'Get details of a specific menu item',
      { itemId: z.string().describe('The menu item ID') },
      async ({ itemId }) => {
        const result = await ctx.menuService.getItemById(
          ctx.businessId,
          itemId,
        );
        await ctx.audit('menu.read_item', 'menu', itemId);
        return recordResult(result, {
          ...MENU_ITEM_COLUMNS,
          title: 'Menu item',
          max: 10,
        });
      },
    );

    server.tool('list-categories', 'List all menu categories', {}, async () => {
      const result = await ctx.menuService.getCategories(ctx.businessId);
      await ctx.audit('menu.list_categories', 'menu', null);
      return tableResult(result, {
        prefer: ['name', 'description', 'displayOrder', 'isActive'],
        title: 'Menu categories',
      });
    });
  }

  if (ctx.hasPermission('catalog:update')) {
    server.tool(
      'toggle-item-availability',
      'Toggle a menu item between available and unavailable',
      { itemId: z.string().describe('The menu item ID') },
      async ({ itemId }) => {
        const result = await ctx.menuService.toggleItemAvailability(
          ctx.businessId,
          itemId,
          ctx.userId,
        );
        await ctx.audit('menu.toggle_availability', 'menu', itemId);
        return recordResult(result, {
          ...MENU_ITEM_COLUMNS,
          title: 'Availability updated',
          max: 10,
        });
      },
    );

    server.tool(
      'update-item-price',
      'Update the price of a menu item',
      {
        itemId: z.string().describe('The menu item ID'),
        price: catalogPrice().describe('New price'),
      },
      async ({ itemId, price }) => {
        const result = await ctx.menuService.updateItem(
          ctx.businessId,
          itemId,
          { price } as any,
          ctx.userId,
        );
        await ctx.audit('menu.update_price', 'menu', itemId, { price });
        return recordResult(result, {
          ...MENU_ITEM_COLUMNS,
          title: 'Price updated',
          max: 10,
        });
      },
    );

    server.tool(
      'update-menu-item',
      'Update a menu item (name, price, description, image, dietary flags, etc.)',
      {
        itemId: z.string().describe('The menu item ID'),
        name: z.string().optional().describe('New item name'),
        price: catalogPrice().optional().describe('New price'),
        description: z.string().optional().describe('New description'),
        image: z.string().url().optional().describe('New image URL'),
        isAvailable: z
          .boolean()
          .optional()
          .describe('Whether the item is available'),
        isVegetarian: z
          .boolean()
          .optional()
          .describe('Whether the item is vegetarian'),
        isVegan: z.boolean().optional().describe('Whether the item is vegan'),
        isGlutenFree: z
          .boolean()
          .optional()
          .describe('Whether the item is gluten-free'),
        preparationTime: z
          .number()
          .optional()
          .describe('Preparation time in minutes'),
      },
      async ({ itemId, ...updates }) => {
        const result = await ctx.menuService.updateItem(
          ctx.businessId,
          itemId,
          updates as any,
          ctx.userId,
        );
        await ctx.audit('menu.update_item', 'menu', itemId, updates);
        return recordResult(result, {
          ...MENU_ITEM_COLUMNS,
          title: 'Menu item updated',
          max: 10,
        });
      },
    );
  }

  if (ctx.hasPermission('catalog:create')) {
    server.tool(
      'create-menu-item',
      'Create a new menu item in a category',
      {
        name: z.string().describe('Item name'),
        price: catalogPrice().describe('Item price'),
        categoryId: z.string().describe('Category ID to add the item to'),
        description: z.string().optional().describe('Item description'),
        image: z.string().url().optional().describe('Image URL for the item'),
        isAvailable: z
          .boolean()
          .optional()
          .describe('Whether the item is available'),
        isVegetarian: z
          .boolean()
          .optional()
          .describe('Whether the item is vegetarian'),
        isVegan: z.boolean().optional().describe('Whether the item is vegan'),
        isGlutenFree: z
          .boolean()
          .optional()
          .describe('Whether the item is gluten-free'),
        preparationTime: z
          .number()
          .optional()
          .describe('Preparation time in minutes'),
      },
      async (params) => {
        const result = await ctx.menuService.createItem(
          ctx.businessId,
          params,
          ctx.userId,
        );
        await ctx.audit('menu.create_item', 'menu', result.id);
        return recordResult(result, {
          ...MENU_ITEM_COLUMNS,
          title: 'Menu item created',
          max: 10,
        });
      },
    );
  }
}
