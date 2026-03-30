import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Razorpay from 'razorpay';
import crypto from 'crypto';

export interface RazorpayOrderOptions {
  amount: number; // in smallest currency unit (paise for INR)
  currency?: string;
  receipt?: string;
  notes?: Record<string, string>;
}

export interface RazorpayPaymentVerification {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

@Injectable()
export class RazorpayService {
  private readonly logger = new Logger(RazorpayService.name);
  private instance: Razorpay | null = null;
  private webhookSecret: string | null = null;

  constructor(private configService: ConfigService) {
    const keyId = this.configService.get<string>('RAZORPAY_KEY_ID');
    const keySecret = this.configService.get<string>('RAZORPAY_KEY_SECRET');
    this.webhookSecret =
      this.configService.get<string>('RAZORPAY_WEBHOOK_SECRET') || null;

    if (keyId && keySecret) {
      this.instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
      this.logger.log('Razorpay initialized');
    } else {
      this.logger.warn(
        'Razorpay not configured — missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET',
      );
    }
  }

  get isConfigured(): boolean {
    return !!this.instance;
  }

  /**
   * Create a Razorpay order (needed before accepting payment)
   */
  async createOrder(options: RazorpayOrderOptions): Promise<any> {
    if (!this.instance)
      throw new BadRequestException('Razorpay is not configured');

    const order = await this.instance.orders.create({
      amount: Math.round(options.amount * 100), // Convert to paise
      currency: options.currency || 'INR',
      receipt: options.receipt,
      notes: options.notes || {},
    });

    this.logger.log(
      `Razorpay order created: ${order.id} for ${options.amount}`,
    );
    return order;
  }

  /**
   * Verify payment signature after client-side checkout
   */
  verifyPaymentSignature(verification: RazorpayPaymentVerification): boolean {
    const keySecret = this.configService.get<string>('RAZORPAY_KEY_SECRET');
    if (!keySecret) return false;

    const body =
      verification.razorpay_order_id + '|' + verification.razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(body)
      .digest('hex');

    return expectedSignature === verification.razorpay_signature;
  }

  /**
   * Fetch payment details from Razorpay
   */
  async fetchPayment(paymentId: string): Promise<any> {
    if (!this.instance)
      throw new BadRequestException('Razorpay is not configured');
    return this.instance.payments.fetch(paymentId);
  }

  /**
   * Process a refund via Razorpay
   */
  async createRefund(
    paymentId: string,
    amount?: number,
    notes?: Record<string, string>,
  ): Promise<any> {
    if (!this.instance)
      throw new BadRequestException('Razorpay is not configured');

    const refundOptions: any = { notes: notes || {} };
    if (amount) {
      refundOptions.amount = Math.round(amount * 100); // paise
    }

    const refund = await this.instance.payments.refund(
      paymentId,
      refundOptions,
    );
    this.logger.log(
      `Razorpay refund created: ${refund.id} for payment ${paymentId}`,
    );
    return refund;
  }

  /**
   * Generate UPI QR code for payment
   */
  async createQrCode(options: {
    amount: number;
    description?: string;
    customerId?: string;
    closeBy?: number; // Unix timestamp
  }): Promise<any> {
    if (!this.instance)
      throw new BadRequestException('Razorpay is not configured');

    const qr = await (this.instance as any).qrCode.create({
      type: 'upi_qr',
      name: options.description || 'Payment',
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: Math.round(options.amount * 100),
      description: options.description || 'Order payment',
      close_by:
        options.closeBy || Math.floor(Date.now() / 1000) + 1800, // 30 min default
    });

    this.logger.log(`Razorpay QR created: ${qr.id}`);
    return qr;
  }

  /**
   * Verify webhook signature
   */
  verifyWebhookSignature(body: string, signature: string): boolean {
    if (!this.webhookSecret) return false;

    const expectedSignature = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(body)
      .digest('hex');

    return expectedSignature === signature;
  }
}
