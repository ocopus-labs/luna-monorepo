import { ConflictException } from '@nestjs/common';
import { AgentSessionService } from './agent-session.service';

/**
 * `claimApprovals` (BE-AI-01): the conditional update that makes an approved
 * call run at most once. The fake transaction models what Postgres does under
 * READ COMMITTED: transactions are serialised on the rows they touch, and a
 * conditional `updateMany` re-checks its predicate after waiting, so the loser
 * matches zero rows. A thrown error rolls the transaction back.
 */

interface ToolRow {
  restaurantId: string;
  sessionId: string;
  messageId: string;
  toolCallId: string;
  state: string;
  approved: boolean | null;
  approvedBy: string | null;
}

function fakePrisma(
  rows: ToolRow[],
  messages: Record<string, unknown>,
  superseded: Set<string> = new Set(),
) {
  let lock: Promise<void> = Promise.resolve();
  const matches = (row: ToolRow, where: Partial<ToolRow>) =>
    (Object.keys(where) as (keyof ToolRow)[]).every((k) => row[k] === where[k]);

  const prisma = {
    $transaction: jest.fn(
      (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => {
        const run = lock.then(async () => {
          const snapshot = rows.map((r) => ({ ...r }));
          const messageSnapshot = { ...messages };
          const tx = {
            agentToolCall: {
              updateMany: jest.fn(
                ({
                  where,
                  data,
                }: {
                  where: Partial<ToolRow>;
                  data: Partial<ToolRow>;
                }) => {
                  let count = 0;
                  for (const row of rows) {
                    if (matches(row, where)) {
                      Object.assign(row, data);
                      count++;
                    }
                  }
                  return Promise.resolve({ count });
                },
              ),
            },
            agentMessage: {
              updateMany: jest.fn(
                ({
                  where,
                  data,
                }: {
                  where: {
                    id: string;
                    sessionId: string;
                    session: { restaurantId: string };
                  };
                  data: { parts: unknown };
                }) => {
                  const ok =
                    where.id in messages &&
                    !superseded.has(where.id) &&
                    where.session.restaurantId === 'r-1';
                  if (ok) messages[where.id] = data.parts;
                  return Promise.resolve({ count: ok ? 1 : 0 });
                },
              ),
            },
          };
          try {
            await new Promise((r) => setTimeout(r, 2));
            return await fn(tx);
          } catch (err) {
            rows.splice(0, rows.length, ...snapshot);
            for (const k of Object.keys(messages)) delete messages[k];
            Object.assign(messages, messageSnapshot);
            throw err;
          }
        });
        lock = run.then(
          (): void => undefined,
          (): void => undefined,
        );
        return run;
      },
    ),
  };
  return prisma;
}

const row = (toolCallId: string, extra: Partial<ToolRow> = {}): ToolRow => ({
  restaurantId: 'r-1',
  sessionId: 's-1',
  messageId: 'm-1',
  toolCallId,
  state: 'approval-requested',
  approved: null,
  approvedBy: null,
  ...extra,
});

const claim = (
  service: AgentSessionService,
  answers: { toolCallId: string; approved: boolean }[],
  overrides: Partial<{ restaurantId: string; messageId: string }> = {},
) =>
  service.claimApprovals({
    restaurantId: 'r-1',
    sessionId: 's-1',
    messageId: 'm-1',
    userId: 'u-1',
    answers,
    parts: [{ type: 'text', text: 'answered' }],
    answeredAt: new Date('2026-10-11T09:00:00Z'),
    ...overrides,
  });

describe('AgentSessionService.claimApprovals (BE-AI-01)', () => {
  it('moves the row to approval-responded and writes the answered turn', async () => {
    const rows = [row('c-1')];
    const messages: Record<string, unknown> = { 'm-1': [] };
    const service = new AgentSessionService(
      fakePrisma(rows, messages) as never,
    );

    await claim(service, [{ toolCallId: 'c-1', approved: true }]);

    expect(rows[0]).toMatchObject({
      state: 'approval-responded',
      approved: true,
      approvedBy: 'u-1',
    });
    expect(messages['m-1']).toEqual([{ type: 'text', text: 'answered' }]);
  });

  it('two concurrent claims: exactly one wins, the other is NOTHING_TO_RESUME', async () => {
    const rows = [row('c-1')];
    const service = new AgentSessionService(
      fakePrisma(rows, { 'm-1': [] }) as never,
    );

    const results = await Promise.allSettled([
      claim(service, [{ toolCallId: 'c-1', approved: true }]),
      claim(service, [{ toolCallId: 'c-1', approved: true }]),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(lost?.reason).toBeInstanceOf(ConflictException);
    expect((lost?.reason as ConflictException).getResponse()).toMatchObject({
      code: 'NOTHING_TO_RESUME',
    });
  });

  it('a partial claim rolls back: no row moves unless all do', async () => {
    const rows = [row('c-1'), row('c-2', { state: 'approval-responded' })];
    const service = new AgentSessionService(
      fakePrisma(rows, { 'm-1': [] }) as never,
    );

    await expect(
      claim(service, [
        { toolCallId: 'c-1', approved: true },
        { toolCallId: 'c-2', approved: true },
      ]),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rows[0].state).toBe('approval-requested');
  });

  it('a branched copy (no tool-call rows) cannot be answered', async () => {
    const service = new AgentSessionService(
      fakePrisma([], { 'm-1': [] }) as never,
    );
    await expect(
      claim(service, [{ toolCallId: 'c-1', approved: true }]),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a turn superseded by a regenerate in between cannot be claimed', async () => {
    const rows = [row('c-1')];
    const service = new AgentSessionService(
      fakePrisma(rows, { 'm-1': [] }, new Set(['m-1'])) as never,
    );
    await expect(
      claim(service, [{ toolCallId: 'c-1', approved: true }]),
    ).rejects.toBeInstanceOf(ConflictException);
    // Rolled back with the message write: the row is still pending.
    expect(rows[0].state).toBe('approval-requested');
  });

  it('scopes the claim to the tenant: another business matches nothing', async () => {
    const rows = [row('c-1')];
    const service = new AgentSessionService(
      fakePrisma(rows, { 'm-1': [] }) as never,
    );
    await expect(
      claim(service, [{ toolCallId: 'c-1', approved: true }], {
        restaurantId: 'r-2',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rows[0].state).toBe('approval-requested');
  });
});
