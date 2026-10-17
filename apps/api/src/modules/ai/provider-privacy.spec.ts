import {
  GATEWAY_PRIVACY_HEADERS,
  gatewayHeaders,
  providerPrivacyBody,
} from './provider-registry';

/**
 * Compliance PR-1: every gateway request asks Cloudflare not to log it, and
 * OpenRouter is told to route only to endpoints that neither keep nor train
 * on prompts.
 */
describe('AI provider privacy controls', () => {
  const saved = process.env.CF_AIG_TOKEN;
  afterEach(() => {
    if (saved === undefined) delete process.env.CF_AIG_TOKEN;
    else process.env.CF_AIG_TOKEN = saved;
  });

  it('gateway requests carry the no-log header, with or without a gateway token', () => {
    delete process.env.CF_AIG_TOKEN;
    expect(gatewayHeaders()).toEqual({
      'cf-aig-collect-log': 'false',
      'cf-aig-skip-cache': 'true',
    });
    process.env.CF_AIG_TOKEN = 't';
    expect(gatewayHeaders()).toEqual({
      ...GATEWAY_PRIVACY_HEADERS,
      'cf-aig-authorization': 'Bearer t',
    });
  });

  it('OpenRouter: data_collection deny and zero data retention', () => {
    expect(providerPrivacyBody('openrouter')).toEqual({
      provider: { data_collection: 'deny', zdr: true },
    });
    expect(providerPrivacyBody('groq')).toEqual({});
    expect(providerPrivacyBody('cerebras')).toEqual({});
  });
});
