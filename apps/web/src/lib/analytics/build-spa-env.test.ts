import { describe, expect, it } from 'vitest';
import { spaPosthogProblem } from '../../../scripts/posthog-env.mjs';

describe('build-spa: product analytics host (PostHog plan §1.8)', () => {
  it('is fine with analytics off, or with an absolute https host', () => {
    expect(spaPosthogProblem({})).toBeNull();
    expect(spaPosthogProblem({ PUBLIC_POSTHOG_HOST: '' })).toBeNull();
    expect(
      spaPosthogProblem({
        PUBLIC_POSTHOG_KEY: 'phc_x',
        PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com/',
      }),
    ).toBeNull();
  });

  it.each([
    '',
    '/ingest',
    'http://eu.i.posthog.com',
    'https://eu.i.posthog.com/ingest',
    'eu.i.posthog.com',
  ])('fails a key with host %j', (host) => {
    expect(spaPosthogProblem({ PUBLIC_POSTHOG_KEY: 'phc_x', PUBLIC_POSTHOG_HOST: host })).toMatch(
      /PUBLIC_POSTHOG_HOST/,
    );
  });
});
