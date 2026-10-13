import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ServiceUnavailableException,
  Logger,
  Optional,
} from '@nestjs/common';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import type { IncomingHttpHeaders } from 'http';
import {
  MaintenanceService,
  type MaintenanceState,
} from 'src/modules/maintenance/maintenance.service';
import { PRODUCT_NAME } from '../../branding/brand';

/**
 * Paths that keep working during maintenance. Matched on the URL path only
 * (query string stripped), as an exact path or a `prefix/` subtree, so
 * `/healthy` or `/api/v1/administrator` can't slip through.
 *
 * - auth: so a super admin can still sign in
 * - admin API: so a super admin can turn maintenance off (IDT-29). Every
 *   route below it still requires SUPER_ADMIN via @Roles.
 * - maintenance status: the `/maintenance` page reads the message and end
 * - webhooks: payment providers must not see 503s and stop redelivering, so
 *   billing state stays current
 * - health: liveness/readiness probes must not fail during maintenance, or
 *   the orchestrator restarts healthy containers
 *
 * `/ping` is deliberately NOT exempt: the maintenance page polls it and treats
 * a 503 as "still in maintenance".
 */
const MAINTENANCE_EXEMPT_PREFIXES = [
  '/api/auth',
  '/api/v1/admin',
  '/api/v1/maintenance',
  '/webhook',
  '/health',
];

export function isMaintenanceExempt(url: string): boolean {
  const path = url.split('?')[0];
  return MAINTENANCE_EXEMPT_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(prefix + '/'),
  );
}

/** The 503 every refused request gets (HTTP and sockets share the shape). */
export function maintenanceError(state: MaintenanceState) {
  return {
    code: 'MAINTENANCE' as const,
    message:
      state.message ||
      `${PRODUCT_NAME} is down for maintenance. We’ll be back shortly.`,
    details: {
      maintenance: true,
      until: state.until ? state.until.toISOString() : null,
    },
  };
}

/** Minimal Better Auth surface: resolve the caller's session. */
export interface MaintenanceSessionResolver {
  getSession(opts: { headers: Headers }): Promise<{
    session?: { impersonatedBy?: string | null } | null;
    user?: { role?: string | null } | null;
  } | null>;
}

/**
 * A super admin's own session passes maintenance on every route (D17), so an
 * admin can check the product before turning it off. A support
 * (impersonation) session never does: it acts as the target user.
 */
export async function isMaintenanceBypass(
  api: MaintenanceSessionResolver | undefined,
  headers: IncomingHttpHeaders | undefined,
): Promise<boolean> {
  if (!api) return false;
  try {
    const session = await api.getSession({
      headers: fromNodeHeaders(headers ?? {}),
    });
    return (
      session?.user?.role === 'super_admin' && !session.session?.impersonatedBy
    );
  } catch {
    return false;
  }
}

/**
 * Global guard: 503 `MAINTENANCE` while maintenance is on, except the paths
 * above and super admins (by role, not just path). Runs before AuthGuard, so
 * it resolves the session itself, and only while maintenance is on.
 */
@Injectable()
export class MaintenanceGuard implements CanActivate {
  private readonly logger = new Logger(MaintenanceGuard.name);

  constructor(
    private readonly maintenance: MaintenanceService,
    @Optional() private readonly auth?: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<{
      originalUrl?: string;
      url?: string;
      headers?: IncomingHttpHeaders;
    }>();
    const path = request.originalUrl || request.url || '';

    if (isMaintenanceExempt(path)) return true;

    const state = await this.maintenance.getState();
    if (!state.on) return true;

    if (
      await isMaintenanceBypass(
        this.auth?.api as MaintenanceSessionResolver | undefined,
        request.headers,
      )
    ) {
      return true;
    }

    throw new ServiceUnavailableException(maintenanceError(state));
  }
}

/**
 * Socket.IO handshake middleware (D17): while maintenance is on, a socket
 * that isn't a super admin's own session is refused with
 * `{ code: 'MAINTENANCE', details: { maintenance: true, until } }` as the
 * connect error's `data`. A failure to read the state lets it through
 * (fail-open, like HTTP).
 */
export function maintenanceSocketMiddleware(
  maintenance: Pick<MaintenanceService, 'getState'>,
  api: MaintenanceSessionResolver | undefined,
) {
  return (
    socket: { handshake?: { headers?: IncomingHttpHeaders } },
    next: (err?: Error) => void,
  ): void => {
    void (async () => {
      try {
        const state = await maintenance.getState();
        if (!state.on) return next();
        if (await isMaintenanceBypass(api, socket.handshake?.headers)) {
          return next();
        }
        const err = new Error('MAINTENANCE') as Error & { data?: unknown };
        err.data = maintenanceError(state);
        next(err);
      } catch {
        next();
      }
    })();
  };
}
