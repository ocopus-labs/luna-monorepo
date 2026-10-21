import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { serverErrorReport, type ServerErrorSink } from './server-error-report';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  /**
   * `sink` (optional, PostHog plan §1.7): gets a scrubbed report of every
   * 5xx (`serverErrorReport`: no body, params, query, headers or user). It
   * returns at once and its failures are swallowed, so a reporting problem
   * never changes the response.
   */
  constructor(private readonly sink?: ServerErrorSink) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let code: string | undefined;
    let details: Record<string, unknown> | undefined;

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
        // Coded errors may carry a small, client-safe `details` object (the
        // roles or permissions a 403 wanted, the plan feature it lacks). Only
        // passed through alongside a code, and only a plain object.
        const raw = (exceptionResponse as { details?: unknown }).details;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          details = raw as Record<string, unknown>;
        }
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
      if (this.sink && host.getType() === 'http') {
        try {
          this.sink.reportServerError(
            serverErrorReport(exception, status, ctx.getRequest()),
          );
        } catch {
          // Reporting is best effort; the client still gets its 500.
        }
      }
    }

    // Never expose stack traces or internal details to the client
    response.status(status).json({
      statusCode: status,
      message: Array.isArray(message) ? message : [message],
      error:
        status >= 500 ? 'Internal Server Error' : HttpStatus[status] || 'Error',
      ...(code ? { code } : {}),
      ...(code && details ? { details } : {}),
    });
  }
}
