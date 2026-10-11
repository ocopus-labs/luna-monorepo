import type { APIRoute } from 'astro';
import { llmsFullTxt } from '../lib/llms';
import { llmsInput, llmsPages } from '../lib/llms-data';

/** /llms-full.txt: llms.txt plus the text of every content page. */
export const GET: APIRoute = async () =>
  new Response(llmsFullTxt(await llmsInput(), await llmsPages()), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
