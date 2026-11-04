import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { getStorageToken, type ThrottlerStorage } from '@nestjs/throttler';
import type { Cache } from 'cache-manager';
import { suggestibleGtin } from '@ocopus/domain';
import { PLACEHOLDER_SUPPORT_EMAIL } from 'src/lib/branding/brand';
import { MAX_IMAGE_BYTES, MediaService } from 'src/modules/media';
import {
  OPEN_FACTS_SOURCES,
  isOpenFactsImage,
  productUrl,
  suggestionFrom,
  type OpenFactsSource,
  type ProductSuggestion,
} from './open-facts';

/** A code's answer (found or not) is kept this long, for every business. */
export const SUGGESTION_CACHE_TTL_MS = 7 * 86_400_000;
/** Per source. */
export const SOURCE_TIMEOUT_MS = 3_000;
/** For the whole chain of sources. */
export const LOOKUP_BUDGET_MS = 5_000;
/** A source isn't asked with less time than this left. */
const MIN_SOURCE_MS = 250;
/** Outbound lookups (cache misses) per business per hour. */
export const LOOKUPS_PER_HOUR = 60;
const HOUR_MS = 3_600_000;
/** Downloading the photo when the item is saved with it. */
export const PHOTO_TIMEOUT_MS = 8_000;

const cacheKey = (code: string) => `product-suggestion:v2:${code}`;

interface CachedAnswer {
  readonly s: ProductSuggestion | null;
}

type SourceAnswer =
  | { kind: 'hit'; suggestion: ProductSuggestion }
  | { kind: 'miss' }
  | { kind: 'error' };

/**
 * Product details from a scanned barcode (scan-product-suggestion): the
 * Open Food Facts family, asked in turn, for a valid, non-in-store GTIN.
 *
 * - Only the code leaves: no business, person or session data, and a
 *   descriptive User-Agent as the sources ask.
 * - 3 s per source, about 5 s in all; a source that fails is skipped.
 * - Answers (found or not) are cached 7 days per code in the app cache
 *   (Redis when `REDIS_URL` is set), shared by every business: the data
 *   is public. A chain where a source failed isn't cached as "not found".
 * - 60 outbound lookups per business an hour (cache hits are free), on the
 *   throttler's storage, so it holds across instances.
 * - `PRODUCT_LOOKUP_OFF=1` turns it off: nothing is looked up.
 * - Logs carry the source, the outcome and the time, never the business
 *   or the person asking.
 */
@Injectable()
export class ProductSuggestionService {
  private readonly logger = new Logger(ProductSuggestionService.name);
  private readonly inFlight = new Map<
    string,
    Promise<ProductSuggestion | null>
  >();

  constructor(
    private readonly config: ConfigService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    @Inject(getStorageToken()) private readonly storage: ThrottlerStorage,
    private readonly media: MediaService,
  ) {}

  private get off(): boolean {
    const v = this.config.get<string>('PRODUCT_LOOKUP_OFF')?.trim();
    return v === '1' || v === 'true' || v === 'on';
  }

  /** `Luna/<version> (<contact>)`, as the Open Food Facts API asks. */
  userAgent(): string {
    const version = this.config.get<string>('APP_VERSION')?.trim() || '1.0';
    const contact =
      this.config.get<string>('PRODUCT_LOOKUP_CONTACT')?.trim() ||
      this.config.get<string>('SUPPORT_EMAIL')?.trim() ||
      PLACEHOLDER_SUPPORT_EMAIL;
    return `Luna/${version} (${contact})`;
  }

  /** The suggestion for `rawCode`, or `null` (none, skipped, or off). */
  async suggest(
    businessId: string,
    rawCode: string,
  ): Promise<ProductSuggestion | null> {
    if (this.off) return null;
    const code = suggestibleGtin(rawCode);
    if (!code) return null;

    const cached = await this.readCache(code);
    if (cached !== undefined) return cached;

    await this.spendLookup(businessId);
    const running = this.inFlight.get(code);
    if (running !== undefined) return running;
    const lookup = this.lookUp(code).finally(() => this.inFlight.delete(code));
    this.inFlight.set(code, lookup);
    return lookup;
  }

  /**
   * The suggestion's photo, copied into our storage through the catalog
   * upload path (the item is being saved with it). Only a photo on the
   * source's own image host is fetched: the URL comes from our cached
   * answer, never from the request.
   */
  async copyPhoto(
    businessId: string,
    rawCode: string,
  ): Promise<{ url: string; credit: string }> {
    const suggestion = await this.suggest(businessId, rawCode);
    // Checked again here, not only when the answer was parsed: the URL is
    // read back from the shared cache.
    if (!suggestion?.imageUrl || !isOpenFactsImage(suggestion.imageUrl)) {
      throw new NotFoundException('There is no suggested photo for this code.');
    }
    // A copy is a download and an upload: it counts against the business's
    // hourly budget even when the answer came from the cache.
    await this.spendLookup(businessId);
    const buffer = await this.download(suggestion.imageUrl);
    const stored = await this.media.uploadImage(
      { buffer, size: buffer.length },
      'catalog',
    );
    return {
      url: stored.url,
      credit: `${suggestion.credit.text}, ${suggestion.credit.license}`,
    };
  }

  private async readCache(
    code: string,
  ): Promise<ProductSuggestion | null | undefined> {
    try {
      const hit = await this.cache.get<CachedAnswer>(cacheKey(code));
      return hit && typeof hit === 'object' && 's' in hit ? hit.s : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeCache(
    code: string,
    s: ProductSuggestion | null,
  ): Promise<void> {
    try {
      await this.cache.set(cacheKey(code), { s }, SUGGESTION_CACHE_TTL_MS);
    } catch {
      // A cache failure only costs a repeat lookup.
    }
  }

  /** One outbound lookup from this business's hourly budget, or 429. */
  private async spendLookup(businessId: string): Promise<void> {
    let record: Awaited<ReturnType<ThrottlerStorage['increment']>>;
    try {
      record = await this.storage.increment(
        `product-suggestion:biz:${businessId}`,
        HOUR_MS,
        LOOKUPS_PER_HOUR,
        HOUR_MS,
        'product-suggestion',
      );
    } catch {
      return; // Fails open, like the throttler.
    }
    if (!record.isBlocked) return;
    const retryAfter = Math.max(
      1,
      Math.ceil(record.timeToBlockExpire || record.timeToExpire || 1),
    );
    throw new HttpException(
      {
        code: 'RATE_LIMITED',
        message: `Too many barcode lookups. Try again in ${retryAfter}s.`,
        retryAfter,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async lookUp(code: string): Promise<ProductSuggestion | null> {
    const deadline = Date.now() + LOOKUP_BUDGET_MS;
    let failed = false;
    for (const source of OPEN_FACTS_SOURCES) {
      const left = deadline - Date.now();
      if (left < MIN_SOURCE_MS) {
        failed = true;
        break;
      }
      const answer = await this.ask(
        source,
        code,
        Math.min(SOURCE_TIMEOUT_MS, left),
      );
      if (answer.kind === 'hit') {
        await this.writeCache(code, answer.suggestion);
        return answer.suggestion;
      }
      if (answer.kind === 'error') failed = true;
    }
    // "Not found" is only remembered when every source said so.
    if (!failed) await this.writeCache(code, null);
    return null;
  }

  private async ask(
    source: OpenFactsSource,
    code: string,
    timeoutMs: number,
  ): Promise<SourceAnswer> {
    const started = Date.now();
    const done = (answer: SourceAnswer): SourceAnswer => {
      this.logger.log(
        `product lookup source=${source.id} outcome=${answer.kind} ms=${Date.now() - started}`,
      );
      return answer;
    };
    try {
      const res = await fetch(productUrl(source, code), {
        headers: { 'User-Agent': this.userAgent(), Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      if (res.status === 404) return done({ kind: 'miss' });
      if (!res.ok) return done({ kind: 'error' });
      const suggestion = suggestionFrom(source, code, await res.json());
      return done(suggestion ? { kind: 'hit', suggestion } : { kind: 'miss' });
    } catch {
      return done({ kind: 'error' });
    }
  }

  /** The photo's bytes; one retry after a network error or a 5xx. */
  private async download(url: string): Promise<Buffer> {
    let reason = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          headers: { 'User-Agent': this.userAgent() },
          signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
          redirect: 'error',
        });
      } catch (e) {
        reason =
          e instanceof Error && e.name === 'TimeoutError'
            ? 'timeout'
            : 'network';
        continue;
      }
      if (res.status >= 500) {
        reason = `status_${res.status}`;
        continue;
      }
      if (!res.ok) {
        reason = `status_${res.status}`;
        break;
      }
      const declared = Number(res.headers.get('content-length') ?? 0);
      const buffer =
        declared > MAX_IMAGE_BYTES
          ? null
          : Buffer.from(await res.arrayBuffer());
      if (buffer && buffer.length && buffer.length <= MAX_IMAGE_BYTES)
        return buffer;
      reason = 'size';
      break;
    }
    this.logger.warn(`product photo copy failed reason=${reason}`);
    throw new NotFoundException('The suggested photo could not be fetched.');
  }
}
