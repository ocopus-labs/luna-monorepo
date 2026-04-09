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
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipThrottle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { StripeGateway } from '../gateways/stripe.gateway';
import { PrismaService } from 'src/modules/prisma/prisma.service';

@Controller('webhook')
@AllowAnonymous()
@SkipThrottle()
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripeGateway: StripeGateway,
    private readonly prisma: PrismaService,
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

  private async processEvent(
    payload: any,
    res: Response,
    businessId?: string,
  ) {
    const eventType: string = payload.type;
    const eventObject = payload.data?.object;

    this.logger.log(
      `Stripe webhook: ${eventType}${businessId ? ` (business=${businessId})` : ''}`,
    );

    // Idempotency check
    const eventId = payload.id;
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { eventId },
    });
    if (existing?.status === 'processed') {
      return res.json({ received: true, status: 'already_processed' });
    }

    await this.prisma.webhookEvent.upsert({
      where: { eventId },
      create: {
        provider: 'stripe',
        eventType,
        eventId,
        payload: payload,
        status: 'processed',
        processedAt: new Date(),
      },
      update: { status: 'processed', processedAt: new Date() },
    });

    // Handle event types
    switch (eventType) {
      case 'payment_intent.succeeded':
        this.logger.log(`Payment succeeded: ${eventObject?.id}`);
        break;
      case 'payment_intent.payment_failed':
        this.logger.log(`Payment failed: ${eventObject?.id}`);
        break;
      case 'charge.refunded':
        this.logger.log(`Refund processed: ${eventObject?.id}`);
        break;
      default:
        this.logger.debug(`Unhandled Stripe event: ${eventType}`);
        break;
    }

    return res.json({ received: true });
  }
}
