import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { TenantContext } from './tenant-context';

/**
 * Extract the tenant id from a `business/:businessId/...` URL. Every tenant-
 * scoped controller mounts under this segment (e.g. `/api/business/:id/orders`),
 * so the id can be read from the path before routing/guards run — which is
 * exactly where the AsyncLocalStorage scope must be opened so it wraps the whole
 * downstream pipeline (guards, handler, and every Prisma call they make).
 */
export function extractBusinessId(url: string): string | undefined {
  // Only the path, as the router matches it: the query string and fragment
  // are the client's to fill, so `…/account/x?y=/business/<other>` must not
  // pick a tenant; an absolute-form target is reduced to its path.
  let path = url;
  const absolute = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(path);
  if (absolute) path = path.slice(absolute[0].length);
  path = path.split('?')[0].split('#')[0];
  // Percent-escapes of unreserved characters decoded, as Fastify's router
  // (find-my-way) does before matching: otherwise `/%62usiness/<id>/…`
  // reaches the business route with no tenant scope.
  path = path.replace(/%([0-9a-f]{2})/gi, (m, hex: string) => {
    const c = String.fromCharCode(parseInt(hex, 16));
    return /[A-Za-z0-9._~-]/.test(c) ? c : m;
  });
  // Case-insensitive like Express routing, so `/Business/<id>` is scoped too.
  const match = /\/business\/([^/]+)/i.exec(path);
  return match ? decodeURIComponent(match[1]) : undefined;
}

@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    const businessId = extractBusinessId(req.originalUrl || req.url);
    if (businessId) {
      TenantContext.run({ restaurantId: businessId }, () => next());
    } else {
      // No tenant segment (admin/auth/webhooks/platform routes): an empty
      // scope, so the tenant extension stays a no-op (no restaurantId) while
      // request-scoped markers (a support session's impersonatorId) still
      // have somewhere to live.
      TenantContext.run({}, () => next());
    }
  }
}
