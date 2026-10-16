import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  OnModuleInit,
  Optional,
  PayloadTooLargeException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { Observable } from 'rxjs';
import { MAX_IMAGE_BYTES } from './media.constants';

const UPLOAD_LIMITS = { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 };

/**
 * Multer for the single `file` part, held in memory and capped at 5 MB, so an
 * oversized upload is cut off while streaming instead of being buffered. The
 * cap error is re-thrown with the `IMAGE_TOO_LARGE` code clients switch on.
 *
 * On Fastify (HTTP_PLATFORM=fastify) the same limits run through
 * @nestjs/platform-fastify's `FileInterceptor`, which parses with multer's
 * semantics over @fastify/multipart and produces the same `req.file` and the
 * same `PayloadTooLargeException`. It has to be set up before the server
 * starts (it registers the plugin), hence `onModuleInit`.
 */
@Injectable()
export class ImageFileInterceptor implements NestInterceptor, OnModuleInit {
  private multer: NestInterceptor = new (FileInterceptor('file', {
    limits: UPLOAD_LIMITS,
  }))();

  constructor(@Optional() private readonly adapterHost?: HttpAdapterHost) {}

  async onModuleInit(): Promise<void> {
    if (this.adapterHost?.httpAdapter?.getType() !== 'fastify') return;
    const { FileInterceptor: FastifyFileInterceptor } =
      await import('@nestjs/platform-fastify');
    const Interceptor = FastifyFileInterceptor('file', {
      limits: UPLOAD_LIMITS,
    });
    const interceptor = new Interceptor(undefined, this.adapterHost) as
      (NestInterceptor & Partial<OnModuleInit>) | undefined;
    if (!interceptor) return;
    interceptor.onModuleInit?.();
    this.multer = interceptor;
  }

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
