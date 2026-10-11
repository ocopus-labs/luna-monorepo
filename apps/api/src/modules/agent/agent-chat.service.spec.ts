import { EventEmitter } from 'events';
import type { ServerResponse } from 'http';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { tool, zodSchema } from 'ai';
import { z } from 'zod';
import { AgentChatService, type AgentChatRequest } from './agent-chat.service';
import { ToolExecutionFailure } from './stream-error';
import {
  FAKE_PROVIDER,
  createFakeModel,
} from 'src/modules/ai/testing/fake-provider';

/**
 * The chat path end to end with the scripted fake model (no provider call):
 * the real `streamText` loop, approval gate, signature check and
 * persistence, against an in-memory session store.
 *
 * What it proves (brief §10 phase A "done when"):
 *  - BE-AI-01: an approved call runs exactly once — two concurrent
 *    continuations produce one tool run and one 409 NOTHING_TO_RESUME;
 *  - BE-AI-02: the continuation carries `{toolCallId, approved}` only and the
 *    answered part is built from the server's copy;
 *  - BE-AI-03: no consent, no send.
 */

const SECRET = 'x'.repeat(48);

interface Row {
  id: string;
  role: 'user' | 'assistant';
  parts: unknown[];
}

/** An in-memory stand-in for AgentSessionService's transcript methods. */
function memorySessions() {
  const messages: Row[] = [];
  const toolCalls = new Map<string, { state: string; approved?: boolean }>();
  let seq = 0;
  let claimLock: Promise<void> = Promise.resolve();

  return {
    messages,
    toolCalls,
    loadHistory: jest.fn(() =>
      Promise.resolve(
        messages.map((m) => ({
          ...m,
          parts: structuredClone(m.parts),
          createdAt: new Date().toISOString(),
        })),
      ),
    ),
    appendMessage: jest.fn(
      (
        _sessionId: string,
        message: { role: Row['role']; parts: unknown[] },
      ) => {
        const row = {
          id: `m-${++seq}`,
          role: message.role,
          parts: structuredClone(message.parts),
        };
        messages.push(row);
        return Promise.resolve(row);
      },
    ),
    replaceMessage: jest.fn((id: string, message: { parts: unknown[] }) => {
      const row = messages.find((m) => m.id === id);
      row.parts = structuredClone(message.parts);
      return Promise.resolve(row);
    }),
    recordToolCalls: jest.fn(
      (
        _ctx: unknown,
        calls: { toolCallId: string; state: string; approved?: boolean }[],
      ) => {
        for (const call of calls) {
          toolCalls.set(call.toolCallId, {
            state: call.state,
            approved: call.approved,
          });
        }
        return Promise.resolve();
      },
    ),
    // Serialised like Postgres row locks: the second claimant waits for the
    // first, then finds the row already moved and loses.
    claimApprovals: jest.fn(
      (args: {
        messageId: string;
        answers: { toolCallId: string; approved: boolean }[];
        parts: unknown[];
      }) => {
        const run = claimLock.then(async () => {
          await new Promise((r) => setTimeout(r, 5));
          for (const answer of args.answers) {
            const row = toolCalls.get(answer.toolCallId);
            if (row?.state !== 'approval-requested') {
              throw new ConflictException({ code: 'NOTHING_TO_RESUME' });
            }
          }
          for (const answer of args.answers) {
            toolCalls.set(answer.toolCallId, {
              state: 'approval-responded',
              approved: answer.approved,
            });
          }
          messages.find((m) => m.id === args.messageId).parts = structuredClone(
            args.parts,
          );
        });
        claimLock = run.catch((): void => undefined);
        return run;
      },
    ),
    supersedeFrom: jest.fn(),
    requireMessage: jest.fn(),
    applyAutoTitle: jest.fn(() => Promise.resolve()),
  };
}

/** A ServerResponse just real enough for `pipeUIMessageStreamToResponse`. */
function mockResponse() {
  const emitter = new EventEmitter();
  const chunks: string[] = [];
  let resolveDone: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  const res = Object.assign(emitter, {
    headersSent: false,
    writableEnded: false,
    writableFinished: false,
    destroyed: false,
    setHeaders() {
      return res;
    },
    writeHead() {
      res.headersSent = true;
      return res;
    },
    write(chunk: Uint8Array | string) {
      chunks.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(),
      );
      return true;
    },
    end() {
      res.writableEnded = true;
      res.writableFinished = true;
      emitter.emit('close');
      resolveDone();
    },
  });
  return {
    res: res as unknown as ServerResponse,
    done,
    body: () => chunks.join(''),
  };
}

function setup(opts: { failAfterTool?: boolean } = {}) {
  const sessions = memorySessions();
  const executions: unknown[] = [];

  const tools = {
    'update-order-status': tool({
      description: 'Change an order status',
      inputSchema: zodSchema(
        z.object({ orderId: z.string(), status: z.string() }),
      ),
      execute: (input: unknown) => {
        executions.push(input);
        if ((input as { orderId?: string }).orderId === 'ORD-404') {
          return Promise.reject(new ToolExecutionFailure('Order not found'));
        }
        return Promise.resolve({ kind: 'text', text: 'Order cancelled' });
      },
    }),
    'get-low-stock-alerts': tool({
      description: 'Low stock',
      inputSchema: zodSchema(z.object({})),
      execute: () =>
        Promise.resolve({ kind: 'table', columns: [], rows: [{ a: 1 }] }),
    }),
  };

  const consent = {
    assertConsented: jest.fn(() => Promise.resolve()),
  };
  const usage = {
    assertWithinQuota: jest.fn(() => Promise.resolve()),
    record: jest.fn(() => Promise.resolve()),
  };
  const prisma = {
    restaurant: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          name: 'Spice Route',
          type: 'restaurant',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
        }),
      ),
    },
    user: {
      findUnique: jest.fn(() =>
        Promise.resolve({ name: 'Asha', email: 'a@x.in' }),
      ),
    },
    agentSession: {
      findUnique: jest.fn(() =>
        Promise.resolve({ title: 'Set', messageCount: 9 }),
      ),
    },
  };
  const providers = {
    getUsableProviders: jest.fn(() => Promise.resolve([FAKE_PROVIDER])),
    getClient: jest.fn(() => (id: string) => {
      const model = createFakeModel(id);
      if (!opts.failAfterTool) return model;
      // The provider drops on the step after the approved tool ran.
      const real = model.doStream.bind(model) as typeof model.doStream;
      model.doStream = (options) => {
        const last = options.prompt[options.prompt.length - 1];
        if (last?.role === 'tool') {
          return Promise.reject(new Error('upstream 502'));
        }
        return real(options);
      };
      return model;
    }),
  };
  const catalog = {
    resolveModel: jest.fn(() => Promise.resolve('fake-scripted')),
  };
  const toolsService = {
    build: jest.fn(() => ({ tools, toolCount: 2 })),
  };

  const service = new AgentChatService(
    prisma as never,
    providers as never,
    catalog as never,
    toolsService as never,
    usage as never,
    sessions as never,
    consent as never,
  );

  const base: Omit<AgentChatRequest, 'message' | 'approvals'> = {
    userId: 'u-1',
    restaurantId: 'r-1',
    sessionId: 's-1',
    membership: { role: 'manager', permissions: [] },
  };

  async function send(extra: Partial<AgentChatRequest>) {
    const { res, done, body } = mockResponse();
    await service.stream({ ...base, ...extra }, res);
    await done;
    return body();
  }

  return { service, sessions, executions, consent, usage, send, base };
}

function pendingCallIds(parts: unknown[]): string[] {
  return (parts as { state?: string; toolCallId?: string }[])
    .filter((p) => p.state === 'approval-requested')
    .map((p) => p.toolCallId);
}

describe('AgentChatService with the fake provider', () => {
  const env = { ...process.env };
  beforeAll(() => {
    process.env.AI_TOOL_APPROVAL_SECRET = SECRET;
    delete process.env.FIELD_ENCRYPTION_KEY;
  });
  afterAll(() => {
    process.env = env;
  });

  it('answers a plain question and persists both turns', async () => {
    const t = setup();
    const body = await t.send({
      message: { role: 'user', parts: [{ type: 'text', text: 'hello' }] },
    });
    expect(body).toContain('text-delta');
    expect(t.sessions.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(t.usage.record).toHaveBeenCalledTimes(1);
  });

  it('pauses a write for approval without running it', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const assistant = t.sessions.messages[1];
    const pending = pendingCallIds(assistant.parts);
    expect(pending).toHaveLength(1);
    expect(t.executions).toHaveLength(0);
    // The consequence line travels as its own part (contract §6).
    expect(JSON.stringify(assistant.parts)).toContain('data-consequence');
    expect(t.sessions.toolCalls.get(pending[0])?.state).toBe(
      'approval-requested',
    );
  });

  it('BE-AI-01/02: an approval runs the tool once, from the server copy', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);

    const body = await t.send({
      approvals: [{ toolCallId: callId, approved: true }],
    });

    expect(t.executions).toEqual([
      { orderId: 'ORD-1043', status: 'cancelled' },
    ]);
    expect(t.sessions.claimApprovals).toHaveBeenCalledTimes(1);
    // Claimed before the model ran: the stored turn already says answered.
    expect(body).toContain('data-approval');
    const final = t.sessions.messages[1].parts as {
      type: string;
      state?: string;
    }[];
    expect(final.some((p) => p.state === 'output-available')).toBe(true);
    expect(final.some((p) => p.type === 'data-approval')).toBe(true);
    // No new user turn was invented for the continuation.
    expect(t.sessions.messages).toHaveLength(2);
  });

  it('BE-AI-01: two concurrent continuations → one tool run, one 409', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    const answer = { approvals: [{ toolCallId: callId, approved: true }] };

    const results = await Promise.allSettled([t.send(answer), t.send(answer)]);

    const rejected = results.filter((r) => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(t.executions).toHaveLength(1);
  });

  it('a late replay after the answer is a 409 and runs nothing', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    await t.send({ approvals: [{ toolCallId: callId, approved: true }] });

    await expect(
      t.send({ approvals: [{ toolCallId: callId, approved: true }] }),
    ).rejects.toMatchObject({
      response: { code: 'NOTHING_TO_RESUME' },
    });
    expect(t.executions).toHaveLength(1);
  });

  it('provider fails after the approved tool ran: once, saved, not re-runnable', async () => {
    const t = setup({ failAfterTool: true });
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    const body = await t.send({
      approvals: [{ toolCallId: callId, approved: true }],
    });
    expect(body).toContain('PROVIDER_ERROR');
    expect(t.executions).toHaveLength(1);
    const part = (
      t.sessions.messages[1].parts as { toolCallId?: string; state?: string }[]
    ).find((p) => p.toolCallId === callId);
    expect(part?.state).toBe('output-available');
    await expect(
      t.send({ approvals: [{ toolCallId: callId, approved: true }] }),
    ).rejects.toMatchObject({ response: { code: 'NOTHING_TO_RESUME' } });
    expect(t.executions).toHaveLength(1);
  });

  it('result lost after the tool ran: no re-run, and the next turn runs nothing', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    t.sessions.replaceMessage.mockRejectedValueOnce(new Error('db blip'));
    await t.send({ approvals: [{ toolCallId: callId, approved: true }] });
    expect(t.executions).toHaveLength(1);

    await expect(
      t.send({ approvals: [{ toolCallId: callId, approved: true }] }),
    ).rejects.toMatchObject({ response: { code: 'NOTHING_TO_RESUME' } });

    await t.send({
      message: { role: 'user', parts: [{ type: 'text', text: 'hello' }] },
    });
    expect(t.executions).toHaveLength(1);
  });

  it('asking again after an approved run proposes a new call behind a new approval', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    await t.send({ approvals: [{ toolCallId: callId, approved: true }] });
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    expect(t.executions).toHaveLength(1);
    const pending = pendingCallIds(
      t.sessions.messages[t.sessions.messages.length - 1].parts,
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]).not.toBe(callId);
  });

  it("a tool that fails after approval shows the tool's error, not an outage", async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-404' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    const body = await t.send({
      approvals: [{ toolCallId: callId, approved: true }],
    });
    expect(body).toContain('Order not found');
    expect(body).not.toContain('PROVIDER_ERROR');
    const part = (
      t.sessions.messages[1].parts as {
        toolCallId?: string;
        state?: string;
        errorText?: string;
      }[]
    ).find((p) => p.toolCallId === callId);
    expect(part).toMatchObject({
      state: 'output-error',
      errorText: 'Order not found',
    });
  });

  it('a decline runs nothing and the model says so', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel order ORD-1043' }],
      },
    });
    const [callId] = pendingCallIds(t.sessions.messages[1].parts);
    const body = await t.send({
      approvals: [{ toolCallId: callId, approved: false }],
    });
    expect(t.executions).toHaveLength(0);
    expect(body).toContain('Nothing');
  });

  it('two approvals in one turn must both be answered', async () => {
    const t = setup();
    await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'cancel orders ORD-1 and ORD-2' }],
      },
    });
    const ids = pendingCallIds(t.sessions.messages[1].parts);
    expect(ids).toHaveLength(2);

    await expect(
      t.send({ approvals: [{ toolCallId: ids[0], approved: true }] }),
    ).rejects.toMatchObject({ response: { code: 'APPROVAL_INCOMPLETE' } });
    expect(t.sessions.claimApprovals).not.toHaveBeenCalled();

    await t.send({
      approvals: [
        { toolCallId: ids[0], approved: true },
        { toolCallId: ids[1], approved: false },
      ],
    });
    expect(t.executions).toEqual([{ orderId: 'ORD-1', status: 'cancelled' }]);
  });

  it('a continuation with nothing pending is a 409 before any model call', async () => {
    const t = setup();
    await t.send({
      message: { role: 'user', parts: [{ type: 'text', text: 'hello' }] },
    });
    await expect(
      t.send({ approvals: [{ toolCallId: 'nope', approved: true }] }),
    ).rejects.toMatchObject({ response: { code: 'NOTHING_TO_RESUME' } });
  });

  it('BE-AI-03: refuses to send without consent, before persisting anything', async () => {
    const t = setup();
    t.consent.assertConsented.mockRejectedValueOnce(
      new ForbiddenException({ code: 'CONSENT_REQUIRED' }),
    );
    await expect(
      t.send({
        message: { role: 'user', parts: [{ type: 'text', text: 'hello' }] },
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(t.sessions.messages).toHaveLength(0);
    expect(t.consent.assertConsented).toHaveBeenCalledWith('r-1', 'u-1', [
      'fake',
    ]);
  });

  it('a provider failure mid-stream arrives as a coded error part', async () => {
    const t = setup();
    const body = await t.send({
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'provider error please' }],
      },
    });
    expect(body).toContain('PROVIDER_ERROR');
    expect(body).not.toContain('simulated upstream failure');
  });
});
