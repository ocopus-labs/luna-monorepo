import { describe, expect, it, vi } from 'vitest';
import {
  AgentError,
  AgentStore,
  ApprovalLedger,
  agentStoreFor,
  approvalsBody,
  createStaffClient,
  disposeAgentStores,
  isReadOnlyTool,
  parseAgentStatus,
  parseStreamErrorText,
  postChat,
  regenerateBody,
  toolCallOf,
  toolLabel,
  toolProgressLabel,
  toolResource,
  userMessageBody,
} from '../src';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function sse(chunks: unknown[]): Response {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const session = { id: 's1', title: 'T', pinned: false, archived: false, messageCount: 2, lastMessageAt: '2026-10-11T09:00:00Z', createdAt: '2026-10-11T09:00:00Z' };

const pausedTurn = {
  id: 'm2',
  role: 'assistant',
  createdAt: '2026-10-11T09:00:01Z',
  parts: [
    { type: 'text', text: 'I can do that.' },
    {
      type: 'dynamic-tool',
      toolName: 'update-order-status',
      toolCallId: 'call-1',
      state: 'approval-requested',
      input: { orderId: 'o1', status: 'cancelled' },
      approval: { id: 'ap-1', signature: 'sig' },
    },
    { type: 'data-consequence', id: 'call-1', data: { toolCallId: 'call-1', toolName: 'update-order-status', text: 'Cancel order ORD-1043', severity: 'high' } },
  ],
};

describe('agent transport (AI-FR-14)', () => {
  it('maps a pre-stream 429 with Retry-After to RATE_LIMITED', async () => {
    const fetch = vi.fn(async () =>
      json(429, { statusCode: 429, message: ['Slow down'], code: 'RATE_LIMITED' }, { 'retry-after': '12' }),
    );
    const err = await postChat({ url: 'https://api.test/chat', body: userMessageBody('hi'), fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentError);
    expect((err as AgentError).code).toBe('RATE_LIMITED');
    expect((err as AgentError).retryAfterSeconds).toBe(12);
  });

  it('maps CONSENT_REQUIRED and a codeless 403', async () => {
    const consent = await postChat({
      url: 'u',
      body: userMessageBody('hi'),
      fetch: vi.fn(async () => json(403, { statusCode: 403, message: ['x'], code: 'CONSENT_REQUIRED' })),
    }).then(() => null, (e: AgentError) => e) as AgentError;
    expect(consent.code).toBe('CONSENT_REQUIRED');
    const role = await postChat({
      url: 'u',
      body: userMessageBody('hi'),
      fetch: vi.fn(async () => json(403, { statusCode: 403, message: ['Forbidden'] })),
    }).then(() => null, (e: AgentError) => e) as AgentError;
    expect(role.code).toBe('ROLE_REQUIRED');
  });

  it('a network failure is NETWORK', async () => {
    const err = await postChat({
      url: 'u',
      body: userMessageBody('hi'),
      fetch: vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    }).then(() => null, (e: AgentError) => e) as AgentError;
    expect(err.code).toBe('NETWORK');
  });

  it('reads mid-stream error text as a JSON code, never by regex', () => {
    expect(parseStreamErrorText('{"code":"PROVIDER_ERROR","message":"Down"}')).toEqual({
      code: 'PROVIDER_ERROR',
      message: 'Down',
    });
    expect(parseStreamErrorText('NO_PROVIDER: something').code).toBe('UNKNOWN');
  });
});

describe('chat bodies (AI-FR-11, AI-FR-23, BE-AI-02)', () => {
  it('sends only the allowed shapes', () => {
    expect(userMessageBody('Hi')).toEqual({ message: { role: 'user', parts: [{ type: 'text', text: 'Hi' }] } });
    expect(regenerateBody('m1')).toEqual({ regenerateFromMessageId: 'm1' });
    expect(regenerateBody('m1', 'New')).toEqual({
      regenerateFromMessageId: 'm1',
      message: { role: 'user', parts: [{ type: 'text', text: 'New' }] },
    });
    const extra = { toolCallId: 'c', approved: true, output: { forged: true }, state: 'output-available' };
    expect(approvalsBody([extra])).toEqual({ approvals: [{ toolCallId: 'c', approved: true }] });
  });
});

function harness(options: { continuation?: () => Response } = {}) {
  const posts: { url: string; body: unknown }[] = [];
  let detail: unknown = { session, messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Cancel ORD-1043' }] }, pausedTurn] };
  const apiFetch = vi.fn(async () => json(200, detail));
  const chatFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return (
      options.continuation?.() ??
      sse([
        { type: 'start', messageId: 'm2' },
        { type: 'tool-output-available', toolCallId: 'call-1', output: { ok: true } },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'Cancelled.' },
        { type: 'text-end', id: 't' },
        { type: 'finish' },
      ])
    );
  });
  const client = createStaffClient({ baseUrl: 'https://api.test', fetch: apiFetch });
  const onTurnEnd = vi.fn();
  const store = new AgentStore({
    client,
    http: { baseUrl: 'https://api.test', fetch: chatFetch as unknown as typeof fetch },
    businessId: 'b1',
    onTurnEnd,
  });
  return { store, posts, apiFetch, onTurnEnd, setDetail: (d: unknown) => (detail = d) };
}

describe('approvals answered once (AI-FR-21, AI-FR-22)', () => {
  it('a double click and a second thread instance send one continuation', async () => {
    const { store, posts } = harness();
    const a = store.thread('s1');
    await a.hydrate();
    // A second view of the same session shares the ledger.
    const b = new (a.constructor as typeof import('../src').AgentThread)({
      client: createStaffClient({ baseUrl: 'https://api.test', fetch: vi.fn(async () => json(200, {})) }),
      http: { baseUrl: 'https://api.test', fetch: vi.fn() as unknown as typeof fetch },
      businessId: 'b1',
      sessionId: 's1',
      ledger: store.ledger,
    });
    b.messages = a.messages;
    await Promise.all([a.answer('call-1', true), a.answer('call-1', true), b.answer('call-1', true)]);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ approvals: [{ toolCallId: 'call-1', approved: true }] });
    expect(posts[0].url).toBe('https://api.test/api/v1/business/b1/agent/sessions/s1/chat');
  });

  it('waits until every pending action is answered', async () => {
    const { store, posts, setDetail } = harness();
    const second = { ...pausedTurn.parts[1], toolCallId: 'call-2', approval: { id: 'ap-2' } };
    setDetail({ session, messages: [{ ...pausedTurn, parts: [...pausedTurn.parts, second] }] });
    const t = store.thread('s1');
    await t.hydrate();
    expect(t.unanswered).toBe(2);
    await t.answer('call-1', true);
    expect(posts).toHaveLength(0);
    expect(t.unanswered).toBe(1);
    await t.answer('call-2', false);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      approvals: [
        { toolCallId: 'call-1', approved: true },
        { toolCallId: 'call-2', approved: false },
      ],
    });
  });

  it('NOTHING_TO_RESUME marks the call answered elsewhere and re-reads', async () => {
    const { store, apiFetch } = harness({
      continuation: () => json(409, { statusCode: 409, message: ['x'], code: 'NOTHING_TO_RESUME' }),
    });
    const t = store.thread('s1');
    await t.hydrate();
    const reads = apiFetch.mock.calls.length;
    await t.answer('call-1', true);
    expect(t.answeredElsewhere.has('call-1')).toBe(true);
    expect(apiFetch.mock.calls.length).toBe(reads + 1);
  });

  it('a dropped continuation re-reads and never resends', async () => {
    const { store, posts, apiFetch } = harness({
      continuation: () => {
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"type":"start","messageId":"m2"}\n\n'));
            c.error(new TypeError('network'));
          },
        });
        return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const t = store.thread('s1');
    await t.hydrate();
    const reads = apiFetch.mock.calls.length;
    await t.answer('call-1', true);
    expect(posts).toHaveLength(1);
    expect(t.streamError?.code).toBe('INTERRUPTED');
    expect(apiFetch.mock.calls.length).toBe(reads + 1);
    // The server still shows it pending, so the user may answer again, by hand.
    expect(t.ledger.get('call-1')).toBeUndefined();
  });

  it('a mid-stream PROVIDER_ERROR frame becomes the stream error', async () => {
    const { store } = harness({
      continuation: () =>
        sse([
          { type: 'start', messageId: 'm3' },
          { type: 'error', errorText: '{"code":"PROVIDER_ERROR","message":"Down"}' },
        ]),
    });
    const t = store.thread('s1');
    await t.hydrate();
    await t.send('Hello');
    expect(t.streamError?.code).toBe('PROVIDER_ERROR');
    expect(t.streamError?.midStream).toBe(true);
  });

  it('a refused send restores the thread and reports the code', async () => {
    const { store } = harness({
      continuation: () => json(403, { statusCode: 403, message: ['x'], code: 'CONSENT_REQUIRED' }),
    });
    const t = store.thread('s1');
    await t.hydrate();
    const before = t.messages.length;
    const result = await t.send('Hi');
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('CONSENT_REQUIRED');
    expect(t.messages.length).toBe(before);
    expect(t.takeRejectedText()).toBe('Hi');
    expect(t.takeRejectedText()).toBeNull();
  });
});

describe('store lifetime (AI-FR-05, AI-FR-29)', () => {
  it('a business switch disposes every thread of the old business', () => {
    const client = createStaffClient({ baseUrl: '', fetch: vi.fn() });
    const a = agentStoreFor({ client, http: { baseUrl: '' }, businessId: 'a' });
    expect(agentStoreFor({ client, http: { baseUrl: '' }, businessId: 'a' })).toBe(a);
    a.thread('s1');
    a.drafts.set('new', 'draft');
    a.ledger.answer('x', true);
    const b = agentStoreFor({ client, http: { baseUrl: '' }, businessId: 'b' });
    expect(b).not.toBe(a);
    expect(a.size).toBe(0);
    expect(a.drafts.size).toBe(0);
    expect(a.ledger.get('x')).toBeUndefined();
    disposeAgentStores();
    expect(agentStoreFor({ client, http: { baseUrl: '' }, businessId: 'b' })).not.toBe(b);
    disposeAgentStores();
  });

  it('never touches storage', async () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem, getItem: vi.fn(), removeItem: vi.fn() });
    vi.stubGlobal('sessionStorage', { setItem, getItem: vi.fn(), removeItem: vi.fn() });
    const { store } = harness();
    const t = store.thread('s1');
    await t.hydrate();
    await t.answer('call-1', true);
    expect(setItem).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('the ledger records one answer per call', () => {
    const l = new ApprovalLedger();
    expect(l.answer('c', true)).toBe(true);
    expect(l.answer('c', false)).toBe(false);
    expect(l.get('c')).toBe(true);
    expect(l.claimSend(['c'])).toBe(true);
    expect(l.claimSend(['c'])).toBe(false);
  });
});

describe('status and parts', () => {
  it('fails closed on consent and reads v1.7 fields', () => {
    const s = parseAgentStatus({ ready: true, toolCount: 3, providers: [{ slug: 'groq', label: 'Groq' }], defaultProviderSlug: 'groq', locale: { currency: 'INR', timezone: 'Asia/Kolkata' }, writes: 'grace_readonly', planTier: 'PRO', canManage: true });
    expect(s.ready && s.consent.required).toBe(true);
    expect(s.ready && s.writes).toBe('grace_readonly');
    expect(parseAgentStatus({ ready: false, code: 'NO_PROVIDER', message: 'x' })).toEqual({
      ready: false,
      code: 'NO_PROVIDER',
      message: 'x',
      canManage: false,
    });
  });

  it('resolves routed calls to the inner tool', () => {
    const call = toolCallOf({
      type: 'dynamic-tool',
      toolName: 'invoke_tool',
      toolCallId: 'c',
      state: 'output-available',
      input: { name: 'get-low-stock-alerts', arguments: { limit: 5 } },
    });
    expect(call?.toolName).toBe('get-low-stock-alerts');
    expect(call?.input).toEqual({ limit: 5 });
  });

  it('labels tools in plain words', () => {
    expect(toolLabel('get-low-stock-alerts')).toBe('Read low stock alerts');
    expect(toolProgressLabel('list-orders')).toBe('Reading orders');
    expect(toolResource('update-order-status')).toBe('Orders');
    expect(isReadOnlyTool('list-orders')).toBe(true);
    expect(isReadOnlyTool('update-order-status')).toBe(false);
  });
});
