import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';
import { isNoticeAccepted } from './customer-me.service';

@Injectable()
export class CheckoutAuthGuard implements CanActivate {
  private readonly logger = new Logger(CheckoutAuthGuard.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerAuth: CustomerAuthGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      params?: Record<string, string>;
      endCustomer?: { id?: string; phoneNumberVerified?: boolean };
    }>();
    const slug: string | undefined = req.params?.slug;
    if (!slug) throw new NotFoundException('Restaurant not found');

    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { settings: true },
    });
    if (!restaurant) throw new NotFoundException('Restaurant not found');

    const settings = (restaurant.settings ?? {}) as Record<string, unknown>;
    const onlineOrdering = (
      settings?.ordering as Record<string, unknown> | undefined
    )?.onlineOrdering as Record<string, unknown> | undefined;
    const authEnabled = onlineOrdering?.authEnabled === true;
    // Opt-in, not opt-out: phone verification is off unless a business turns it
    // on. A Google sign-in already establishes identity, and forcing an OTP on
    // top of it was costing conversions at checkout.
    const requirePhoneVerification =
      onlineOrdering?.requirePhoneVerification === true;

    if (!authEnabled) return true;

    await this.customerAuth.canActivate(context);
    const endCustomer = req.endCustomer;
    // Compliance PR-5: a signed-in order links the account to this
    // restaurant's guest record and its loyalty, so the holder must have
    // accepted the notice and declared they are 18 or older first.
    const holder = endCustomer?.id
      ? await this.prisma.endCustomer.findUnique({
          where: { id: endCustomer.id },
          select: { ageConfirmedAt: true, noticeVersion: true },
        })
      : null;
    if (!holder || !isNoticeAccepted(holder)) {
      throw new ForbiddenException({
        code: 'AGE_CONFIRMATION_REQUIRED',
        message:
          'Read the privacy notice and confirm you are 18 or older before placing an order.',
      });
    }
    if (requirePhoneVerification && !endCustomer?.phoneNumberVerified) {
      this.logger.log(
        {
          event: 'customer.phone_verification_required',
          endCustomerId: endCustomer?.id,
        },
        'Phone verification required for checkout',
      );
      throw new ForbiddenException({
        code: 'PHONE_VERIFICATION_REQUIRED',
        message: 'Phone verification required before placing an order',
      });
    }
    return true;
  }
}
