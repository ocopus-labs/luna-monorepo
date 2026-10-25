import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable } from 'rxjs';
import { EWAY_BILL_IMPORT_MAX_BYTES } from '@ocopus/domain';

/**
 * RX-25: multer for the single `file` part of an e-way bill portal result
 * upload, in memory and capped while streaming; the cap error carries
 * `EWAY_BILL_IMPORT_TOO_LARGE`.
 */
@Injectable()
export class EwayBillFileInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new (FileInterceptor('file', {
    limits: { fileSize: EWAY_BILL_IMPORT_MAX_BYTES, files: 1, fields: 2 },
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
          code: 'EWAY_BILL_IMPORT_TOO_LARGE',
          message: 'This file is too large. The maximum is 5 MB.',
          details: { maxBytes: EWAY_BILL_IMPORT_MAX_BYTES },
        });
      }
      throw err;
    }
  }
}
