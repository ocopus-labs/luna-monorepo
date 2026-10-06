import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Razorpay from 'razorpay';
import crypto from 'crypto';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import { GatewayCredentialsMissingException } from 'src/lib/payments';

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

interface CachedBusinessRazorpay {
  instance: Razorpay;
  keySecret: string;
  webhookSecret: string | null;
  expiresAt: number;
}

@Injectable()
export class RazorpayService {
  private readonly logger = new Logger(RazorpayService.name);

  // Platform-level singleton (existing, for backward compat)
  private platformInstance: Razorpay | null = null;
  private platformKeySecret: string | null = null;
  private platformWebhookSecret: string | null = null;

  // Cache of per-business Razorpay instances (keyed by businessId)
  private businessClients = new Map<string, CachedBusinessRazorpay>();
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  constructor(
    private configService: ConfigService,
    private credentialsService: PaymentCredentialsService,
  ) {
    const keyId = this.configService.get<string>('RAZORPAY_KEY_ID');
    const keySecret = this.configService.get<string>('RAZORPAY_KEY_SECRET');
    this.platformWebhookSecret =
      this.configService.get<string>('RAZORPAY_WEBHOOK_SECRET') || null;

    if (keyId && keySecret) {
      this.platformInstance = new Razorpay({
        key_id: keyId,
        key_secret: keySecret,
      });
      this.platformKeySecret = keySecret;
      this.logger.log('Razorpay initialized (platform-level)');
    } else {
      this.logger.warn(
        'Razorpay platform-level credentials not configured — businesses must provide their own',
      );
    }
  }

  get isConfigured(): boolean {
    return !!this.platformInstance;
  }

  /**
   * Get Razorpay client for a specific business.
   * Uses per-business credentials first, falls back to platform env vars.
   * Caches the client briefly to avoid re-decrypting on every call.
   */
  private async getClientForBusiness(businessId: string): Promise<{
    instance: Razorpay;
    keySecret: string;
    webhookSecret: string | null;
  }> {
    const cached = this.businessClients.get(businessId);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        instance: cached.instance,
        keySecret: cached.keySecret,
        webhookSecret: cached.webhookSecret,
      };
    }

    const cred = await this.credentialsService.getCredential(
      businessId,
      'razorpay',
    );
    if (!cred || !cred.keyId || !cred.secretKey) {
      throw new GatewayCredentialsMissingException('razorpay');
    }

    const instance = new Razorpay({
      key_id: cred.keyId,
      key_secret: cred.secretKey,
    });
    const webhookSecret = cred.webhookSecret || null;

    this.businessClients.set(businessId, {
      instance,
      keySecret: cred.secretKey,
      webhookSecret,
      expiresAt: Date.now() + RazorpayService.CACHE_TTL_MS,
    });

    return { instance, keySecret: cred.secretKey, webhookSecret };
  }

  /**
   * Invalidate cached client for a business (call after credential changes).
   */
  invalidateBusinessCache(businessId: string): void {
    this.businessClients.delete(businessId);
  }

  // ===== Per-business methods =====

  /**
   * Create a Razorpay order for a specific business
   */
  async createOrderForBusiness(
    businessId: string,
    options: RazorpayOrderOptions,
  ): Promise<any> {
    const { instance } = await this.getClientForBusiness(businessId);

    const order = await instance.orders.create({
      amount: Math.round(options.amount * 100), // Convert to paise
      currency: options.currency || 'INR',
      receipt: options.receipt,
      notes: options.notes || {},
    });

    this.logger.log(
      `Razorpay order created for business ${businessId}: ${order.id} for ${options.amount}`,
    );
    return order;
  }

  /**
   * Constant-time comparison of two hex signature strings. Guards against
   * timing side-channels in signature verification. Returns false on a length
   * mismatch instead of throwing (crypto.timingSafeEqual requires equal-length
   * buffers), so a malformed/short signature can't crash verification.
   */
  private timingSafeEqualHex(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
  }

  /**
   * Verify payment signature for a specific business
   */
  async verifyPaymentSignatureForBusiness(
    businessId: string,
    verification: RazorpayPaymentVerification,
  ): Promise<boolean> {
    let keySecret: string;
    try {
      const client = await this.getClientForBusiness(businessId);
      keySecret = client.keySecret;
    } catch {
      return false;
    }
    if (!keySecret) return false;

    const body =
      verification.razorpay_order_id + '|' + verification.razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(body)
      .digest('hex');

    return this.timingSafeEqualHex(
      expectedSignature,
      verification.razorpay_signature,
    );
  }

  /**
   * Fetch payment details for a specific business
   */
  async fetchPaymentForBusiness(
    businessId: string,
    paymentId: string,
  ): Promise<any> {
    const { instance } = await this.getClientForBusiness(businessId);
    return instance.payments.fetch(paymentId);
  }

  /**
   * Fetch a Razorpay order for a specific business. Used to bind a verified
   * payment back to the order we created it for (notes.orderId + amount),
   * since the checkout signature alone only proves (order_id, payment_id).
   */
  async fetchOrderForBusiness(
    businessId: string,
    razorpayOrderId: string,
  ): Promise<any> {
    const { instance } = await this.getClientForBusiness(businessId);
    return instance.orders.fetch(razorpayOrderId);
  }

  /**
   * Capture an `authorized` payment for a specific business (accounts without
   * auto-capture). `amountPaise` must be the authorized amount in the smallest
   * currency unit.
   */
  async capturePaymentForBusiness(
    businessId: string,
    paymentId: string,
    amountPaise: number,
    currency: string,
  ): Promise<any> {
    const { instance } = await this.getClientForBusiness(businessId);
    return instance.payments.capture(paymentId, amountPaise, currency);
  }

  /**
   * Process a refund for a specific business
   */
  async createRefundForBusiness(
    businessId: string,
    paymentId: string,
    amount?: number,
    notes?: Record<string, string>,
  ): Promise<any> {
    const { instance } = await this.getClientForBusiness(businessId);

    const refundOptions: any = { notes: notes || {} };
    if (amount) {
      refundOptions.amount = Math.round(amount * 100); // paise
    }

    const refund = await instance.payments.refund(paymentId, refundOptions);
    this.logger.log(
      `Razorpay refund created for business ${businessId}: ${refund.id} for payment ${paymentId}`,
    );
    return refund;
  }

  /**
   * Find a refund we already created on this payment, by the `refund_key` we
   * put in its notes. Used to make gateway refunds idempotent: before creating
   * (or after a crash mid-refund) we look for the earlier attempt so the
   * customer is never refunded twice. Returns null when there is none.
   */
  async findRefundByKeyForBusiness(
    businessId: string,
    paymentId: string,
    refundKey: string,
  ): Promise<any | null> {
    const { instance } = await this.getClientForBusiness(businessId);
    const list = await instance.payments.fetchMultipleRefund(paymentId, {
      count: 100,
    });
    const items = (list?.items ?? []) as Array<{
      notes?: Record<string, unknown> | unknown[];
    }>;
    return (
      items.find(
        (r) =>
          !!r.notes &&
          !Array.isArray(r.notes) &&
          r.notes.refund_key === refundKey,
      ) ?? null
    );
  }

  /**
   * Generate UPI QR code for a specific business
   */
  async createQrCodeForBusiness(
    businessId: string,
    options: {
      amount: number;
      description?: string;
      customerId?: string;
      closeBy?: number; // Unix timestamp
    },
  ): Promise<any> {
    const { instance } = await this.getClientForBusiness(businessId);

    const qr = await (instance as any).qrCode.create({
      type: 'upi_qr',
      name: options.description || 'Payment',
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: Math.round(options.amount * 100),
      description: options.description || 'Order payment',
      close_by: options.closeBy || Math.floor(Date.now() / 1000) + 1800, // 30 min default
    });

    this.logger.log(`Razorpay QR created for business ${businessId}: ${qr.id}`);
    return qr;
  }

  /**
   * Verify webhook signature for a specific business
   */
  async verifyWebhookSignatureForBusiness(
    businessId: string,
    body: string,
    signature: string,
  ): Promise<boolean> {
    let webhookSecret: string | null;
    try {
      const client = await this.getClientForBusiness(businessId);
      webhookSecret = client.webhookSecret;
    } catch {
      return false;
    }
    if (!webhookSecret) return false;

    const expectedSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(body)
      .digest('hex');

    return this.timingSafeEqualHex(expectedSignature, signature);
  }

  // ===== Platform-level methods (kept for backward compat) =====

  /**
   * Create a Razorpay order (needed before accepting payment)
   */
  async createOrder(options: RazorpayOrderOptions): Promise<any> {
    if (!this.platformInstance)
      throw new BadRequestException('Razorpay is not configured');

    const order = await this.platformInstance.orders.create({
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
    const keySecret =
      this.platformKeySecret ||
      this.configService.get<string>('RAZORPAY_KEY_SECRET');
    if (!keySecret) return false;

    const body =
      verification.razorpay_order_id + '|' + verification.razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(body)
      .digest('hex');

    return this.timingSafeEqualHex(
      expectedSignature,
      verification.razorpay_signature,
    );
  }

  /**
   * Fetch payment details from Razorpay
   */
  async fetchPayment(paymentId: string): Promise<any> {
    if (!this.platformInstance)
      throw new BadRequestException('Razorpay is not configured');
    return this.platformInstance.payments.fetch(paymentId);
  }

  /**
   * Process a refund via Razorpay
   */
  async createRefund(
    paymentId: string,
    amount?: number,
    notes?: Record<string, string>,
  ): Promise<any> {
    if (!this.platformInstance)
      throw new BadRequestException('Razorpay is not configured');

    const refundOptions: any = { notes: notes || {} };
    if (amount) {
      refundOptions.amount = Math.round(amount * 100); // paise
    }

    const refund = await this.platformInstance.payments.refund(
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
    if (!this.platformInstance)
      throw new BadRequestException('Razorpay is not configured');

    const qr = await (this.platformInstance as any).qrCode.create({
      type: 'upi_qr',
      name: options.description || 'Payment',
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: Math.round(options.amount * 100),
      description: options.description || 'Order payment',
      close_by: options.closeBy || Math.floor(Date.now() / 1000) + 1800, // 30 min default
    });

    this.logger.log(`Razorpay QR created: ${qr.id}`);
    return qr;
  }

  /**
   * Verify webhook signature
   */
  verifyWebhookSignature(body: string, signature: string): boolean {
    if (!this.platformWebhookSecret) return false;

    const expectedSignature = crypto
      .createHmac('sha256', this.platformWebhookSecret)
      .update(body)
      .digest('hex');

    return this.timingSafeEqualHex(expectedSignature, signature);
  }
}
