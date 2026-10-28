import {
  Controller,
  Post,
  Body,
  Headers,
  Param,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  Logger,
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
  HttpException,
  Optional,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipIpThrottle } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { RazorpayService } from './razorpay.service';
import { RazorpaySettlementService } from './razorpay-settlement.service';
import { PrismaService } from 'src/modules/prisma';
import { Session } from '@thallesp/nestjs-better-auth';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import {
  assertGatewayChargesCurrency,
  GatewayChargeNotTakenException,
  gatewayErrorStatus,
  roundMoney,
  tenantWebhookEventId,
} from 'src/lib/payments';
import { GatewayAttemptService } from '../gateway-attempt.service';
import { PosRazorpayCreateOrderDto, PosRazorpayVerifyDto } from './dto';

/**
 * POS card/UPI collection through the business's own Razorpay account.
 *
 * The order is always looked up inside the tenant (ORD-12), the amount comes
 * from the server balance (the client may ask for less, never more), and
 * verify settles the payment through RazorpaySettlementService — the same
 * routine as online checkout and the webhook — so the Payment row is written
 * by the server from what Razorpay captured. The POS must not record a second
 * manual payment for it.
 */
@Controller('business/:businessId/razorpay')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class RazorpayController {
  private readonly logger = new Logger(RazorpayController.name);

  constructor(
    private razorpayService: RazorpayService,
    private prisma: PrismaService,
    private settlement: RazorpaySettlementService,
    private attempts: GatewayAttemptService,
  ) {}

  @Post('create-order')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async createOrder(
    @Param('businessId') businessId: string,
    @Body() body: PosRazorpayCreateOrderDto,
    @Session() session?: UserSession,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: body.orderId, businessId, deletedAt: null },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'cancelled') {
      throw new BadRequestException('Cannot take payment on a cancelled order');
    }
    if (order.paymentStatus === 'paid') {
      throw new BadRequestException('Order is already fully paid');
    }
    // AG-02: an app order is paid to the app; no gateway charge on it.
    if (order.orderSource === 'aggregator') {
      throw new BadRequestException({
        code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
        message:
          "App orders are paid to the app when they're placed. Nothing else is taken on them.",
      });
    }

    const balanceDue = roundMoney(Number(order.balanceDue));
    const amount = roundMoney(body.amount ?? balanceDue);
    if (!(amount > 0)) {
      throw new BadRequestException('Order has no payable amount');
    }
    if (amount > balanceDue + 0.001) {
      throw new BadRequestException(
        `Payment amount (${amount}) exceeds balance due (${balanceDue})`,
      );
    }
    // CH-1c: a currency Razorpay can't charge is refused before anything
    // starts.
    assertGatewayChargesCurrency('razorpay', order.currency || 'INR');
    // Another charge on this order may already have taken money (BE-POS-06).
    await this.attempts.assertCanStart(businessId, order.id);

    // Per-business credentials only (no platform fallback, ORD-15).
    // createOrderForBusiness converts to the currency's smallest unit.
    const razorpayOrder = await this.razorpayService.createOrderForBusiness(
      businessId,
      {
        amount,
        currency: order.currency || 'INR',
        receipt: order.orderNumber,
        notes: {
          source: 'pos',
          orderId: order.id,
          orderNumber: order.orderNumber,
        },
      },
    );
    await this.attempts.start(businessId, {
      orderId: order.id,
      gateway: 'razorpay',
      reference: razorpayOrder.id,
      amount,
      currency: order.currency || 'INR',
      startedBy: session?.user?.id ?? null,
    });

    return {
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
    };
  }

  /**
   * Verify the checkout signature with the business's key, then settle from
   * what Razorpay captured (bound to this order via the Razorpay order notes,
   * idempotent on the payment id). Returns the server-side settlement.
   */
  @Post('verify-payment')
  @HttpCode(HttpStatus.OK)
  @BusinessRoles(
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
    USER_ROLES.STAFF,
  )
  async verifyPayment(
    @Param('businessId') businessId: string,
    @Body() body: PosRazorpayVerifyDto,
  ) {
    const isValid =
      await this.razorpayService.verifyPaymentSignatureForBusiness(businessId, {
        razorpay_order_id: body.razorpay_order_id,
        razorpay_payment_id: body.razorpay_payment_id,
        razorpay_signature: body.razorpay_signature,
      });
    if (!isValid) {
      throw new BadRequestException('Payment signature verification failed');
    }

    // The handler fired, so the customer may have paid: every device shows
    // the guard until this settles or definitively fails (BE-POS-06).
    await this.attempts.arm(
      businessId,
      body.orderId,
      {
        gateway: 'razorpay',
        reference: body.razorpay_order_id,
        razorpayPaymentId: body.razorpay_payment_id,
        razorpaySignature: body.razorpay_signature,
      },
      { strict: false },
    );
    let result: Awaited<ReturnType<RazorpaySettlementService['settle']>>;
    try {
      result = await this.settlement.settle(businessId, {
        razorpayOrderId: body.razorpay_order_id,
        razorpayPaymentId: body.razorpay_payment_id,
        expectedOrderId: body.orderId,
        source: 'verify',
      });
    } catch (error) {
      if (error instanceof GatewayChargeNotTakenException) {
        await this.attempts.clearNotTaken(businessId, body.orderId, {
          razorpayPaymentId: body.razorpay_payment_id,
        });
      }
      throw error;
    }
    return { ...result, recorded: true };
  }
}

/**
 * Razorpay Webhook Handler (separate controller, no auth required)
 */
@Controller('webhook')
@AllowAnonymous()
@SkipIpThrottle()
export class RazorpayWebhookController {
  private readonly logger = new Logger(RazorpayWebhookController.name);

  constructor(
    private razorpayService: RazorpayService,
    private prisma: PrismaService,
    private settlement: RazorpaySettlementService,
    @Optional() private attempts?: GatewayAttemptService,
  ) {}

  /**
   * The platform account's webhook. Businesses collect on their own accounts
   * (BE-RZP-20), so this only exists for the refund-only legacy path
   * (`RAZORPAY_LEGACY_PLATFORM_REFUNDS=true`): its events are verified with
   * the platform secret, recorded and ACKed, never settled. With the flag off
   * there is no secret and every event is refused.
   */
  @Post('razorpay')
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Headers('x-razorpay-signature') signature: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawBody = (req as any).rawBody as string;
    if (!rawBody) {
      throw new UnauthorizedException('Raw body not available');
    }

    if (
      !this.razorpayService.verifyLegacyPlatformWebhookSignature(
        rawBody,
        signature,
      )
    ) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const payload = JSON.parse(rawBody);
    return this.processEvent(payload, res);
  }

  /**
   * Per-business webhook endpoint — uses business-specific credentials.
   * Each business configures their Razorpay webhook to point at this URL
   * (e.g. https://api.example.com/webhook/razorpay/<businessId>) so the
   * correct webhook secret is loaded for signature verification.
   */
  @Post('razorpay/:businessId')
  @HttpCode(HttpStatus.OK)
  async handleBusinessWebhook(
    @Param('businessId') businessId: string,
    @Headers('x-razorpay-signature') signature: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawBody = (req as any).rawBody as string;
    if (!rawBody) {
      throw new BadRequestException('Raw body not available');
    }

    const verified =
      await this.razorpayService.verifyWebhookSignatureForBusiness(
        businessId,
        rawBody,
        signature,
      );
    if (!verified) {
      throw new BadRequestException('Invalid webhook signature');
    }

    const payload = JSON.parse(rawBody);
    return this.processEvent(payload, res, businessId);
  }

  private async processEvent(payload: any, res: Response, businessId?: string) {
    const eventType = String(payload.event ?? '');
    const entity =
      payload.payload?.payment?.entity || payload.payload?.refund?.entity;

    this.logger.log(
      `Razorpay webhook: ${eventType}${businessId ? ` (business=${businessId})` : ''}`,
    );

    // Idempotency, scoped to this business's endpoint (a key shared across
    // businesses would let one tenant's signed event shadow another's).
    const eventId = tenantWebhookEventId(
      'razorpay',
      businessId ?? null,
      `${eventType}:${entity?.id || Date.now()}`,
    );
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider: 'razorpay', eventId } },
    });
    if (existing?.status === 'processed' || existing?.status === 'ignored') {
      return res.json({ received: true, status: 'already_processed' });
    }

    // Settle captured order payments, so a customer whose checkout verify
    // never reached us is still marked paid. Same routine and same
    // razorpay:<payment_id> idempotency as verify, so either order is safe.
    // Only the per-business endpoint settles (see settleFromWebhook).
    let status = 'processed';
    let errorMessage: string | null = null;
    const paymentEntity = payload.payload?.payment?.entity as
      Record<string, unknown> | undefined;
    if (
      businessId &&
      RazorpayWebhookController.SETTLING_EVENTS.has(eventType) &&
      paymentEntity
    ) {
      try {
        await this.settleFromWebhook(paymentEntity, businessId);
      } catch (error) {
        const httpStatus = gatewayErrorStatus(error);
        if (error instanceof HttpException && error.getStatus() < 500) {
          // Definitive "not ours / not applicable" — ACK so Razorpay stops.
          status = 'ignored';
          errorMessage = error.message;
        } else if (
          !(error instanceof HttpException) &&
          httpStatus !== null &&
          httpStatus >= 400 &&
          httpStatus < 500 &&
          httpStatus !== 429
        ) {
          // A Razorpay API rejection (plain `{ statusCode, error }` object,
          // e.g. 400/401/404 because the payment isn't on this account or the
          // keys were rotated). Retrying won't change it, and a 5xx would make
          // Razorpay redeliver for days — record it loudly and ACK.
          status = 'ignored';
          const rzpError = (error as { error?: { description?: string } })
            .error;
          errorMessage = `Razorpay API ${httpStatus}: ${rzpError?.description ?? 'request rejected'}`;
          this.logger.error(
            `Razorpay webhook ${eventId} for business ${businessId} not settled: ${errorMessage}`,
          );
        } else {
          // Transient — record and fail so Razorpay redelivers.
          await this.prisma.webhookEvent.upsert({
            where: { provider_eventId: { provider: 'razorpay', eventId } },
            create: {
              provider: 'razorpay',
              eventType,
              eventId,
              businessId: businessId ?? null,
              payload: payload as Prisma.InputJsonValue,
              status: 'failed',
              errorMessage: (error as Error)?.message ?? 'unknown error',
            },
            update: {
              status: 'failed',
              errorMessage: (error as Error)?.message ?? 'unknown error',
              retryCount: { increment: 1 },
            },
          });
          throw error;
        }
      }
    }

    // A failed payment took no money: the order's guard for it goes
    // (BE-POS-06). Per-business endpoint only, like settlement.
    if (businessId && eventType === 'payment.failed' && paymentEntity) {
      // Only the row armed with this payment: the customer may have retried
      // the same Razorpay order with another payment that succeeded.
      await this.attempts?.clearNotTaken(businessId, null, {
        razorpayPaymentId:
          typeof paymentEntity.id === 'string' ? paymentEntity.id : undefined,
      });
    }

    await this.prisma.webhookEvent.upsert({
      where: { provider_eventId: { provider: 'razorpay', eventId } },
      create: {
        provider: 'razorpay',
        eventType,
        eventId,
        businessId: businessId ?? null,
        payload: payload as Prisma.InputJsonValue,
        status,
        errorMessage,
        processedAt: new Date(),
      },
      update: { status, errorMessage, processedAt: new Date() },
    });

    return res.json({ received: true });
  }

  private static readonly SETTLING_EVENTS = new Set([
    'payment.captured',
    'order.paid',
  ]);

  /**
   * Settle a captured payment reported on a business's own webhook.
   *
   * The platform endpoint (`/webhook/razorpay`) deliberately settles nothing.
   * Order payments are created on the business's own Razorpay account (no
   * platform fallback, BE-RZP-20), so their events arrive on the per-business
   * endpoint. An event on the platform account could only name one of our
   * orders through `notes` — which whoever created that Razorpay order chose —
   * and the settlement then re-fetches with the business's keys, so it could
   * never bind safely. It is recorded and ACKed only.
   */
  private async settleFromWebhook(
    entity: Record<string, unknown>,
    businessId: string,
  ) {
    const razorpayOrderId =
      typeof entity.order_id === 'string' ? entity.order_id : null;
    const razorpayPaymentId = typeof entity.id === 'string' ? entity.id : null;
    if (!razorpayOrderId || !razorpayPaymentId) return;

    const result = await this.settlement.settle(businessId, {
      razorpayOrderId,
      razorpayPaymentId,
      source: 'webhook',
    });
    this.logger.log(
      `Razorpay webhook settled payment ${razorpayPaymentId} on order ${result.orderId}${result.alreadyRecorded ? ' (already recorded)' : ''}`,
    );
  }
}
