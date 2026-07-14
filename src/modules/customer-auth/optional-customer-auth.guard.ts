import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { CUSTOMER_AUTH_INSTANCE } from './customer-auth.tokens';

/**
 * Attaches `req.endCustomer` when a valid customer session is present, but
 * never rejects the request. Use on public endpoints that personalise their
 * response for signed-in customers (e.g. first-order coupon previews) while
 * remaining reachable anonymously.
 */
@Injectable()
export class OptionalCustomerAuthGuard implements CanActivate {
  private readonly logger = new Logger(OptionalCustomerAuthGuard.name);

  constructor(
    @Inject(CUSTOMER_AUTH_INSTANCE) private readonly customerAuth: any,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const req = context.switchToHttp().getRequest();
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
      const session = await this.customerAuth.api.getSession({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        headers: fromNodeHeaders(req.headers),
      });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      if (session?.user) {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        req.endCustomer = session.user;
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
        req.endCustomerSession = session.session;
      }
    } catch (err) {
      this.logger.debug(`Optional customer session skipped: ${String(err)}`);
    }
    return true;
  }
}
