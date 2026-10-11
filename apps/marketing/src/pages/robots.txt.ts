import type { APIRoute } from 'astro';
import { BRAND, CONFIG } from '../lib/config';

/**
 * robots.txt (marketing-brief §3.1). Production allows everyone, and names
 * the reputable search, user-triggered and training crawlers explicitly so
 * the policy is visible: this is a public marketing site that wants to be
 * found and cited. To stop model training only, give the training tokens
 * (GPTBot, ClaudeBot, Google-Extended, Applebot-Extended) their own
 * `Disallow: /` group; search and assistant answers are unaffected.
 * Staging/preview builds (PUBLIC_NOINDEX) disallow everything.
 */
export const AI_AGENTS = [
  // Search and answers
  'Googlebot',
  'Bingbot',
  'OAI-SearchBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'Applebot',
  // Fetches a person asked an assistant to make
  'ChatGPT-User',
  'Claude-User',
  'Perplexity-User',
  // Model training (a policy choice; see the brief)
  'GPTBot',
  'ClaudeBot',
  'Google-Extended',
  'Applebot-Extended',
] as const;

export function robotsTxt(noindex: boolean, siteUrl: string): string {
  if (noindex) return 'User-agent: *\nDisallow: /\n';
  const named = AI_AGENTS.map((a) => `User-agent: ${a}`).join('\n');
  return `# Public marketing site: crawling and citation welcome.\n${named}\nAllow: /\n\nUser-agent: *\nAllow: /\n\nSitemap: ${new URL('/sitemap-index.xml', siteUrl).toString()}\n`;
}

export const GET: APIRoute = () =>
  new Response(robotsTxt(CONFIG.noindex, BRAND.siteUrl), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
