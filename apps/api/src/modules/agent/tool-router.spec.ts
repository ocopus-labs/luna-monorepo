import {
  invokeTool,
  searchTools,
  resolveEffectiveToolName,
  resolveEffectiveToolInput,
  describeSchema,
  ROUTER_INVOKE_TOOL,
  type RoutableToolSet,
} from './tool-router.core';
import { z } from 'zod';
import { isDestructiveTool } from './system-prompt';
import { requiresApproval } from 'src/modules/mcp/destructive-tools';

/**
 * The structural twin of the AI SDK's `zodSchema(...)`: a JSON schema for the
 * model plus a `validate` that parses (defaults included). Built here rather
 * than imported because `ai` is ESM-only and Jest runs CommonJS.
 */
function schemaOf(shape: z.ZodRawShape) {
  const object = z.object(shape);
  return {
    jsonSchema: { type: 'object', properties: {} },
    validate: async (value: unknown) => {
      const r = await object.safeParseAsync(value);
      return r.success
        ? { success: true as const, value: r.data as unknown }
        : { success: false as const, error: r.error };
    },
  };
}

function fakeTool(
  description: string,
  execute?: (input: unknown, options?: unknown) => unknown,
  shape: z.ZodRawShape = {},
) {
  return {
    description,
    inputSchema: schemaOf(shape),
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
      {
        list_orders: fakeTool('List orders', spy, {
          status: z.string().optional(),
        }),
      },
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

  it('does not resolve inherited object keys as tools', async () => {
    const out = (await invokeTool(ALL_TOOLS, 'constructor', {}, {})) as {
      error: string;
    };
    expect(out.error).toContain('Unknown tool');
  });

  it('rethrows a failing tool so the SDK records output-error (AI-29)', async () => {
    await expect(
      invokeTool(
        {
          boom: fakeTool('Explodes', () => {
            throw new Error('upstream exploded');
          }),
        },
        'boom',
        {},
        {},
      ),
    ).rejects.toThrow('upstream exploded');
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

  it('refuses a tool with no validator rather than running it unchecked', async () => {
    const spy = jest.fn();
    const out = (await invokeTool(
      {
        bare: {
          description: 'JSON schema only',
          inputSchema: { jsonSchema: { type: 'object' } },
          execute: spy,
        },
      },
      'bare',
      {},
      {},
    )) as { error: string };
    expect(out.error).toContain('no input schema');
    expect(spy).not.toHaveBeenCalled();
  });

  describe('applies the inner tool schema (AI-05, BE-AI-13)', () => {
    const customers = () => {
      const handler = jest.fn().mockResolvedValue({ customers: [] });
      const tools: RoutableToolSet = {
        'list-customers': fakeTool('List customers', handler, {
          search: z.string().optional(),
          limit: z.number().min(1).max(100).default(25),
          offset: z.number().min(0).default(0),
        }),
      };
      return { tools, handler };
    };

    it('list-customers {limit: 1e6} is a validation error and the handler never runs', async () => {
      const { tools, handler } = customers();
      const out = (await invokeTool(
        tools,
        'list-customers',
        { limit: 1e6 },
        {},
      )) as { error: string; tool: string; issues: { path: string }[] };
      expect(handler).not.toHaveBeenCalled();
      expect(out.tool).toBe('list-customers');
      expect(out.error).toContain('Invalid arguments');
      expect(out.issues.map((i) => i.path)).toContain('limit');
    });

    it('a wrong type is refused too', async () => {
      const { tools, handler } = customers();
      const out = (await invokeTool(
        tools,
        'list-customers',
        { search: 42 },
        {},
      )) as { issues: { path: string }[] };
      expect(handler).not.toHaveBeenCalled();
      expect(out.issues[0].path).toBe('search');
    });

    it('passes the parsed value, defaults applied, to the handler', async () => {
      const { tools, handler } = customers();
      await invokeTool(tools, 'list-customers', { search: 'priya' }, {});
      expect(handler).toHaveBeenCalledWith(
        { search: 'priya', limit: 25, offset: 0 },
        {},
      );
    });

    it('a negative payment amount never reaches create-payment', async () => {
      const handler = jest.fn();
      const out = (await invokeTool(
        {
          'create-payment': fakeTool('Record a payment', handler, {
            orderId: z.string(),
            amount: z.number().min(0.01),
          }),
        },
        'create-payment',
        { orderId: 'o1', amount: -500 },
        {},
      )) as { issues: { path: string }[] };
      expect(handler).not.toHaveBeenCalled();
      expect(out.issues[0].path).toBe('amount');
    });

    it('a routed write is still gated on its inner name', () => {
      const input = {
        name: 'create-payment',
        arguments: { orderId: 'o1', amount: 450 },
      };
      // The approval gate (agent-chat `approvalFor`) asks about this name, so
      // routing never launders a write past it.
      expect(resolveEffectiveToolName(ROUTER_INVOKE_TOOL, input)).toBe(
        'create-payment',
      );
      expect(
        requiresApproval(resolveEffectiveToolName(ROUTER_INVOKE_TOOL, input)),
      ).toBe(true);
      expect(requiresApproval(ROUTER_INVOKE_TOOL)).toBe(true);
    });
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
