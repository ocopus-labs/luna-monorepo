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

/**
 * The online checkout's customer gate (and the payment calls that follow it).
 *
 * - `authEnabled` on ("sign-in at checkout"): a customer session is required,
 *   with the notice accepted (18+) and, when asked, a verified phone.
 * - `authEnabled` off: sign-in is never required, but a valid customer
 *   session that is present still counts (CX4): the order joins that
 *   account, so it shows in the hub and `/account/orders`. Only a holder who
 *   accepted the notice is attached (compliance PR-5: linking the account to
 *   a business's guest record needs it); anyone else orders as a guest, as
 *   before. Nothing here ever refuses the request in this mode.
 *
 * The attached session is marked `endCustomerOptional`, so the checkout
 * falls back to a guest order rather than failing when the account can't be
 * linked (the typed phone is held by another account).
 */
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
      endCustomerOptional?: boolean;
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

    if (!authEnabled) {
      await this.attachOptionalSession(context, req);
      return true;
    }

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

  /**
   * `authEnabled` off: read the customer session if there is one and attach
   * it when its holder accepted the notice. Never throws: no session, an
   * expired one, a lookup failure or a notice still to accept all leave the
   * request anonymous.
   */
  private async attachOptionalSession(
    context: ExecutionContext,
    req: {
      endCustomer?: { id?: string };
      endCustomerOptional?: boolean;
    },
  ): Promise<void> {
    try {
      await this.customerAuth.canActivate(context);
    } catch {
      delete req.endCustomer;
      return;
    }
    const id = req.endCustomer?.id;
    const holder = id
      ? await this.prisma.endCustomer
          .findUnique({
            where: { id },
            select: { ageConfirmedAt: true, noticeVersion: true },
          })
          .catch(() => null)
      : null;
    if (!holder || !isNoticeAccepted(holder)) {
      delete req.endCustomer;
      delete (req as { endCustomerSession?: unknown }).endCustomerSession;
      return;
    }
    req.endCustomerOptional = true;
  }
}
