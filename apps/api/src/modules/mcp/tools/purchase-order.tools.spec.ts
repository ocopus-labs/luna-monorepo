import { z } from 'zod';
import { McpContext } from '../interfaces';
import { registerPurchaseOrderTools } from './purchase-order.tools';

/**
 * The MCP purchase-order tools (inventory-brief §5.7, money-path review): a
 * retry with the same idempotency key must not receive or create twice, and
 * prices follow `inventory:view_cost` (D19).
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function setup(permissions: string[]) {
  const tools = new Map<
    string,
    { schema: Record<string, z.ZodTypeAny>; handler: Handler }
  >();
  const server = {
    tool: (
      name: string,
      _d: string,
      schema: Record<string, z.ZodTypeAny>,
      handler: Handler,
    ) => tools.set(name, { schema, handler }),
  };
  const purchaseOrderService = {
    findAll: jest.fn().mockResolvedValue({ orders: [], total: 0 }),
    findById: jest.fn().mockResolvedValue({ id: 'po-1' }),
    findAutoReorderRules: jest.fn().mockResolvedValue([]),
    create: jest.fn().mockResolvedValue({ purchaseOrder: { id: 'po-1' } }),
    receiveItems: jest
      .fn()
      .mockResolvedValue({ purchaseOrder: { id: 'po-1' } }),
    markSent: jest.fn(),
    cancel: jest.fn(),
    upsertAutoReorderRule: jest.fn(),
  };
  const ctx = {
    businessId: 'biz-a',
    userId: 'user-1',
    userName: 'Agent',
    hasScope: () => true,
    hasPermission: (p: string) => permissions.includes(p),
    canDestruct: () => true,
    audit: jest.fn().mockResolvedValue(undefined),
    purchaseOrderService,
  } as unknown as McpContext;
  registerPurchaseOrderTools(server as never, ctx);
  return { tools, purchaseOrderService };
}

describe('MCP purchase-order tools', () => {
  it('receive forwards the idempotency key and hides costs without inventory:view_cost', async () => {
    const { tools, purchaseOrderService } = setup([
      'inventory:read',
      'inventory:manage_stock',
    ]);
    const tool = tools.get('receive-purchase-order-items')!;
    const args = z.object(tool.schema).parse({
      poId: 'po-1',
      items: [{ purchaseOrderItemId: 'poi-1', receivedQuantity: 9.85 }],
      idempotencyKey: 'agent-rcv-1',
    });
    await tool.handler(args);
    const [biz, poId, body, actor] =
      purchaseOrderService.receiveItems.mock.calls[0];
    expect(biz).toBe('biz-a');
    expect(poId).toBe('po-1');
    expect(body).toMatchObject({ idempotencyKey: 'agent-rcv-1' });
    expect(actor).toMatchObject({ canSeeCost: false });
  });

  it('create forwards the idempotency key', async () => {
    const { tools, purchaseOrderService } = setup([
      'inventory:create',
      'inventory:view_cost',
    ]);
    const tool = tools.get('create-purchase-order')!;
    const args = z.object(tool.schema).parse({
      supplierId: 's-1',
      items: [{ inventoryItemId: 'paneer', quantity: 10 }],
      idempotencyKey: 'agent-po-1',
    });
    await tool.handler(args);
    const [, body, actor] = purchaseOrderService.create.mock.calls[0];
    expect(body).toMatchObject({ idempotencyKey: 'agent-po-1' });
    expect(actor).toMatchObject({ canSeeCost: true });
  });

  it('reading POs passes cost visibility; reorder rules need inventory:update', async () => {
    const { tools, purchaseOrderService } = setup(['inventory:read']);
    expect(tools.has('list-auto-reorder-rules')).toBe(false);
    await tools.get('list-purchase-orders')!.handler({ limit: 10, offset: 0 });
    expect(purchaseOrderService.findAll.mock.calls[0][2]).toBe(false);
  });
});
