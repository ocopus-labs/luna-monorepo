import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';

@Injectable()
export class CheckoutAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly customerAuth: CustomerAuthGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      params?: Record<string, string>;
      endCustomer?: { phoneVerified?: boolean };
    }>();
    const slug: string | undefined = req.params?.slug;
    if (!slug) throw new NotFoundException('Restaurant not found');

    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { settings: true },
    });
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const settings = (restaurant.settings ?? {}) as Record<string, unknown>;
    const authEnabled =
      (
        (settings?.ordering as Record<string, unknown> | undefined)
          ?.onlineOrdering as Record<string, unknown> | undefined
      )?.authEnabled === true;

    if (!authEnabled) return true;

    await this.customerAuth.canActivate(context);
    const endCustomer = req.endCustomer;
    if (!endCustomer?.phoneVerified) {
      throw new ForbiddenException({
        code: 'PHONE_VERIFICATION_REQUIRED',
        message: 'Phone verification required before placing an order',
      });
    }
    return true;
  }
}
