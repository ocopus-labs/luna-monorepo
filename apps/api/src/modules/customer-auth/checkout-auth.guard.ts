import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { CustomerAuthGuard } from '../../lib/common/guards/customer-auth.guard';
import { isNoticeAccepted } from './customer-me.service';

/**
 * Marks the route that places the order (`order-online/:slug/checkout`):
 * only there does the guard read a customer session when sign-in at
 * checkout is off (CX4). The payment calls that follow skip it (they never
 * use the account and would pay 1-2 extra queries each).
 */
export const ATTACH_OPTIONAL_CUSTOMER = 'checkout:attachOptionalCustomer';
export const AttachOptionalCustomer = () =>
  SetMetadata(ATTACH_OPTIONAL_CUSTOMER, true);

/**
 * The online checkout's customer gate (and the payment calls that follow it).
 *
 * - `authEnabled` on ("sign-in at checkout"): a customer session is required,
 *   with the notice accepted (18+) and, when asked, a verified phone.
 *   `req.checkoutSignIn = 'required'`.
 * - `authEnabled` off: sign-in is never required (`checkoutSignIn =
 *   'optional'`), but a valid customer session that is present still counts
 *   (CX4): the order joins that account, so it shows in the hub and
 *   `/account/orders`. Any holder who accepted the notice (compliance
 *   PR-5) is attached, a Google sign-in without a phone included (QA-6
 *   P1-3): the order is stored for the account (`orders.end_customer_id`).
 *   What a verified phone still gates is decided by the checkout
 *   (`checkoutIdentity`): only a verified number links the per-business
 *   guest record, never one typed at checkout, so a session can't claim
 *   someone else's phone at a business (and the loyalty and history that
 *   build up on it), and identity-gated coupons cost a phone OTP per
 *   account (CX4). Nothing here ever refuses the request in this mode.
 *
 * The attached session is marked `endCustomerOptional`, so the checkout
 * falls back to a guest order rather than failing when the account can't be
 * linked.
 */
@Injectable()
export class CheckoutAuthGuard implements CanActivate {
  private readonly logger = new Logger(CheckoutAuthGuard.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerAuth: CustomerAuthGuard,
    @Optional() private readonly reflector?: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{
      params?: Record<string, string>;
      endCustomer?: { id?: string; phoneNumberVerified?: boolean };
      endCustomerOptional?: boolean;
      checkoutSignIn?: 'optional' | 'required';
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
      // The checkout's idempotency fingerprint leaves the account out in this
      // mode: a retry whose session changed (expired, signed in elsewhere)
      // must replay the order its key made, not fork a second one.
      req.checkoutSignIn = 'optional';
      if (this.attachesOptionalSession(context)) {
        await this.attachOptionalSession(context, req);
      }
      return true;
    }
    req.checkoutSignIn = 'required';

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

  /** Only the order-placing route reads an optional session (no reflector in unit tests = yes). */
  private attachesOptionalSession(context: ExecutionContext): boolean {
    if (!this.reflector) return true;
    return (
      this.reflector.getAllAndOverride<boolean>(ATTACH_OPTIONAL_CUSTOMER, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }

  /**
   * `authEnabled` off: read the customer session if there is one and attach
   * it when its holder accepted the notice (QA-6: verified phone or not).
   * Never throws: no session, an expired one, a lookup failure or a notice
   * still to accept all leave the request anonymous.
   */
  private async attachOptionalSession(
    context: ExecutionContext,
    req: {
      endCustomer?: {
        id?: string;
        phoneNumber?: string | null;
        phoneNumberVerified?: boolean;
      };
      endCustomerOptional?: boolean;
    },
  ): Promise<void> {
    const anonymous = () => {
      delete req.endCustomer;
      delete (req as { endCustomerSession?: unknown }).endCustomerSession;
    };
    try {
      await this.customerAuth.canActivate(context);
    } catch {
      anonymous();
      return;
    }
    const ec = req.endCustomer;
    // QA-6 P1-3: a Google-only or unverified account is attached too, so its
    // order joins the account; the checkout never links the guest record by
    // a typed number for it (checkoutIdentity).
    if (!ec?.id) {
      anonymous();
      return;
    }
    let holder: {
      ageConfirmedAt: Date | null;
      noticeVersion: string | null;
    } | null;
    try {
      holder = await this.prisma.endCustomer.findUnique({
        where: { id: ec.id },
        select: { ageConfirmedAt: true, noticeVersion: true },
      });
    } catch {
      holder = null;
    }
    if (!holder || !isNoticeAccepted(holder)) {
      anonymous();
      return;
    }
    req.endCustomerOptional = true;
  }
}
