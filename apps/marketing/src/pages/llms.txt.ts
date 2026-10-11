import type { APIRoute } from 'astro';
import { llmsTxt } from '../lib/llms';
import { llmsInput } from '../lib/llms-data';

/** /llms.txt (llmstxt.org): an accurate summary, the pages and the live prices. */
export const GET: APIRoute = async () =>
  new Response(llmsTxt(await llmsInput()), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
