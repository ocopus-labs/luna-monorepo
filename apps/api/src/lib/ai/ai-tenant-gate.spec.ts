import {
  aiTenantEnabled,
  disclosedProviders,
  gateProviders,
} from './ai-tenant-gate';

/** Compliance PR-1: the assistant's server-side kill switch fails closed. */
describe('ai tenant gate', () => {
  const providers = [
    { slug: 'groq' },
    { slug: 'cerebras' },
    { slug: 'openrouter' },
  ];

  it('is off for every business when nothing is set', () => {
    expect(aiTenantEnabled('b-1', {})).toBe(false);
    expect(gateProviders('b-1', providers, {})).toEqual([]);
  });

  it('enables listed businesses or all, case-insensitively for "all"', () => {
    expect(aiTenantEnabled('b-1', { AI_TENANT_ENABLE: 'b-2, b-1' })).toBe(true);
    expect(aiTenantEnabled('b-3', { AI_TENANT_ENABLE: 'b-2,b-1' })).toBe(false);
    expect(aiTenantEnabled('b-3', { AI_TENANT_ENABLE: 'ALL' })).toBe(true);
  });

  it('uses only providers named in the privacy notice', () => {
    const env = {
      AI_TENANT_ENABLE: 'all',
      AI_PROVIDERS_DISCLOSED: 'Groq,cerebras',
    };
    expect(disclosedProviders(env)).toEqual(new Set(['groq', 'cerebras']));
    expect(gateProviders('b-1', providers, env).map((p) => p.slug)).toEqual([
      'groq',
      'cerebras',
    ]);
    expect(
      gateProviders('b-1', providers, { AI_TENANT_ENABLE: 'all' }),
    ).toEqual([]);
  });

  it('the dev/test fake bypasses it (it sends nothing anywhere), never in production', () => {
    expect(
      aiTenantEnabled('b-1', { AI_PROVIDER_FAKE: '1', NODE_ENV: 'test' }),
    ).toBe(true);
    expect(
      gateProviders('b-1', providers, {
        AI_PROVIDER_FAKE: '1',
        NODE_ENV: 'test',
      }),
    ).toHaveLength(3);
    expect(
      aiTenantEnabled('b-1', { AI_PROVIDER_FAKE: '1', NODE_ENV: 'production' }),
    ).toBe(false);
  });
});
