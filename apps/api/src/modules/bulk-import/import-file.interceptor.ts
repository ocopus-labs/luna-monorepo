import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable } from 'rxjs';
import { IMPORT_LIMITS } from '@ocopus/domain';

/**
 * RX-16: multer for the single `file` part of an import upload, in memory
 * and capped while streaming; the cap error carries `IMPORT_TOO_LARGE`.
 */
@Injectable()
export class ImportFileInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new (FileInterceptor('file', {
    limits: { fileSize: IMPORT_LIMITS.maxBytes, files: 1, fields: 8 },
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
          code: 'IMPORT_TOO_LARGE',
          message: 'This file is too large. The maximum is 10 MB.',
          details: { maxBytes: IMPORT_LIMITS.maxBytes },
        });
      }
      throw err;
    }
  }
}
