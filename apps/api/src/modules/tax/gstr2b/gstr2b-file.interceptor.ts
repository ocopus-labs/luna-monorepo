import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Observable } from 'rxjs';
import {
  GSTR2B_IMPORT_MAX_BYTES,
  GSTR2B_IMPORT_MAX_FILES,
} from '@ocopus/domain';

/**
 * RX-50: multer for the `files` parts of a GSTR-2B upload (one statement,
 * possibly in parts), in memory and capped while streaming; the cap errors
 * carry `GSTR_2B_IMPORT_TOO_LARGE`.
 */
@Injectable()
export class Gstr2bFileInterceptor implements NestInterceptor {
  private readonly multer: NestInterceptor = new (FilesInterceptor(
    'files',
    GSTR2B_IMPORT_MAX_FILES,
    {
      limits: {
        fileSize: GSTR2B_IMPORT_MAX_BYTES,
        files: GSTR2B_IMPORT_MAX_FILES,
        fields: 2,
      },
    },
  ))();

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    try {
      return await this.multer.intercept(context, next);
    } catch (err) {
      const tooMany =
        err instanceof BadRequestException &&
        /too many files/i.test(err.message);
      if (err instanceof PayloadTooLargeException || tooMany) {
        throw new PayloadTooLargeException({
          code: 'GSTR_2B_IMPORT_TOO_LARGE',
          message: `Upload up to ${GSTR2B_IMPORT_MAX_FILES} GSTR-2B JSON files of at most 20 MB each.`,
          details: {
            maxBytes: GSTR2B_IMPORT_MAX_BYTES,
            maxFiles: GSTR2B_IMPORT_MAX_FILES,
          },
        });
      }
      throw err;
    }
  }
}
