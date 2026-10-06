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
  const match = /\/business\/([^/?#]+)/.exec(url);
  return match ? decodeURIComponent(match[1]) : undefined;
}

@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    const businessId = extractBusinessId(req.originalUrl || req.url);
    if (businessId) {
      TenantContext.run({ restaurantId: businessId }, () => next());
    } else {
      // No tenant segment (admin/auth/webhooks/platform routes) → no scope; the
      // tenant extension is a no-op without an active restaurantId.
      next();
    }
  }
}
