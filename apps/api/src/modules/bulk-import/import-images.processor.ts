import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import {
  IMPORT_IMAGES_QUEUE,
  IMPORT_IMAGE_JOB_OPTIONS,
  ImportImagesService,
  type ImportImageJob,
} from './import-images.service';

/**
 * RX-16: the `import-images` worker. A few at a time (each fetch is up to
 * 10 s and 10 MB); the task row decides what a job does, so a duplicate or
 * late job is a no-op.
 */
@Processor(IMPORT_IMAGES_QUEUE, { concurrency: 4 })
export class ImportImagesProcessor extends WorkerHost {
  constructor(private readonly images: ImportImagesService) {
    super();
  }

  process(job: Job<ImportImageJob>): Promise<string> {
    const max = job.opts.attempts ?? IMPORT_IMAGE_JOB_OPTIONS.attempts;
    return this.images.process(job.data, job.attemptsMade + 1, max);
  }
}
