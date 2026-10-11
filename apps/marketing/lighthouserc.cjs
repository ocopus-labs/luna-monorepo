/**
 * Lighthouse CI (marketing-brief §3.6): mobile (Lighthouse's default Moto G
 * Power profile, slow 4G, 4x CPU) on the built dist/. Budgets from the brief.
 * Run after a build: `pnpm --filter marketing lhci`.
 */
module.exports = {
  ci: {
    collect: {
      staticDistDir: './dist',
      url: ['http://localhost/index.html', 'http://localhost/pricing.html'],
      numberOfRuns: 3,
      settings: { chromeFlags: '--headless=new' },
    },
    assert: {
      assertMatrix: [
        {
          matchingUrlPattern: '.*/index\.html$',
          assertions: {
            'categories:performance': ['error', { minScore: 0.9 }],
            'categories:accessibility': ['error', { minScore: 0.95 }],
            'categories:seo': ['error', { minScore: 0.9 }],
            'largest-contentful-paint': ['error', { maxNumericValue: 2000 }],
            'cumulative-layout-shift': ['error', { maxNumericValue: 0.02 }],
            'total-blocking-time': ['error', { maxNumericValue: 150 }],
          },
        },
        {
          matchingUrlPattern: '.*/pricing\.html$',
          assertions: {
            'categories:performance': ['error', { minScore: 0.95 }],
            'categories:accessibility': ['error', { minScore: 0.95 }],
            'largest-contentful-paint': ['error', { maxNumericValue: 1800 }],
            'cumulative-layout-shift': ['error', { maxNumericValue: 0.02 }],
            'total-blocking-time': ['error', { maxNumericValue: 50 }],
          },
        },
      ],
    },
    upload: { target: 'filesystem', outputDir: './.lighthouseci' },
  },
};
