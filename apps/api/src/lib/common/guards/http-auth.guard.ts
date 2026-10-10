import { Injectable, type ExecutionContext } from '@nestjs/common';
import { AuthGuard } from '@thallesp/nestjs-better-auth';

/**
 * Better Auth's `AuthGuard`, applied to HTTP only.
 *
 * As a global guard it also runs on every Socket.IO `@SubscribeMessage`
 * handler, where it did two things wrong:
 *
 * - It refused every message from a socket without a staff session with a
 *   `WsException('UNAUTHORIZED')`. The public order board (`join:display` on
 *   `/orders`) is anonymous by design, so it could never subscribe.
 * - It ran a fresh Better Auth session lookup (a Postgres round-trip) on every
 *   message, on top of the gateway's own once-per-socket lookup.
 *
 * Socket auth belongs to the gateways: they resolve the handshake session once
 * (`getSocketUser`) and check membership per room, which is the only place the
 * per-room rules (anonymous display rooms, staff-only business rooms) can be
 * expressed. So this guard steps aside for `ws` and behaves exactly like
 * `AuthGuard` everywhere else.
 */
@Injectable()
export class HttpAuthGuard extends AuthGuard {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() === 'ws') return true;
    return super.canActivate(context);
  }
}
