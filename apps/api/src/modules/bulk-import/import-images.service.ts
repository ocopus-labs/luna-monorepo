import { createHash } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { HttpException, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { UnrecoverableError, type Queue } from 'bullmq';
import { v4 as uuidv4 } from 'uuid';
import {
  ImageFetchError,
  IMAGE_FETCH_LIMITS,
  safeFetchImage,
  type SafeFetchOptions,
} from 'src/lib/net';
import { IMAGE_PURPOSE_CONFIG, MediaService } from 'src/modules/media';
import { MenuService } from 'src/modules/menu';
import { PrismaService } from 'src/modules/prisma';
import type { ItemImageRequest } from './import-items';

/**
 * RX-16 (scope addition): an item import's image URL column. After a batch's
 * rows commit, one `import_image_tasks` row per item and URL list is upserted
 * (`(business_id, item_id, url_hash)` unique: the same URLs again are never
 * fetched twice; a failed one is retried by importing again) and one job per
 * pending task goes on the `import-images` queue (job id = task id).
 *
 * The job fetches with `safeFetchImage` (SSRF guard, 10 s, 10 MB, JPEG/PNG/
 * WebP/AVIF by type and bytes), uploads through `MediaService.uploadImageTo`
 * (the catalog image pipeline, Cloudinary), records the stored URL on the
 * task (a retry after that skips the fetch and the upload), then sets the
 * item's photo with `MenuService.updateItem` (the catalog write, its audit
 * row and `catalog:changed`). A photo that can't be fetched never fails the
 * row: the task ends `failed` with a code, for the Done summary.
 */
export const IMPORT_IMAGES_QUEUE = 'import-images';

export const IMPORT_IMAGE_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 15_000 },
  removeOnComplete: 500,
  removeOnFail: 1000,
};

export interface ImportImageJob {
  taskId: string;
  businessId: string;
}

export interface ImportImageStatus {
  pending: number;
  done: number;
  failed: number;
  failedRows: Array<{
    line: number;
    label: string;
    urls: string[];
    code: string;
  }>;
}

const ENQUEUE_TIMEOUT_MS = 3_000;

const hashOf = (urls: readonly string[]) =>
  createHash('sha256').update(urls.join('\n')).digest('hex');

type ImageTaskRow = NonNullable<
  Awaited<ReturnType<PrismaService['importImageTask']['findFirst']>>
>;

/** The error a job reports when no URL fetched (see `fetchAndStore`). */
function bestFetchError(errors: readonly ImageFetchError[]): ImageFetchError {
  return (
    errors.find((e) => e.retryable) ??
    errors.find((e) => e.code !== 'url_invalid') ??
    errors.at(-1) ??
    new ImageFetchError('url_invalid', false)
  );
}

/** An upload or item refusal by status: whether a retry could help. */
const HTTP_FAILURES: Record<number, { code: string; retryable: boolean }> = {
  404: { code: 'item_gone', retryable: false },
  413: { code: 'too_large', retryable: false },
  415: { code: 'wrong_type', retryable: false },
};

function failureOf(e: unknown): { code: string; retryable: boolean } {
  if (e instanceof ImageFetchError) {
    return { code: e.code, retryable: e.retryable };
  }
  if (!(e instanceof HttpException)) {
    return { code: 'upload_failed', retryable: true };
  }
  const status = e.getStatus();
  return (
    HTTP_FAILURES[status] ?? { code: 'upload_failed', retryable: status >= 500 }
  );
}

@Injectable()
export class ImportImagesService {
  private readonly logger = new Logger(ImportImagesService.name);
  /** Tests point the fetch at a local server. */
  fetchOptions: SafeFetchOptions = {};

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly menu: MenuService,
    @Optional()
    @InjectQueue(IMPORT_IMAGES_QUEUE)
    private readonly queue?: Queue,
  ) {}

  /**
   * Upsert the tasks of a committed batch; returns the ids now pending (new,
   * or failed before and asked for again). Done tasks stay done.
   */
  async upsertTasks(
    businessId: string,
    runId: string | null,
    requests: readonly ItemImageRequest[],
    userId: string,
  ): Promise<string[]> {
    if (!requests.length) return [];
    const rows = requests.map(
      (r) =>
        Prisma.sql`(${uuidv4()}, ${businessId}, ${runId}, ${r.itemId}, ${r.line}, ${r.label.slice(0, 200)},
        ${r.urls}::text[], ${hashOf(r.urls)}, ${userId}, now())`,
    );
    const out = await this.prisma.$queryRaw<{ id: string; status: string }[]>`
      INSERT INTO "import_image_tasks"
        ("id", "business_id", "run_id", "item_id", "line", "label", "urls", "url_hash", "created_by", "updated_at")
      VALUES ${Prisma.join(rows)}
      ON CONFLICT ("business_id", "item_id", "url_hash") DO UPDATE SET
        "run_id" = EXCLUDED."run_id",
        "line" = EXCLUDED."line",
        "status" = CASE WHEN "import_image_tasks"."status" = 'failed' THEN 'pending'
                        ELSE "import_image_tasks"."status" END,
        "error_code" = CASE WHEN "import_image_tasks"."status" = 'failed' THEN NULL
                            ELSE "import_image_tasks"."error_code" END,
        "attempts" = CASE WHEN "import_image_tasks"."status" = 'failed' THEN 0
                          ELSE "import_image_tasks"."attempts" END,
        "updated_at" = now()
      WHERE "import_image_tasks"."business_id" = ${businessId}
      RETURNING "id", "status"`;
    return out.filter((r) => r.status === 'pending').map((r) => r.id);
  }

  /** Put pending tasks on the queue (after commit; a queue outage leaves them pending). */
  async enqueue(
    businessId: string,
    taskIds: readonly string[],
  ): Promise<number> {
    if (!taskIds.length || !this.queue) return 0;
    try {
      const add = this.queue.addBulk(
        taskIds.map((taskId) => ({
          name: 'fetch',
          data: { taskId, businessId } satisfies ImportImageJob,
          opts: {
            ...IMPORT_IMAGE_JOB_OPTIONS,
            jobId: `import-image-${taskId}`,
          },
        })),
      );
      // A queue that doesn't answer never holds a batch's response (a
      // late failure is already reported by the timeout).
      add.catch(() => undefined);
      await Promise.race([
        add,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error('queue timeout')),
            ENQUEUE_TIMEOUT_MS,
          ),
        ),
      ]);
      return taskIds.length;
    } catch (e) {
      this.logger.warn(
        `import images: could not queue ${taskIds.length} task(s) for ${businessId}: ${(e as Error).message}`,
      );
      return 0;
    }
  }

  async status(businessId: string, runId: string): Promise<ImportImageStatus> {
    const tasks = await this.prisma.importImageTask.findMany({
      where: { businessId, runId },
      select: {
        line: true,
        label: true,
        urls: true,
        status: true,
        errorCode: true,
      },
      orderBy: { line: 'asc' },
    });
    const out: ImportImageStatus = {
      pending: 0,
      done: 0,
      failed: 0,
      failedRows: [],
    };
    for (const t of tasks) {
      if (t.status === 'done') out.done++;
      else if (t.status === 'failed') {
        out.failed++;
        out.failedRows.push({
          line: t.line,
          label: t.label,
          urls: t.urls,
          code: t.errorCode ?? 'network',
        });
      } else out.pending++;
    }
    return out;
  }

  /**
   * One job. Throws a plain error to retry (a timeout, a 5xx, the image
   * service down) and `UnrecoverableError` when trying again can't help;
   * on the last attempt, or a permanent failure, the task ends `failed`.
   */
  async process(
    job: ImportImageJob,
    attempt: number,
    maxAttempts: number,
  ): Promise<'done' | 'failed' | 'skip'> {
    const task = await this.claim(job);
    if (!task) return 'skip';
    try {
      await this.storeAndSet(task);
      return 'done';
    } catch (e) {
      return this.failed(task, e, attempt >= maxAttempts);
    }
  }

  /** The pending task, its attempt counted; null when there is nothing to do. */
  private async claim(job: ImportImageJob): Promise<ImageTaskRow | null> {
    const task = await this.prisma.importImageTask.findFirst({
      where: { id: job.taskId, businessId: job.businessId },
    });
    if (task?.status !== 'pending') return null;
    await this.prisma.importImageTask.updateMany({
      where: { id: task.id, businessId: task.businessId },
      data: { attempts: { increment: 1 } },
    });
    return task;
  }

  /** Fetch and store (unless a retry already stored it), then set the photo. */
  private async storeAndSet(task: ImageTaskRow): Promise<void> {
    const imageUrl = task.imageUrl ?? (await this.fetchAndStore(task.urls));
    if (!task.imageUrl) {
      await this.prisma.importImageTask.updateMany({
        where: { id: task.id, businessId: task.businessId },
        data: { imageUrl },
      });
    }
    await this.menu.updateItem(
      task.businessId,
      task.itemId,
      { image: imageUrl },
      task.createdBy,
    );
    await this.finish(task, 'done', null);
  }

  private async failed(
    task: ImageTaskRow,
    e: unknown,
    last: boolean,
  ): Promise<'failed'> {
    const { code, retryable } = failureOf(e);
    if (retryable && !last) throw new Error(`retry: ${code}`, { cause: e });
    await this.finish(task, 'failed', code);
    if (!retryable && !last) throw new UnrecoverableError(code);
    return 'failed';
  }

  private async fetchOne(url: string): Promise<string> {
    const img = await safeFetchImage(url, this.fetchOptions);
    const stored = await this.media.uploadImageTo(
      { buffer: img.buffer, size: img.buffer.length, mimetype: img.type },
      IMAGE_PURPOSE_CONFIG.catalog,
      { maxBytes: IMAGE_FETCH_LIMITS.maxBytes, avif: true },
    );
    return stored.url;
  }

  /**
   * The first URL that fetches, stored through the catalog image pipeline.
   * A store (upload) failure is thrown as it is; when no URL fetches, the
   * error that may work later wins over one that never will.
   */
  private async fetchAndStore(urls: readonly string[]): Promise<string> {
    const errors: ImageFetchError[] = [];
    for (const url of urls) {
      try {
        return await this.fetchOne(url);
      } catch (e) {
        if (!(e instanceof ImageFetchError)) throw e;
        errors.push(e);
      }
    }
    throw bestFetchError(errors);
  }

  private async finish(
    task: { id: string; businessId: string },
    status: 'done' | 'failed',
    errorCode: string | null,
  ) {
    await this.prisma.importImageTask.updateMany({
      where: { id: task.id, businessId: task.businessId },
      data: { status, errorCode },
    });
  }
}
