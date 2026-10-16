import type { NextFunction, Request, Response } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { sendJson } from '../http/node-response';

/** Minimal Better Auth surface: the caller's session. */
export interface ImpersonationSessionResolver {
  getSession(opts: {
    headers: Headers;
  }): Promise<{ session?: { impersonatedBy?: string | null } | null } | null>;
}

/** Better Auth writes a support session may still make. */
const ALLOWED_WRITES = new Set(['/sign-out']);

/**
 * Better Auth is mounted on Express (`/api/auth`), outside the Nest guards,
 * so `ImpersonationGuard` never sees it. A support session must not change
 * the target's password, 2FA, sessions, email or sign-in methods (D16): any
 * write here from an impersonated session is refused with
 * `IMPERSONATION_BLOCKED`, except sign-out. Reads (`get-session`) pass.
 */
export function createImpersonationAuthMiddleware(
  api: ImpersonationSessionResolver,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return next();
    }
    const path = (req.path || '/').replace(/\/+$/, '') || '/';
    if (ALLOWED_WRITES.has(path)) return next();
    const cookie = req.headers.cookie ?? '';
    if (!/session_token=/.test(cookie) && !req.headers.authorization) {
      return next();
    }
    api
      .getSession({ headers: fromNodeHeaders(req.headers) })
      .then((session) => {
        if (session?.session?.impersonatedBy) {
          sendJson(res, 403, {
            statusCode: 403,
            code: 'IMPERSONATION_BLOCKED',
            message:
              'Support sessions can’t change sign-in settings. Ask the owner to do it.',
          });
          return;
        }
        next();
      })
      .catch(() => {
        // Fail closed: if the session can't be read, a write that carries
        // credentials isn't let through unchecked.
        sendJson(res, 503, {
          statusCode: 503,
          code: 'UNAUTHENTICATED',
          message: "Couldn't check the session. Try again in a moment.",
        });
      });
  };
}
