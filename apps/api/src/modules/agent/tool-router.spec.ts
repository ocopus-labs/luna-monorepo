import {
  invokeTool,
  searchTools,
  resolveEffectiveToolName,
  resolveEffectiveToolInput,
  describeSchema,
  ROUTER_INVOKE_TOOL,
  type RoutableToolSet,
} from './tool-router.core';
import { isDestructiveTool } from './system-prompt';

function fakeTool(description: string, execute?: (input: unknown) => unknown) {
  return {
    description,
    inputSchema: { jsonSchema: { type: 'object', properties: {} } },
    execute: execute ?? (() => ({ ok: true })),
  };
}

const ALL_TOOLS: RoutableToolSet = {
  list_orders: fakeTool('List orders for the business'),
  get_order: fakeTool('Get a single order by id'),
  refund_payment: fakeTool('Refund a payment to the customer'),
  close_cash_drawer: fakeTool('Close the current cash drawer session'),
  list_purchase_orders: fakeTool('List supplier purchase orders'),
};

describe('resolveEffectiveToolName', () => {
  /**
   * Security-critical: a routed call must not launder a destructive tool past
   * the approval gate by hiding behind the router's name.
   */
  it('returns the tool name unchanged for direct calls', () => {
    expect(resolveEffectiveToolName('refund_payment', {})).toBe(
      'refund_payment',
    );
  });

  it('unwraps the real target from a routed call', () => {
    expect(
      resolveEffectiveToolName(ROUTER_INVOKE_TOOL, { name: 'refund_payment' }),
    ).toBe('refund_payment');
  });

  it('keeps destructive tools gated when routed', () => {
    const effective = resolveEffectiveToolName(ROUTER_INVOKE_TOOL, {
      name: 'refund_payment',
      arguments: { orderId: 'o1' },
    });
    expect(isDestructiveTool(effective)).toBe(true);
  });

  it.each([
    ['cancel_order'],
    ['delete_menu_item'],
    ['close_cash_drawer'],
    ['void_invoice'],
  ])('gates %s when reached through the router', (name) => {
    expect(
      isDestructiveTool(resolveEffectiveToolName(ROUTER_INVOKE_TOOL, { name })),
    ).toBe(true);
  });

  it('does not gate a harmless routed call', () => {
    expect(
      isDestructiveTool(
        resolveEffectiveToolName(ROUTER_INVOKE_TOOL, { name: 'list_orders' }),
      ),
    ).toBe(false);
  });

  it.each([[undefined], [null], [{}], [{ name: '' }], [{ name: 123 }], ['x']])(
    'falls back to the router name for malformed input %p',
    (input) => {
      expect(resolveEffectiveToolName(ROUTER_INVOKE_TOOL, input)).toBe(
        ROUTER_INVOKE_TOOL,
      );
    },
  );
});

describe('resolveEffectiveToolInput', () => {
  it('leaves a direct call untouched', () => {
    expect(
      resolveEffectiveToolInput('cancel_order', { orderId: 'o1' }),
    ).toEqual({ orderId: 'o1' });
  });

  it('unwraps the arguments of a routed call', () => {
    // Otherwise the approval card would describe the router — "run invoke
    // tool" — instead of the refund it is about to authorise.
    expect(
      resolveEffectiveToolInput(ROUTER_INVOKE_TOOL, {
        name: 'refund_payment',
        arguments: { paymentId: 'p1', amount: 450 },
      }),
    ).toEqual({ paymentId: 'p1', amount: 450 });
  });

  it.each([
    [{ name: 'x' }],
    [{ name: 'x', arguments: null }],
    [{ arguments: [] }],
  ])(
    'returns an empty object for a routed call with no usable arguments %p',
    (input) => {
      expect(resolveEffectiveToolInput(ROUTER_INVOKE_TOOL, input)).toEqual({});
    },
  );

  it('passes a non-object routed input straight through', () => {
    expect(resolveEffectiveToolInput(ROUTER_INVOKE_TOOL, 'x')).toBe('x');
  });
});

describe('searchTools', () => {
  const direct = new Set(['list_orders']);

  it('finds a tool by intent wording', () => {
    const res = searchTools(ALL_TOOLS, direct, 'refund a payment');
    expect(res.matches[0].name).toBe('refund_payment');
  });

  it('returns the input schema so the model can call it', () => {
    const res = searchTools(ALL_TOOLS, direct, 'purchase orders');
    expect(res.matches[0].inputSchema).toEqual({
      type: 'object',
      properties: {},
    });
  });

  it('flags tools already available directly', () => {
    const res = searchTools(ALL_TOOLS, direct, 'list orders');
    expect(
      res.matches.find((m) => m.name === 'list_orders')?.callableDirectly,
    ).toBe(true);
  });

  it('hints rather than erroring when nothing matches', () => {
    const res = searchTools(ALL_TOOLS, direct, 'zzzz nonexistent capability');
    expect(res.matches).toEqual([]);
    expect(res.hint).toBeDefined();
  });

  it('respects the limit', () => {
    expect(searchTools(ALL_TOOLS, direct, 'order', 1).matches).toHaveLength(1);
  });

  it('matches on description as well as name', () => {
    const res = searchTools(ALL_TOOLS, direct, 'supplier');
    expect(res.matches.map((m) => m.name)).toContain('list_purchase_orders');
  });

  it('is deterministic for equal scores', () => {
    const a = searchTools(ALL_TOOLS, direct, 'order').matches.map(
      (m) => m.name,
    );
    const b = searchTools(ALL_TOOLS, direct, 'order').matches.map(
      (m) => m.name,
    );
    expect(a).toEqual(b);
  });
});

describe('invokeTool', () => {
  it('executes the named tool with its arguments', async () => {
    const spy = jest.fn().mockReturnValue({ orders: [] });
    const out = await invokeTool(
      { list_orders: fakeTool('List orders', spy) },
      'list_orders',
      { status: 'open' },
      { toolCallId: 't1' },
    );
    expect(spy).toHaveBeenCalledWith({ status: 'open' }, { toolCallId: 't1' });
    expect(out).toEqual({ orders: [] });
  });

  it('returns a recoverable error for an unknown tool', async () => {
    const out = (await invokeTool(ALL_TOOLS, 'no_such_tool', {}, {})) as {
      error: string;
    };
    expect(out.error).toContain('Unknown tool');
  });

  it('surfaces a failing tool as an error value rather than throwing', async () => {
    const out = (await invokeTool(
      {
        boom: fakeTool('Explodes', () => {
          throw new Error('upstream exploded');
        }),
      },
      'boom',
      {},
      {},
    )) as { error: string; tool: string };
    expect(out.error).toBe('upstream exploded');
    expect(out.tool).toBe('boom');
  });

  it('defaults missing arguments to an empty object', async () => {
    const spy = jest.fn().mockReturnValue('ok');
    await invokeTool({ ping: fakeTool('Ping', spy) }, 'ping', undefined, {});
    expect(spy).toHaveBeenCalledWith({}, {});
  });

  it('rejects a non-executable tool', async () => {
    const out = (await invokeTool(
      { broken: { description: 'no execute' } },
      'broken',
      {},
      {},
    )) as { error: string };
    expect(out.error).toContain('not executable');
  });
});

describe('describeSchema', () => {
  it('unwraps a jsonSchema wrapper', () => {
    expect(describeSchema({ jsonSchema: { type: 'object' } })).toEqual({
      type: 'object',
    });
  });

  it('passes through a plain JSON schema', () => {
    expect(describeSchema({ type: 'object', properties: {} })).toEqual({
      type: 'object',
      properties: {},
    });
  });

  it.each([[undefined], [null], ['string'], [42]])(
    'returns undefined for %p',
    (input) => {
      expect(describeSchema(input)).toBeUndefined();
    },
  );
});
