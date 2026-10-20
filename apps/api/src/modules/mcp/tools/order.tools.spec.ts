import { z } from 'zod';
import { USER_ROLES } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { registerOrderTools } from './order.tools';

/**
 * QA P1-7: the assistant's update-order-status passes the caller's role, so
 * the order service's manager-approval rule (void after KOT, cancel of a sent
 * or paid order) applies to a STAFF key exactly as to the STAFF till.
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function setup(role: string | null) {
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
  const orderService = {
    updateOrderStatus: jest
      .fn()
      .mockResolvedValue({ order: { id: 'o-1', status: 'cancelled' } }),
  };
  const ctx = {
    businessId: 'biz-a',
    userId: 'user-1',
    role,
    hasScope: () => true,
    hasPermission: () => true,
    canDestruct: () => true,
    audit: jest.fn().mockResolvedValue(undefined),
    orderService,
  } as unknown as McpContext;
  registerOrderTools(server as never, ctx);
  return { tools, orderService };
}

describe('MCP update-order-status (QA P1-7)', () => {
  it.each([USER_ROLES.STAFF, USER_ROLES.MANAGER])(
    'passes the %s role and user as the actor',
    async (role) => {
      const { tools, orderService } = setup(role);
      await tools
        .get('update-order-status')!
        .handler({ orderId: 'o-1', status: 'cancelled' });
      expect(orderService.updateOrderStatus).toHaveBeenCalledWith(
        'biz-a',
        'o-1',
        'user-1',
        { status: 'cancelled' },
        { role, userId: 'user-1' },
      );
    },
  );

  it('a key with no role still passes an actor (fails closed: role null)', async () => {
    const { tools, orderService } = setup(null);
    await tools
      .get('update-order-status')!
      .handler({ orderId: 'o-1', status: 'cancelled' });
    expect(orderService.updateOrderStatus.mock.calls[0][4]).toEqual({
      role: null,
      userId: 'user-1',
    });
  });
});
