import { redactFreeText } from '@ocopus/domain';

/**
 * What a server error report may carry (PostHog plan §1.7): built by
 * `AllExceptionsFilter` for a status >= 500 and handed to an optional sink
 * (the product-analytics module). The error's name, a redacted one-line
 * message, the stack frames, the route **template**, the method and status,
 * and the business the caller was verified a member of. Never the body, the
 * params, the query, the headers, the raw URL or the user.
 */
export interface ServerErrorReport {
  /** `Error.name` (`PrismaClientKnownRequestError`, `TypeError`, …). */
  readonly name: string;
  /** First line of the message, through `redactFreeText`, at most 200 characters. */
  readonly message: string;
  /** The stack's `at …` frames only (no message lines), at most 30. */
  readonly frames: readonly string[];
  readonly status: number;
  readonly method: string;
  /** The matched route's template (`/api/v1/business/:businessId/orders`), or `unmatched`. */
  readonly route: string;
  /** Set only when the business guard verified the caller's membership. */
  readonly businessId: string | null;
}

/** Where `AllExceptionsFilter` sends 5xx reports. Must return at once and never throw. */
export interface ServerErrorSink {
  reportServerError(report: ServerErrorReport): void;
}

export const SERVER_ERROR_MESSAGE_MAX = 200;
export const SERVER_ERROR_FRAMES_MAX = 30;

const FRAME_RE = /^\s+at\s/;
const NAME_RE = /^[A-Za-z_$][\w$.]{0,80}$/;

interface RequestLike {
  method?: unknown;
  baseUrl?: unknown;
  route?: { path?: unknown } | null;
  params?: Record<string, unknown> | null;
  businessUser?: unknown;
}

/** The route template of an Express request, never its URL. */
export function routeTemplate(req: RequestLike | undefined): string {
  const path = req?.route?.path;
  if (typeof path !== 'string' || path === '') return 'unmatched';
  const base = typeof req?.baseUrl === 'string' ? req.baseUrl : '';
  return `${base}${path}`.slice(0, 200);
}

/** The business id, only when the business guard resolved a membership on this request. */
function verifiedBusinessId(req: RequestLike | undefined): string | null {
  if (!req?.businessUser) return null;
  const id = req.params?.businessId ?? req.params?.restaurantId;
  return typeof id === 'string' && /^[\w-]{1,64}$/.test(id) ? id : null;
}

/** The report for an exception that answered `status` on `req`. */
export function serverErrorReport(
  exception: unknown,
  status: number,
  req: RequestLike | undefined,
): ServerErrorReport {
  const err =
    exception && typeof exception === 'object'
      ? (exception as { name?: unknown; message?: unknown; stack?: unknown })
      : {};
  const rawName = typeof err.name === 'string' ? err.name : 'Error';
  const name = NAME_RE.test(rawName) ? rawName : 'Error';
  const rawMessage =
    typeof err.message === 'string'
      ? err.message
      : typeof exception === 'string'
        ? exception
        : '';
  // The first non-empty line only: driver errors (Prisma's included) print
  // the arguments they were called with on the lines below.
  const firstLine =
    rawMessage
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  const message = redactFreeText(firstLine).slice(0, SERVER_ERROR_MESSAGE_MAX);
  const frames =
    typeof err.stack === 'string'
      ? err.stack
          .split('\n')
          .filter((l) => FRAME_RE.test(l))
          .slice(0, SERVER_ERROR_FRAMES_MAX)
          .map((l) => l.trim().slice(0, 300))
      : [];
  const method =
    typeof req?.method === 'string' && /^[A-Z]{3,7}$/.test(req.method)
      ? req.method
      : 'UNKNOWN';
  return {
    name,
    message,
    frames,
    status,
    method,
    route: routeTemplate(req),
    businessId: verifiedBusinessId(req),
  };
}
