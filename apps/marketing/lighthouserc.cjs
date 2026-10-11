/**
 * Lighthouse CI (marketing-brief §3.6): mobile (Lighthouse's default Moto G
 * Power profile, slow 4G, 4x CPU) on the built dist/. Budgets from the brief.
 * Run after a build: `pnpm --filter marketing lhci`.
 */
module.exports = {
  ci: {
    collect: {
      staticDistDir: './dist',
      // One page per template (brief §3.1): home, pricing, a feature, a use
      // case, a comparison, a guide, the glossary, the FAQ hub and a hub.
      url: [
        'http://localhost/index.html',
        'http://localhost/pricing.html',
        'http://localhost/features/pos-billing.html',
        'http://localhost/for/cafes.html',
        'http://localhost/compare/petpooja.html',
        'http://localhost/guides/gst-on-restaurant-bills.html',
        'http://localhost/glossary.html',
        'http://localhost/faq.html',
        'http://localhost/features.html',
      ],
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
        {
          // Content templates: Lighthouse ≥ 95 in every category the brief tracks.
          matchingUrlPattern: '.*/(features|for|compare|guides|glossary|faq)[^?]*\.html$',
          assertions: {
            'categories:performance': ['error', { minScore: 0.95 }],
            'categories:accessibility': ['error', { minScore: 0.95 }],
            'categories:seo': ['error', { minScore: 0.95 }],
            'categories:best-practices': ['error', { minScore: 0.95 }],
            'largest-contentful-paint': ['error', { maxNumericValue: 2000 }],
            'cumulative-layout-shift': ['error', { maxNumericValue: 0.02 }],
            'total-blocking-time': ['error', { maxNumericValue: 100 }],
          },
        },
      ],
    },
    upload: { target: 'filesystem', outputDir: './.lighthouseci' },
  },
};
