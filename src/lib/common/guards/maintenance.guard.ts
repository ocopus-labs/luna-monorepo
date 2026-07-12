import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * Global guard that blocks all requests when maintenance mode is enabled.
 * Exceptions: super_admin users and auth endpoints.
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

    // Always allow auth endpoints (login, session, etc.)
    if (path.startsWith('/api/auth')) return true;

    // Always allow webhook endpoints
    if (path.startsWith('/webhook')) return true;

    // Always allow health check endpoint
    if (path === '/health' || path.startsWith('/health?')) return true;

    // Always allow health check
    if (path === '/api' || path === '/api/') return true;

    // Always allow admin endpoints (so super_admin can toggle maintenance off)
    if (path.startsWith('/api/admin')) return true;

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
