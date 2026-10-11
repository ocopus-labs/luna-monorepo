jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => {},
  Session: () => () => {},
  Roles: () => () => {},
}));
jest.mock('./dodo.service', () => ({ DodoService: class DodoService {} }));

import { Logger, UnauthorizedException } from '@nestjs/common';
import { DodoWebhookController } from './dodo-webhook.controller';

/**
 * `POST /webhook/dodo` (platform-admin brief §5): verify, claim atomically,
 * answer 200 / 409 (in flight) / 500 (transient). The handler itself is
 * covered by billing-webhook.service.spec.ts.
 */
const makeRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  res.status = jest.fn().mockReturnValue(res);
  return res;
};

const payload = {
  type: 'subscription.active',
  timestamp: '2026-10-20T10:00:00Z',
  data: {},
};

function setup(opts: { verify?: () => unknown } = {}) {
  const dodo = {
    verifyAndUnwrapWebhook: jest.fn(opts.verify ?? (() => payload)),
  };
  const webhooks = {
    claim: jest.fn().mockResolvedValue({ kind: 'claimed', id: 'we-1' }),
    process: jest.fn().mockResolvedValue('processed'),
  };
  const controller = new DodoWebhookController(
    dodo as never,
    webhooks as never,
  );
  const call = (req: any = { rawBody: '{}' }) => {
    const res = makeRes();
    return controller
      .handleWebhook('wh-1', 'sig', 'ts', req, res)
      .then(() => res);
  };
  return { dodo, webhooks, call };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('DodoWebhookController — signature gate', () => {
  it('rejects when the raw body was not preserved by the middleware', async () => {
    const t = setup();
    await expect(t.call({})).rejects.toThrow(UnauthorizedException);
    expect(t.webhooks.claim).not.toHaveBeenCalled();
  });

  it('rejects when signature verification throws (fail closed)', async () => {
    const t = setup({
      verify: () => {
        throw new Error('bad sig');
      },
    });
    await expect(t.call()).rejects.toThrow(UnauthorizedException);
    expect(t.webhooks.claim).not.toHaveBeenCalled();
  });
});

describe('DodoWebhookController — claim and response', () => {
  it('claims by webhook-id and answers 200 with the outcome', async () => {
    const t = setup();
    const res = await t.call();
    expect(t.webhooks.claim).toHaveBeenCalledWith('wh-1', payload);
    expect(t.webhooks.process).toHaveBeenCalledWith('we-1');
    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'processed',
    });
  });

  it('an already-finished event answers 200 without running the handler', async () => {
    const t = setup();
    t.webhooks.claim.mockResolvedValue({ kind: 'done', status: 'processed' });
    const res = await t.call();
    expect(t.webhooks.process).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'processed',
    });
  });

  it('an event another worker holds answers 409 so Dodo retries later', async () => {
    const t = setup();
    t.webhooks.claim.mockResolvedValue({ kind: 'in_flight' });
    const res = await t.call();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(t.webhooks.process).not.toHaveBeenCalled();
  });

  it('a transient failure answers 500 so Dodo retries', async () => {
    const t = setup();
    t.webhooks.process.mockRejectedValue(new Error('connect ETIMEDOUT'));
    const res = await t.call();
    expect(res.status).toHaveBeenCalledWith(500);
  });

  it('a permanent problem is acknowledged (needs_attention, 200)', async () => {
    const t = setup();
    t.webhooks.process.mockResolvedValue('needs_attention');
    const res = await t.call();
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'needs_attention',
    });
  });
});
