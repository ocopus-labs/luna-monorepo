import {
  HEAVY_STEP_TOKENS,
  chunkText,
  fakeTitle,
  planFakeTurn,
} from './fake-script';

const user = (text: string) => ({
  role: 'user',
  content: [{ type: 'text', text }],
});

const TOOLS = [
  'get-low-stock-alerts',
  'get-active-orders',
  'update-order-status',
  'get-order',
  'search_tools',
  'invoke_tool',
];

describe('fake AI script', () => {
  it('answers plainly by default', () => {
    expect(planFakeTurn([user('hello')], TOOLS)).toMatchObject({
      kind: 'text',
    });
  });

  it('reads stock and orders through the matching tools', () => {
    expect(planFakeTurn([user('Which items are running low?')], TOOLS)).toEqual(
      {
        kind: 'tool',
        calls: [{ toolName: 'get-low-stock-alerts', input: {} }],
      },
    );
    expect(planFakeTurn([user('show active orders')], TOOLS)).toMatchObject({
      kind: 'tool',
      calls: [{ toolName: 'get-active-orders' }],
    });
  });

  it('proposes a cancellation (which the gate pauses), one per order', () => {
    const plan = planFakeTurn([user('cancel orders ORD-1 and ORD-2')], TOOLS);
    expect(plan).toMatchObject({
      kind: 'tool',
      calls: [
        {
          toolName: 'update-order-status',
          input: { orderId: 'ORD-1', status: 'cancelled' },
        },
        { toolName: 'update-order-status', input: { orderId: 'ORD-2' } },
      ],
    });
  });

  it('routes through invoke_tool when the tool is not passed directly', () => {
    expect(
      planFakeTurn(
        [user('cancel order ORD-9')],
        ['search_tools', 'invoke_tool'],
      ),
    ).toMatchObject({
      calls: [
        {
          toolName: 'invoke_tool',
          input: {
            name: 'update-order-status',
            arguments: { orderId: 'ORD-9', status: 'cancelled' },
          },
        },
      ],
    });
  });

  it('says it cannot when the role reaches neither', () => {
    const plan = planFakeTurn([user('cancel order ORD-9')], []);
    expect(plan).toMatchObject({ kind: 'text' });
    expect((plan as { text: string }).text).toMatch(/role/);
  });

  it('simulates a provider drop and a slow stream', () => {
    expect(planFakeTurn([user('provider error')], TOOLS).kind).toBe(
      'provider-error',
    );
    const slow = planFakeTurn([user('slow please')], TOOLS);
    expect(slow).toMatchObject({ kind: 'text', chunkDelayMs: 120 });
  });

  it('closes a turn after tool results, including a decline', () => {
    const denied = planFakeTurn(
      [
        user('cancel order ORD-1'),
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolName: 'update-order-status',
              output: { type: 'execution-denied' },
            },
          ],
        },
      ],
      TOOLS,
    );
    expect((denied as { text: string }).text).toMatch(/didn't do that/);
  });

  it('"everything" keeps calling a tool with heavy usage (BE-AI-07)', () => {
    const first = planFakeTurn([user('check everything')], TOOLS);
    expect(first).toMatchObject({
      kind: 'tool',
      inputTokens: HEAVY_STEP_TOKENS,
    });
    // Even after tool results it does not settle: the ceiling must end it.
    const next = planFakeTurn(
      [
        user('check everything'),
        { role: 'tool', content: [{ type: 'tool-result', output: {} }] },
      ],
      TOOLS,
    );
    expect(next.kind).toBe('tool');
  });

  it('titles and chunks deterministically', () => {
    expect(
      fakeTitle(
        'Title this conversation, which begins:\n\nwhich items are low today',
      ),
    ).toBe('Which items are low today');
    expect(chunkText('one two  three')).toEqual(['one ', 'two  ', 'three']);
  });
});
