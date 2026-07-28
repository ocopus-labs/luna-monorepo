import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let code: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      message =
        typeof exceptionResponse === 'string'
          ? exceptionResponse
          : (exceptionResponse as any).message || exception.message;
      // A stable, machine-readable discriminator, carried through when the
      // thrower supplies one: `throw new NotFoundException({ code: 'X', ... })`.
      // Clients switch on this instead of matching `message` text, which is
      // operator-facing copy and changes freely. Additive — responses that
      // don't set it are byte-identical to before.
      if (
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null &&
        typeof (exceptionResponse as { code?: unknown }).code === 'string'
      ) {
        code = (exceptionResponse as { code: string }).code;
      }
    }

    // Log full error details server-side (safe — not exposed to client)
    if (status >= 500) {
      const err = exception as Error;
      // In production, log only message + name to avoid leaking stack traces to log aggregators
      if (process.env.NODE_ENV === 'production') {
        this.logger.error(
          `${err?.name || 'Error'}: ${err?.message || 'Unknown error'}`,
        );
      } else {
        this.logger.error(err?.message, err?.stack);
      }
    }

    // Never expose stack traces or internal details to the client
    response.status(status).json({
      statusCode: status,
      message: Array.isArray(message) ? message : [message],
      error:
        status >= 500 ? 'Internal Server Error' : HttpStatus[status] || 'Error',
      ...(code ? { code } : {}),
    });
  }
}
