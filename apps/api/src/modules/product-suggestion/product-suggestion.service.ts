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
import { MediaService } from 'src/modules/media';
import {
  OPEN_FACTS_SOURCES,
  isOpenFactsImage,
  type OpenFactsSource,
  type ProductSuggestion,
} from './open-facts';
import { askSource, downloadPhoto, type SourceAnswer } from './open-facts-http';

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

/** Who asks about which code (the code as scanned or typed). */
export interface SuggestionAsk {
  readonly businessId: string;
  readonly code: string;
}

/** A lookup that may go out: the code is a suggestible GTIN. */
interface Lookup {
  readonly businessId: string;
  readonly gtin: string;
}

interface CachedAnswer {
  readonly s: ProductSuggestion | null;
}

type ThrottleRecord = Awaited<ReturnType<ThrottlerStorage['increment']>>;

const cacheKey = (l: Lookup) => `product-suggestion:v2:${l.gtin}`;
const budgetKey = (l: Lookup) => `product-suggestion:biz:${l.businessId}`;
const isOn = (v: string | undefined) => ['1', 'true', 'on'].includes(v ?? '');

function rateLimited(record: ThrottleRecord): HttpException {
  const seconds = record.timeToBlockExpire || record.timeToExpire || 1;
  const retryAfter = Math.max(1, Math.ceil(seconds));
  return new HttpException(
    {
      code: 'RATE_LIMITED',
      message: `Too many barcode lookups. Try again in ${retryAfter}s.`,
      retryAfter,
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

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
 * - 60 outbound lookups (and photo copies) per business an hour (cache
 *   hits are free), on the throttler's storage, so it holds across
 *   instances.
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

  private setting(name: string): string | undefined {
    return this.config.get<string>(name)?.trim() || undefined;
  }

  /** `Luna/<version> (<contact>)`, as the Open Food Facts API asks. */
  userAgent(): string {
    const version = this.setting('APP_VERSION') ?? '1.0';
    const contact =
      this.setting('PRODUCT_LOOKUP_CONTACT') ??
      this.setting('SUPPORT_EMAIL') ??
      PLACEHOLDER_SUPPORT_EMAIL;
    return `Luna/${version} (${contact})`;
  }

  /** The lookup for `ask`, or null when it may not go out (off, or not a GTIN we look up). */
  private lookupOf(ask: SuggestionAsk): Lookup | null {
    if (isOn(this.setting('PRODUCT_LOOKUP_OFF'))) return null;
    const gtin = suggestibleGtin(ask.code);
    return gtin ? { businessId: ask.businessId, gtin } : null;
  }

  /** The suggestion for the code, or `null` (none, skipped, or off). */
  async suggest(ask: SuggestionAsk): Promise<ProductSuggestion | null> {
    const lookup = this.lookupOf(ask);
    return lookup ? this.suggestFor(lookup) : null;
  }

  private async suggestFor(lookup: Lookup): Promise<ProductSuggestion | null> {
    const cached = await this.readCache(lookup);
    if (cached !== undefined) return cached;
    await this.spendLookup(lookup);
    const running = this.inFlight.get(lookup.gtin);
    if (running !== undefined) return running;
    const next = this.lookUp(lookup).finally(() =>
      this.inFlight.delete(lookup.gtin),
    );
    this.inFlight.set(lookup.gtin, next);
    return next;
  }

  /**
   * The suggestion's photo, copied into our storage through the catalog
   * upload path (the item is being saved with it). Only a photo on the
   * source's own image host is fetched: the URL comes from our cached
   * answer, never from the request, and is checked again here.
   */
  async copyPhoto(
    ask: SuggestionAsk,
  ): Promise<{ url: string; credit: string }> {
    const lookup = this.lookupOf(ask);
    const found = lookup ? await this.suggestedPhoto(lookup) : null;
    if (!lookup || !found) {
      throw new NotFoundException('There is no suggested photo for this code.');
    }
    // A copy is a download and an upload: it counts against the business's
    // hourly budget even when the answer came from the cache.
    await this.spendLookup(lookup);
    const url = await this.storePhoto(found.imageUrl);
    const { credit } = found.suggestion;
    return { url, credit: `${credit.text}, ${credit.license}` };
  }

  /** The suggestion and its photo URL, when it has one on a source image host. */
  private async suggestedPhoto(
    lookup: Lookup,
  ): Promise<{ suggestion: ProductSuggestion; imageUrl: string } | null> {
    const suggestion = await this.suggestFor(lookup);
    const imageUrl = suggestion?.imageUrl ?? '';
    return suggestion && isOpenFactsImage(imageUrl)
      ? { suggestion, imageUrl }
      : null;
  }

  /** Download the photo and store it through the catalog upload; our URL. */
  private async storePhoto(imageUrl: string): Promise<string> {
    const photo = await downloadPhoto({
      url: imageUrl,
      userAgent: this.userAgent(),
      timeoutMs: PHOTO_TIMEOUT_MS,
    });
    if (photo.kind === 'failed') {
      this.logger.warn(`product photo copy failed reason=${photo.reason}`);
      throw new NotFoundException('The suggested photo could not be fetched.');
    }
    const stored = await this.media.uploadImage(
      { buffer: photo.buffer, size: photo.buffer.length },
      'catalog',
    );
    return stored.url;
  }

  private async readCache(
    lookup: Lookup,
  ): Promise<ProductSuggestion | null | undefined> {
    try {
      const hit = await this.cache.get<CachedAnswer>(cacheKey(lookup));
      return hit && typeof hit === 'object' && 's' in hit ? hit.s : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeCache(answer: {
    lookup: Lookup;
    suggestion: ProductSuggestion | null;
  }): Promise<void> {
    try {
      await this.cache.set(
        cacheKey(answer.lookup),
        { s: answer.suggestion },
        SUGGESTION_CACHE_TTL_MS,
      );
    } catch {
      // A cache failure only costs a repeat lookup.
    }
  }

  /** One outbound call from this business's hourly budget, or 429. */
  private async spendLookup(lookup: Lookup): Promise<void> {
    let record: ThrottleRecord;
    try {
      record = await this.storage.increment(
        budgetKey(lookup),
        HOUR_MS,
        LOOKUPS_PER_HOUR,
        HOUR_MS,
        'product-suggestion',
      );
    } catch {
      return; // Fails open, like the throttler.
    }
    if (record.isBlocked) throw rateLimited(record);
  }

  private async lookUp(lookup: Lookup): Promise<ProductSuggestion | null> {
    const deadline = Date.now() + LOOKUP_BUDGET_MS;
    let failed = false;
    for (const source of OPEN_FACTS_SOURCES) {
      const left = deadline - Date.now();
      if (left < MIN_SOURCE_MS) {
        failed = true;
        break;
      }
      const answer = await this.ask(source, {
        gtin: lookup.gtin,
        timeoutMs: Math.min(SOURCE_TIMEOUT_MS, left),
      });
      if (answer.kind === 'hit') {
        await this.writeCache({ lookup, suggestion: answer.suggestion });
        return answer.suggestion;
      }
      failed ||= answer.kind === 'error';
    }
    // "Not found" is only remembered when every source said so.
    if (!failed) await this.writeCache({ lookup, suggestion: null });
    return null;
  }

  private async ask(
    source: OpenFactsSource,
    q: { gtin: string; timeoutMs: number },
  ): Promise<SourceAnswer> {
    const started = Date.now();
    const answer = await askSource({
      source,
      code: q.gtin,
      userAgent: this.userAgent(),
      timeoutMs: q.timeoutMs,
    });
    this.logger.log(
      `product lookup source=${source.id} outcome=${answer.kind} ms=${Date.now() - started}`,
    );
    return answer;
  }
}
