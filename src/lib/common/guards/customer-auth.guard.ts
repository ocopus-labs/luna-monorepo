import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { CUSTOMER_AUTH_INSTANCE } from '../../../modules/customer-auth/customer-auth.tokens';

@Injectable()
export class CustomerAuthGuard implements CanActivate {
  private readonly logger = new Logger(CustomerAuthGuard.name);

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
      if (!session?.user) {
        throw new UnauthorizedException('Customer authentication required');
      }
      // Attach for downstream handlers / decorators
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
      req.endCustomer = session.user;
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
      req.endCustomerSession = session.session;
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      this.logger.debug(`Customer session resolution failed: ${String(err)}`);
      throw new UnauthorizedException('Customer authentication required');
    }
  }
}
