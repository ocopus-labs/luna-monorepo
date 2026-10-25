import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable } from 'rxjs';
import { EINVOICE_IMPORT_MAX_BYTES } from '@ocopus/domain';

/**
 * RX-24: multer for the single `file` part of an IRP response upload, in
 * memory and capped while streaming; the cap error carries
 * `EINVOICE_IMPORT_TOO_LARGE`.
 */
@Injectable()
export class EinvoiceFileInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new (FileInterceptor('file', {
    limits: { fileSize: EINVOICE_IMPORT_MAX_BYTES, files: 1, fields: 2 },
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
          code: 'EINVOICE_IMPORT_TOO_LARGE',
          message: 'This file is too large. The maximum is 5 MB.',
          details: { maxBytes: EINVOICE_IMPORT_MAX_BYTES },
        });
      }
      throw err;
    }
  }
}
