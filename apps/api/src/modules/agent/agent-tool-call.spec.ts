import {
  extractToolCalls,
  redactToolInput,
  summarizeToolOutput,
} from './agent-tool-call';

describe('redactToolInput', () => {
  it('replaces personal fields but keeps the key', () => {
    // Which fields were set is the audit-relevant fact and is not personal
    // data; the values are, and the Customer table encrypts exactly these.
    expect(
      redactToolInput({ name: 'Asha', phone: '+919876543210', tags: ['vip'] }),
    ).toEqual({ name: '[redacted]', phone: '[redacted]', tags: ['vip'] });
  });

  it('treats name keys as personal data (BE-CUS-51)', () => {
    expect(
      redactToolInput({
        customerName: 'Asha Rao',
        FullName: 'Asha Rao',
        customer: { name: 'Asha' },
        quantity: 2,
      }),
    ).toEqual({
      customerName: '[redacted]',
      FullName: '[redacted]',
      customer: { name: '[redacted]' },
      quantity: 2,
    });
  });

  it('matches case-insensitively and reaches nested objects and arrays', () => {
    expect(
      redactToolInput({
        Customer: { Email: 'a@b.c', deliveryAddress: { city: 'Pune' } },
        items: [{ notes: 'no onion', taxId: 'ABC' }],
      }),
    ).toEqual({
      Customer: { Email: '[redacted]', deliveryAddress: '[redacted]' },
      items: [{ notes: 'no onion', taxId: '[redacted]' }],
    });
  });

  it('truncates an oversized input instead of storing it', () => {
    const huge = { notes: 'x'.repeat(5000) };
    const result = redactToolInput(huge) as {
      truncated: boolean;
      preview: string;
    };
    expect(result.truncated).toBe(true);
    expect(result.preview).toHaveLength(500);
  });

  it('passes through null and undefined unchanged', () => {
    expect(redactToolInput(undefined)).toBeUndefined();
    expect(redactToolInput(null)).toBeNull();
  });
});

describe('summarizeToolOutput', () => {
  it('describes an envelope without keeping its payload', () => {
    // The full output is already in AgentMessage.parts. Copying it here would
    // double the exposure of decrypted customer data to buy nothing.
    const summary = summarizeToolOutput({
      kind: 'table',
      title: 'Orders',
      columns: [{ key: 'a', label: 'A' }],
      rows: [{ a: 1 }, { a: 2 }],
    });
    expect(summary).toMatchObject({
      kind: 'table',
      title: 'Orders',
      rowCount: 2,
    });
    expect(summary).not.toHaveProperty('rows');
  });

  it('counts fields and points on the other envelope kinds', () => {
    expect(
      summarizeToolOutput({ kind: 'record', fields: [{}, {}, {}] }),
    ).toMatchObject({ kind: 'record', fieldCount: 3 });
    expect(
      summarizeToolOutput({ kind: 'series', points: [{ t: 'a', v: 1 }] }),
    ).toMatchObject({ kind: 'series', pointCount: 1 });
  });

  it('still reports a size for a tool that has not been migrated', () => {
    const summary = summarizeToolOutput({ orders: [1, 2, 3] });
    expect(summary?.kind).toBe('object');
    expect(summary?.bytes).toBeGreaterThan(0);
  });

  it('returns null when there is no output at all', () => {
    expect(summarizeToolOutput(undefined)).toBeNull();
  });
});

describe('extractToolCalls', () => {
  it('reads a completed call out of the message parts', () => {
    const calls = extractToolCalls([
      { type: 'text', text: 'Here you go' },
      {
        type: 'tool-list-orders',
        toolCallId: 'call_1',
        state: 'output-available',
        input: { limit: 5 },
        output: { kind: 'table', rows: [{}, {}] },
      },
    ]);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      toolCallId: 'call_1',
      toolName: 'list-orders',
      state: 'output-available',
      input: { limit: 5 },
      requiredApproval: false,
    });
    expect(calls[0].outputSummary).toMatchObject({ rowCount: 2 });
  });

  it('reads the name off a dynamic tool part', () => {
    const [call] = extractToolCalls([
      {
        type: 'dynamic-tool',
        toolName: 'cancel-reservation',
        toolCallId: 'call_2',
        state: 'output-available',
      },
    ]);
    expect(call.toolName).toBe('cancel-reservation');
  });

  it('records who was asked and what they answered', () => {
    const [call] = extractToolCalls([
      {
        type: 'tool-delete-customer',
        toolCallId: 'call_3',
        state: 'output-denied',
        approval: { id: 'a1', approved: false },
      },
    ]);
    expect(call.requiredApproval).toBe(true);
    expect(call.approved).toBe(false);
  });

  it('does not count an automatic approval as a human one', () => {
    // Nobody was asked, so recording it as an approved-by-a-person call would
    // put a name against a decision that was never made.
    const [call] = extractToolCalls([
      {
        type: 'tool-x',
        toolCallId: 'call_4',
        state: 'output-available',
        approval: { id: 'a2', approved: true, isAutomatic: true },
      },
    ]);
    expect(call.requiredApproval).toBe(false);
  });

  it('keeps the later state when a resumed turn re-emits a call', () => {
    const calls = extractToolCalls([
      { type: 'tool-x', toolCallId: 'c', state: 'approval-requested' },
      { type: 'tool-x', toolCallId: 'c', state: 'output-available' },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].state).toBe('output-available');
  });

  it('keeps a call that was still running when the turn was aborted', () => {
    const calls = extractToolCalls([
      { type: 'tool-x', toolCallId: 'c', state: 'input-streaming' },
    ]);
    expect(calls).toHaveLength(1);
  });

  it('carries the error text of a failed call', () => {
    const [call] = extractToolCalls([
      {
        type: 'tool-x',
        toolCallId: 'c',
        state: 'output-error',
        errorText: 'Order not found',
      },
    ]);
    expect(call.errorText).toBe('Order not found');
  });

  it('redacts personal data on the way in', () => {
    const [call] = extractToolCalls([
      {
        type: 'tool-create-customer',
        toolCallId: 'c',
        state: 'output-available',
        input: { name: 'Asha', phone: '+919876543210' },
      },
    ]);
    expect(JSON.stringify(call.input)).not.toContain('9876543210');
  });

  it('ignores anything that is not a tool part', () => {
    expect(
      extractToolCalls([
        null,
        'text',
        { type: 'text', text: 'hi' },
        { type: 'step-start' },
        { type: 'tool-x', state: 'output-available' }, // no call id
        { type: 'tool-x', toolCallId: 'c', state: 'not-a-state' },
      ]),
    ).toEqual([]);
    expect(extractToolCalls(undefined)).toEqual([]);
    expect(extractToolCalls('nope')).toEqual([]);
  });
});
