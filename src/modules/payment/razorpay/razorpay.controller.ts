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
  UnauthorizedException,
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipThrottle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import {
  RazorpayService,
  RazorpayPaymentVerification,
} from './razorpay.service';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { UserSession } from 'src/lib/common';
import { Session } from '@thallesp/nestjs-better-auth';

@Controller('business/:businessId/razorpay')
export class RazorpayController {
  private readonly logger = new Logger(RazorpayController.name);

  constructor(
    private razorpayService: RazorpayService,
    private prisma: PrismaService,
  ) {}

  /**
   * Create a Razorpay order for client-side checkout
   */
  @Post('create-order')
  @HttpCode(HttpStatus.OK)
  async createOrder(
    @Body() body: { orderId: string; amount: number },
    @Session() session: UserSession,
  ) {
    if (!this.razorpayService.isConfigured) {
      throw new BadRequestException(
        'Razorpay is not configured for this platform',
      );
    }

    const order = await this.prisma.order.findFirst({
      where: { id: body.orderId, deletedAt: null },
    });

    if (!order) throw new BadRequestException('Order not found');

    const razorpayOrder = await this.razorpayService.createOrder({
      amount: body.amount,
      receipt: order.orderNumber,
      notes: { orderId: body.orderId, orderNumber: order.orderNumber },
    });

    return {
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
    };
  }

  /**
   * Verify payment after client-side Razorpay checkout
   */
  @Post('verify-payment')
  @HttpCode(HttpStatus.OK)
  async verifyPayment(
    @Body() body: RazorpayPaymentVerification & { orderId: string },
    @Session() session: UserSession,
  ) {
    const isValid = this.razorpayService.verifyPaymentSignature({
      razorpay_order_id: body.razorpay_order_id,
      razorpay_payment_id: body.razorpay_payment_id,
      razorpay_signature: body.razorpay_signature,
    });

    if (!isValid) {
      throw new BadRequestException('Payment signature verification failed');
    }

    // Payment verified — details can be fetched and recorded by the PaymentService
    const paymentDetails = await this.razorpayService.fetchPayment(
      body.razorpay_payment_id,
    );

    return {
      verified: true,
      paymentId: body.razorpay_payment_id,
      method: paymentDetails.method,
      amount: paymentDetails.amount / 100, // Convert from paise
    };
  }
}

/**
 * Razorpay Webhook Handler (separate controller, no auth required)
 */
@Controller('webhook')
@AllowAnonymous()
@SkipThrottle()
export class RazorpayWebhookController {
  private readonly logger = new Logger(RazorpayWebhookController.name);

  constructor(
    private razorpayService: RazorpayService,
    private prisma: PrismaService,
  ) {}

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

    if (!this.razorpayService.verifyWebhookSignature(rawBody, signature)) {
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

  private async processEvent(
    payload: any,
    res: Response,
    businessId?: string,
  ) {
    const eventType = payload.event;
    const entity =
      payload.payload?.payment?.entity || payload.payload?.refund?.entity;

    this.logger.log(
      `Razorpay webhook: ${eventType}${businessId ? ` (business=${businessId})` : ''}`,
    );

    // Idempotency check
    const eventId = `rzp_${payload.event}_${entity?.id || Date.now()}`;
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { eventId },
    });
    if (existing?.status === 'processed') {
      return res.json({ received: true, status: 'already_processed' });
    }

    await this.prisma.webhookEvent.upsert({
      where: { eventId },
      create: {
        provider: 'razorpay',
        eventType,
        eventId,
        payload: payload,
        status: 'processed',
        processedAt: new Date(),
      },
      update: { status: 'processed', processedAt: new Date() },
    });

    return res.json({ received: true });
  }
}
