import {
  Controller,
  Post,
  Req,
  Res,
  Headers,
  Param,
  HttpCode,
  HttpStatus,
  Logger,
  BadRequestException,
  UnauthorizedException,
  HttpException,
  Optional,
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipThrottle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { StripeGateway } from '../gateways/stripe.gateway';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  gatewayErrorMessage,
  gatewayErrorStatus,
  isDefinitiveGatewayRejection,
} from 'src/lib/payments';
import { StripeSettlementService } from './stripe-settlement.service';
import { GatewayAttemptService } from '../gateway-attempt.service';

@Controller('webhook')
@AllowAnonymous()
@SkipThrottle()
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripeGateway: StripeGateway,
    private readonly prisma: PrismaService,
    private readonly settlement: StripeSettlementService,
    @Optional() private readonly attempts?: GatewayAttemptService,
  ) {}

  @Post('stripe')
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Headers('stripe-signature') signature: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawBody = (req as any).rawBody as string;
    if (!rawBody) {
      throw new UnauthorizedException('Raw body not available');
    }

    if (!this.stripeGateway.verifyWebhookSignature(rawBody, signature)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const payload = JSON.parse(rawBody);
    return this.processEvent(payload, res);
  }

  /**
   * Per-business webhook endpoint — uses business-specific credentials.
   * Each business configures their Stripe webhook to point at this URL
   * (e.g. https://api.example.com/webhook/stripe/<businessId>) so the
   * correct webhook secret is loaded for signature verification.
   */
  @Post('stripe/:businessId')
  @HttpCode(HttpStatus.OK)
  async handleBusinessWebhook(
    @Param('businessId') businessId: string,
    @Headers('stripe-signature') signature: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawBody = (req as any).rawBody as string;
    if (!rawBody) {
      throw new BadRequestException('Raw body not available');
    }

    const verified = await this.stripeGateway.verifyWebhookSignatureForBusiness(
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
    const eventType: string = String(payload?.type ?? '');
    const eventObject = payload?.data?.object;

    this.logger.log(
      `Stripe webhook: ${eventType}${businessId ? ` (business=${businessId})` : ''}`,
    );

    // Idempotency: Stripe event ids are stable across redeliveries.
    const eventId = String(payload?.id ?? '');
    if (!eventId) throw new BadRequestException('Event id missing');
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { eventId },
    });
    if (existing?.status === 'processed' || existing?.status === 'ignored') {
      return res.json({ received: true, status: 'already_processed' });
    }

    let status = 'processed';
    let errorMessage: string | null = null;

    // Settle succeeded intents, only on the per-business endpoint: order
    // payments are created on the business's own Stripe account (ORD-15), and
    // the settlement re-fetches the intent with those keys. The platform
    // endpoint records and ACKs.
    if (
      businessId &&
      eventType === 'payment_intent.succeeded' &&
      typeof eventObject?.id === 'string'
    ) {
      try {
        const result = await this.settlement.settle(businessId, {
          paymentIntentId: eventObject.id,
          source: 'webhook',
        });
        this.logger.log(
          `Stripe webhook settled intent ${eventObject.id} on order ${result.orderId}${result.alreadyRecorded ? ' (already recorded)' : ''}`,
        );
      } catch (error) {
        const httpStatus = gatewayErrorStatus(error);
        if (error instanceof HttpException && error.getStatus() < 500) {
          // Definitive "not ours / not applicable" — ACK so Stripe stops.
          status = 'ignored';
          errorMessage = error.message;
        } else if (
          !(error instanceof HttpException) &&
          isDefinitiveGatewayRejection(error)
        ) {
          // Stripe API refused (e.g. intent not on this account): retrying
          // won't help. Record loudly and ACK.
          status = 'ignored';
          errorMessage = `Stripe API ${httpStatus}: ${gatewayErrorMessage(error)}`;
          this.logger.error(
            `Stripe webhook ${eventId} for business ${businessId} not settled: ${errorMessage}`,
          );
        } else {
          // Transient — record and fail so Stripe redelivers.
          await this.prisma.webhookEvent.upsert({
            where: { eventId },
            create: {
              provider: 'stripe',
              eventType,
              eventId,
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
    } else {
      switch (eventType) {
        case 'payment_intent.payment_failed':
          // One attempt failed; the same intent can still be paid (a retry
          // after a decline), so the order's guard stays (BE-POS-06).
          this.logger.log(`Payment attempt failed: ${eventObject?.id}`);
          break;
        case 'payment_intent.canceled':
          this.logger.log(`Payment cancelled: ${eventObject?.id}`);
          // A canceled intent can never be charged: its guard goes.
          // Per-business endpoint only, like settlement.
          if (businessId && typeof eventObject?.id === 'string') {
            await this.attempts?.clearNotTaken(businessId, null, {
              stripeIntentId: eventObject.id,
            });
          }
          break;
        case 'charge.refunded':
          // Refunds are created by PaymentService.processRefund (which records
          // the gateway refund id); this event is informational.
          this.logger.log(`Refund processed: ${eventObject?.id}`);
          break;
        default:
          this.logger.debug(`Unhandled Stripe event: ${eventType}`);
          break;
      }
    }

    await this.prisma.webhookEvent.upsert({
      where: { eventId },
      create: {
        provider: 'stripe',
        eventType,
        eventId,
        payload: payload as Prisma.InputJsonValue,
        status,
        errorMessage,
        processedAt: new Date(),
      },
      update: { status, errorMessage, processedAt: new Date() },
    });

    return res.json({ received: true });
  }
}
