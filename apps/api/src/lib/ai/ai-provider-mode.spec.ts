import {
  assertAiProviderEnv,
  isFakeAiActive,
  realAiProviderConfigured,
  REAL_AI_PROVIDER_ENV_VARS,
  wantsFakeAi,
} from './ai-provider-mode';
import {
  AI_PROVIDERS,
  CF_ACCOUNT_ENV,
  CF_GATEWAY_ENV,
} from 'src/modules/ai/provider-registry';

describe('AI provider mode (fake provider boot rules)', () => {
  it('reads AI_PROVIDER_FAKE', () => {
    expect(wantsFakeAi({ AI_PROVIDER_FAKE: '1' })).toBe(true);
    expect(wantsFakeAi({ AI_PROVIDER_FAKE: 'true' })).toBe(true);
    expect(wantsFakeAi({ AI_PROVIDER_FAKE: '0' })).toBe(false);
    expect(wantsFakeAi({})).toBe(false);
  });

  it('is never active in production', () => {
    expect(
      isFakeAiActive({ AI_PROVIDER_FAKE: '1', NODE_ENV: 'development' }),
    ).toBe(true);
    expect(
      isFakeAiActive({ AI_PROVIDER_FAKE: '1', NODE_ENV: 'production' }),
    ).toBe(false);
  });

  it('refuses to boot with the fake in production', () => {
    expect(() =>
      assertAiProviderEnv({ AI_PROVIDER_FAKE: '1', NODE_ENV: 'production' }),
    ).toThrow(/AI_PROVIDER_FAKE is set under NODE_ENV=production/);
  });

  it('refuses to boot with a real provider configured under NODE_ENV=test', () => {
    expect(() =>
      assertAiProviderEnv({ NODE_ENV: 'test', GROQ_API_KEY: 'k' }),
    ).toThrow(/real AI provider is configured under NODE_ENV=test/);
    expect(() =>
      assertAiProviderEnv({
        NODE_ENV: 'test',
        AI_PROVIDER_FAKE: '1',
        CF_AI_GATEWAY_ACCOUNT_ID: 'a',
      }),
    ).toThrow(/CF_AI_GATEWAY_ACCOUNT_ID/);
  });

  it('boots in the normal cases', () => {
    expect(() =>
      assertAiProviderEnv({ NODE_ENV: 'test', AI_PROVIDER_FAKE: '1' }),
    ).not.toThrow();
    expect(() =>
      assertAiProviderEnv({ NODE_ENV: 'production', GROQ_API_KEY: 'k' }),
    ).not.toThrow();
    expect(() =>
      assertAiProviderEnv({ NODE_ENV: 'development', AI_PROVIDER_FAKE: '1' }),
    ).not.toThrow();
  });

  it('this process (jest, NODE_ENV=test) has no real provider configured', () => {
    expect(realAiProviderConfigured(process.env)).toEqual([]);
  });

  it('knows every env var the provider registry reads', () => {
    const registry = [
      CF_ACCOUNT_ENV,
      CF_GATEWAY_ENV,
      ...AI_PROVIDERS.map((p) => p.envVar),
    ].sort();
    expect([...REAL_AI_PROVIDER_ENV_VARS].sort()).toEqual(registry);
  });
});
