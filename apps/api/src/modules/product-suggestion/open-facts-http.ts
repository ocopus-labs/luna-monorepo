import { MAX_IMAGE_BYTES } from 'src/modules/media';
import {
  productUrl,
  suggestionFrom,
  type OpenFactsSource,
  type ProductSuggestion,
} from './open-facts';

/**
 * The outbound calls to the Open Food Facts family: one source asked for a
 * code, and a photo downloaded. Only the barcode and our User-Agent leave;
 * redirects are refused.
 */

export interface SourceQuestion {
  readonly source: OpenFactsSource;
  readonly code: string;
  readonly userAgent: string;
  readonly timeoutMs: number;
}

export type SourceAnswer =
  | { kind: 'hit'; suggestion: ProductSuggestion }
  | { kind: 'miss' }
  | { kind: 'error' };

/** One source's answer for a code: found, not there (404 / status 0), or failed. */
export async function askSource(q: SourceQuestion): Promise<SourceAnswer> {
  try {
    const res = await fetch(productUrl(q.source, q.code), {
      headers: { 'User-Agent': q.userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(q.timeoutMs),
      redirect: 'error',
    });
    if (res.status === 404) return { kind: 'miss' };
    if (!res.ok) return { kind: 'error' };
    const suggestion = suggestionFrom(q.source, q.code, await res.json());
    return suggestion ? { kind: 'hit', suggestion } : { kind: 'miss' };
  } catch {
    return { kind: 'error' };
  }
}

export interface PhotoRequest {
  readonly url: string;
  readonly userAgent: string;
  readonly timeoutMs: number;
}

export type PhotoResult =
  | { kind: 'ok'; buffer: Buffer }
  | { kind: 'failed'; reason: string; retry: boolean };

const failed = (reason: string, retry = false): PhotoResult => ({
  kind: 'failed',
  reason,
  retry,
});

/** The body, when it is an image of at most 5 MB. */
async function bodyWithinLimit(res: Response): Promise<PhotoResult> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_IMAGE_BYTES) return failed('size');
  const buffer = Buffer.from(await res.arrayBuffer());
  const fits = buffer.length > 0 && buffer.length <= MAX_IMAGE_BYTES;
  return fits ? { kind: 'ok', buffer } : failed('size');
}

async function fetchPhotoOnce(req: PhotoRequest): Promise<PhotoResult> {
  let res: Response;
  try {
    res = await fetch(req.url, {
      headers: { 'User-Agent': req.userAgent },
      signal: AbortSignal.timeout(req.timeoutMs),
      redirect: 'error',
    });
  } catch (e) {
    const timeout = e instanceof Error && e.name === 'TimeoutError';
    return failed(timeout ? 'timeout' : 'network', true);
  }
  if (!res.ok) return failed(`status_${res.status}`, res.status >= 500);
  return bodyWithinLimit(res);
}

/** The photo's bytes; tried once more after a network error, a timeout or a 5xx. */
export async function downloadPhoto(req: PhotoRequest): Promise<PhotoResult> {
  const first = await fetchPhotoOnce(req);
  return first.kind === 'failed' && first.retry ? fetchPhotoOnce(req) : first;
}
