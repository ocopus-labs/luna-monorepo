import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable } from 'rxjs';
import { MAX_IMAGE_BYTES } from './media.constants';

/**
 * Multer for the single `file` part, held in memory and capped at 5 MB, so an
 * oversized upload is cut off while streaming instead of being buffered. The
 * cap error is re-thrown with the `IMAGE_TOO_LARGE` code clients switch on.
 */
@Injectable()
export class ImageFileInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new (FileInterceptor('file', {
    limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 },
  }))();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await this.multer.intercept(context, next);
    } catch (err) {
      if (err instanceof PayloadTooLargeException) {
        throw new PayloadTooLargeException({
          code: 'IMAGE_TOO_LARGE',
          message: 'Image too large. The maximum is 5 MB.',
          details: { maxBytes: MAX_IMAGE_BYTES },
        });
      }
      throw err;
    }
  }
}
