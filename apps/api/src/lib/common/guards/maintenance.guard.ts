import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * Paths that keep working during maintenance. Matched on the URL path only
 * (query string stripped), as an exact path or a `prefix/` subtree, so
 * `/healthy` or `/api/v1/administrator` can't slip through.
 *
 * - auth: so a super admin can still sign in
 * - admin API: so a super admin can turn maintenance off. This used to read
 *   `/api/admin`, but the global prefix is `/api/v1`, so the toggle itself was
 *   blocked and maintenance could only be lifted in SQL (IDT-29). Every
 *   route below it still requires SUPER_ADMIN via @Roles.
 * - webhooks: payment providers must not see 503s and stop redelivering
 * - health: liveness/readiness probes must not fail during maintenance, or
 *   the orchestrator restarts healthy containers
 *
 * `/ping` is deliberately NOT exempt: the maintenance page polls it and treats
 * a 503 as "still in maintenance".
 */
const MAINTENANCE_EXEMPT_PREFIXES = [
  '/api/auth',
  '/api/v1/admin',
  '/webhook',
  '/health',
];

export function isMaintenanceExempt(url: string): boolean {
  const path = url.split('?')[0];
  return MAINTENANCE_EXEMPT_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(prefix + '/'),
  );
}

/**
 * Global guard that blocks all requests when maintenance mode is enabled,
 * except for the paths above. Runs before AuthGuard, so it cannot see the
 * user; super admins get through via the admin-API exemption.
 * Caches the setting for 30s to avoid hitting DB on every request.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  private readonly logger = new Logger(MaintenanceGuard.name);
  private cachedValue: boolean = false;
  private lastChecked: number = 0;
  private readonly CACHE_TTL = 30_000; // 30 seconds

  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const path: string = request.url || request.path || '';

    if (isMaintenanceExempt(path)) return true;

    const isMaintenanceMode = await this.checkMaintenanceMode();
    if (!isMaintenanceMode) return true;

    throw new ServiceUnavailableException({
      statusCode: 503,
      message:
        'The platform is currently under maintenance. Please try again later.',
      maintenance: true,
    });
  }

  private async checkMaintenanceMode(): Promise<boolean> {
    const now = Date.now();
    if (now - this.lastChecked < this.CACHE_TTL) {
      return this.cachedValue;
    }

    try {
      const setting = await this.prisma.platformSetting.findUnique({
        where: { key: 'platform.maintenance_mode' },
      });
      this.cachedValue = setting?.value === 'true';
    } catch {
      // If table doesn't exist or DB error, don't block requests
      this.cachedValue = false;
    }

    this.lastChecked = now;
    return this.cachedValue;
  }
}
