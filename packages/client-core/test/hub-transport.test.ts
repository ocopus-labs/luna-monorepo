import { describe, expect, it, vi } from 'vitest';
import { createHubFirstTransport, type SyncTransport } from '../src/outbox';

/** LAN-01: a till sends its outbox through the outlet hub when it has one. */
describe('createHubFirstTransport', () => {
  const direct = () => {
    const send = vi.fn(async () => ({ status: 200, body: { results: [], cursor: 'direct' } }));
    return { send } satisfies SyncTransport;
  };
  const body = '{"commands":[{"id":"c1"},{"id":"c2"}]}';
  const answer = '{"results":[{"id":"c1","outcome":"applied"}],"cursor":"h","receipt":{}}';
  const accept = vi.fn(async () => true);

  it('sends through the hub and reads its answer as the cloud’s once the receipt checks out', async () => {
    const d = direct();
    const hubSend = vi.fn(async () => ({ status: 200, body: answer }));
    const check = vi.fn(async () => true);
    const t = createHubFirstTransport({ sender: (b) => (b === 'b1' ? hubSend : null) }, d, check);
    const res = await t.send('b1', body);
    expect(hubSend).toHaveBeenCalledWith(body);
    // Checked against every command it sent.
    expect(check).toHaveBeenCalledWith('b1', JSON.parse(answer), ['c1', 'c2']);
    expect(res).toEqual({ status: 200, body: JSON.parse(answer) });
    expect(d.send).not.toHaveBeenCalled();
  });

  it('never trusts the hub’s word alone: a missing or bad receipt goes direct with the same bytes', async () => {
    const d = direct();
    const t = createHubFirstTransport(
      { sender: () => async () => ({ status: 200, body: answer }) },
      d,
      async () => false,
    );
    const res = await t.send('b1', body);
    expect(d.send).toHaveBeenCalledWith('b1', body);
    expect(res.body).toEqual({ results: [], cursor: 'direct' });
  });

  it('LAN-02: a held answer from the hub (it is authority) goes to the replayer as is, not direct', async () => {
    const d = direct();
    const held = JSON.stringify({
      hub: { authority: 'hub', hubDeviceId: 'h1', queued: 2 },
      results: [
        { id: 'c1', outcome: 'held' },
        { id: 'c2', outcome: 'held' },
      ],
    });
    const t = createHubFirstTransport(
      { sender: () => async () => ({ status: 202, body: held }) },
      d,
      accept,
    );
    const res = await t.send('b1', body);
    expect(res).toEqual({ status: 202, body: JSON.parse(held) });
    expect(d.send).not.toHaveBeenCalled();
    // One that doesn't cover every command sent is not trusted: direct.
    const partial = JSON.stringify({
      hub: { authority: 'hub', hubDeviceId: 'h1', queued: 1 },
      results: [{ id: 'c1', outcome: 'held' }],
    });
    const t2 = createHubFirstTransport(
      { sender: () => async () => ({ status: 202, body: partial }) },
      d,
      accept,
    );
    await t2.send('b1', body);
    expect(d.send).toHaveBeenCalledWith('b1', body);
  });

  it('goes direct with the same bytes when there is no hub', async () => {
    const d = direct();
    const t = createHubFirstTransport({ sender: () => null }, d, accept);
    await t.send('b1', body);
    expect(d.send).toHaveBeenCalledWith('b1', body);
  });

  it.each([
    [
      'the hub can’t reach the cloud',
      async () => ({ status: 503, body: '{"code":"HUB_CLOUD_UNREACHABLE"}' }),
    ],
    [
      'the cloud refused the hub',
      async () => ({ status: 502, body: '{"code":"HUB_CLOUD_REFUSED"}' }),
    ],
    ['the hub was throttled', async () => ({ status: 429, body: '{}' })],
    ['the hub’s answer is unreadable', async () => ({ status: 200, body: 'not json' })],
    ['the LAN failed', async () => Promise.reject(new Error('HUB_UNREACHABLE'))],
  ])('falls back to direct when %s', async (_label, hubSend) => {
    const d = direct();
    const t = createHubFirstTransport({ sender: () => hubSend }, d, accept);
    const res = await t.send('b1', body);
    expect(d.send).toHaveBeenCalledWith('b1', body);
    expect(res.body).toEqual({ results: [], cursor: 'direct' });
  });
});
