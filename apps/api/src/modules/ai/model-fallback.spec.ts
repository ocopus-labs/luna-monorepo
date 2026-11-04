import {
  classifyModelError,
  createModelFallback,
  ModelUnavailableError,
  type FallbackCandidate,
  type SpecModel,
} from './model-fallback';
import {
  isModelUnavailable,
  modelUnavailablePart,
  streamErrorText,
} from '../agent/stream-error';

/** An SDK `APICallError`, structurally (the class is ESM-only). */
function apiError(statusCode: number | undefined, responseBody = '') {
  return Object.assign(new Error('provider said no'), {
    name: 'AI_APICallError',
    statusCode,
    responseBody,
    isRetryable: statusCode === 429 || (statusCode ?? 0) >= 500,
  });
}

const DATA_POLICY_404 = apiError(
  404,
  '{"error":{"message":"No endpoints found matching your data policy (Zero data retention).","code":404}}',
);

function candidate(
  modelId: string,
  doStream: jest.Mock,
): FallbackCandidate & { doStream: jest.Mock } {
  return {
    providerSlug: 'openrouter',
    modelId,
    model: { doStream, doGenerate: jest.fn() } as unknown as SpecModel,
    doStream,
  };
}

type WrapStream = (o: {
  doStream: () => PromiseLike<unknown>;
  params: unknown;
}) => Promise<unknown>;

describe('classifyModelError', () => {
  it('tells the OpenRouter data-policy 404 from a plain missing model', () => {
    expect(classifyModelError(DATA_POLICY_404)).toBe('data-policy');
    expect(classifyModelError(apiError(404, 'No such model'))).toBe(
      'not-found',
    );
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [402, 'credits'],
    [429, 'rate-limited'],
    [400, 'bad-request'],
    [503, 'upstream'],
    [undefined, 'network'],
  ])('status %s → %s', (status, reason) => {
    expect(classifyModelError(apiError(status))).toBe(reason);
  });

  it('looks under the SDK RetryError', () => {
    const retry = Object.assign(new Error('retried'), {
      name: 'AI_RetryError',
      lastError: apiError(429),
    });
    expect(classifyModelError(retry)).toBe('rate-limited');
  });

  it('is not a provider failure for aborts and our own bugs', () => {
    expect(
      classifyModelError(Object.assign(new Error('x'), { name: 'AbortError' })),
    ).toBeNull();
    expect(classifyModelError(new TypeError('boom'))).toBeNull();
  });
});

describe('createModelFallback', () => {
  it('hands the same params to the next model when the first refuses before streaming', async () => {
    const first = candidate('stealth/crouton-alpha', jest.fn());
    const second = candidate(
      'openrouter/free',
      jest.fn().mockResolvedValue('stream-2'),
    );
    const onFailure = jest.fn();
    const onSuccess = jest.fn();
    const mw = createModelFallback([first, second], { onFailure, onSuccess });
    const params = { prompt: '[PHONE_ab12cd34] masked' };

    const out = await (mw.wrapStream as unknown as WrapStream)({
      doStream: () => Promise.reject(DATA_POLICY_404),
      params,
    });

    expect(out).toBe('stream-2');
    expect(second.doStream).toHaveBeenCalledWith(params);
    expect(onFailure).toHaveBeenCalledWith(first, 'data-policy');
    expect(onSuccess).toHaveBeenCalledWith(second);
  });

  it('stays on the model that answered for later steps of the turn', async () => {
    const first = candidate('a', jest.fn());
    const second = candidate('b', jest.fn().mockResolvedValue('ok'));
    const mw = createModelFallback([first, second], { onFailure: jest.fn() });
    const wrap = mw.wrapStream as unknown as WrapStream;
    const failingFirst = jest.fn(() => Promise.reject(apiError(429)));

    await wrap({ doStream: failingFirst, params: {} });
    await wrap({ doStream: failingFirst, params: {} });

    expect(failingFirst).toHaveBeenCalledTimes(1);
    expect(second.doStream).toHaveBeenCalledTimes(2);
  });

  it('throws ModelUnavailableError when every model refuses, coded for the client', async () => {
    const first = candidate('a', jest.fn());
    const mw = createModelFallback([first], { onFailure: jest.fn() });

    const err = await (mw.wrapStream as unknown as WrapStream)({
      doStream: () => Promise.reject(DATA_POLICY_404),
      params: {},
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect((err as ModelUnavailableError).isRetryable).toBe(false);
    // Not PROVIDER_ERROR: the client must not show "Interrupted… Regenerate".
    expect(JSON.parse(streamErrorText(err))).toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
  });

  it('rethrows a non-provider error untouched (no fallback on our own bugs)', async () => {
    const second = candidate('b', jest.fn());
    const mw = createModelFallback([candidate('a', jest.fn()), second], {
      onFailure: jest.fn(),
    });
    const bug = new TypeError('boom');

    await expect(
      (mw.wrapStream as unknown as WrapStream)({
        doStream: () => Promise.reject(bug),
        params: {},
      }),
    ).rejects.toBe(bug);
    expect(second.doStream).not.toHaveBeenCalled();
  });
});

describe('MODEL_UNAVAILABLE on the turn', () => {
  it('is recognised under the SDK RetryError too', () => {
    const inner = new ModelUnavailableError('rate-limited', 1);
    const retry = Object.assign(new Error('retried'), {
      name: 'AI_RetryError',
      lastError: inner,
    });
    expect(isModelUnavailable(inner)).toBe(true);
    expect(isModelUnavailable(retry)).toBe(true);
    expect(isModelUnavailable(new Error('x'))).toBe(false);
  });

  it('persists a coded part so a reopened thread explains the empty answer', () => {
    expect(modelUnavailablePart()).toMatchObject({
      type: 'data-turn-error',
      data: { code: 'MODEL_UNAVAILABLE' },
    });
  });
});
