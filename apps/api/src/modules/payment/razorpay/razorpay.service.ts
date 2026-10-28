import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Razorpay from 'razorpay';
import crypto from 'crypto';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import {
  GatewayCredentialsMissingException,
  gatewayErrorStatus,
  toGatewayMinorUnits,
} from 'src/lib/payments';

export interface RazorpayOrderOptions {
  /** Major units (₹123.45); converted to the currency's smallest unit here. */
  amount: number;
  /** ISO 4217 code; INR when absent. */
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

/**
 * Refund-only access to payments taken on the platform's own Razorpay account
 * while the old platform-key fallback existed (BE-RZP-20, D3). Off unless the
 * deployment sets `RAZORPAY_LEGACY_PLATFORM_REFUNDS=true` and still has the
 * `RAZORPAY_KEY_*` keys. It can only look up and create refunds, and verify
 * the platform webhook (recorded and ACKed, never settled). It never creates
 * an order, QR or payment, and never verifies a checkout.
 */
export const LEGACY_PLATFORM_REFUNDS_FLAG = 'RAZORPAY_LEGACY_PLATFORM_REFUNDS';

/**
 * Razorpay saying this account has no such payment (`400 BAD_REQUEST_ERROR
 * "The id provided does not exist"`, or a 404). Any other 400 is a real
 * refusal about a payment the account does have.
 */
function isNotOnThisAccount(error: unknown): boolean {
  const status = gatewayErrorStatus(error);
  if (status === 404) return true;
  if (status !== 400) return false;
  const description = (error as { error?: { description?: unknown } })?.error
    ?.description;
  return typeof description === 'string' && /does not exist/i.test(description);
}

@Injectable()
export class RazorpayService {
  private readonly logger = new Logger(RazorpayService.name);

  // Each business collects on its own Razorpay account: there is no platform
  // fallback for customer payments (BE-RZP-20, ORD-15). `RAZORPAY_*` env keys
  // are read only for the legacy refund path below.
  private readonly legacyPlatform: Razorpay | null = null;
  private readonly legacyWebhookSecret: string | null = null;

  // Cache of per-business Razorpay instances (keyed by businessId)
  private businessClients = new Map<string, CachedBusinessRazorpay>();
  private static readonly CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

  constructor(
    private configService: ConfigService,
    private credentialsService: PaymentCredentialsService,
  ) {
    const legacy =
      String(
        this.configService.get<string>(LEGACY_PLATFORM_REFUNDS_FLAG) ?? '',
      ).toLowerCase() === 'true';
    if (!legacy) return;
    const keyId = this.configService.get<string>('RAZORPAY_KEY_ID');
    const keySecret = this.configService.get<string>('RAZORPAY_KEY_SECRET');
    if (!keyId || !keySecret) {
      this.logger.warn(
        `${LEGACY_PLATFORM_REFUNDS_FLAG}=true but RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set: legacy refunds are off`,
      );
      return;
    }
    this.legacyPlatform = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });
    this.legacyWebhookSecret =
      this.configService.get<string>('RAZORPAY_WEBHOOK_SECRET') || null;
    this.logger.warn(
      'Razorpay legacy platform refunds are ON (refund-only, for payments taken on the platform account before BE-RZP-20)',
    );
  }

  /** Is the refund-only legacy platform path enabled on this deployment? */
  get legacyPlatformRefundsEnabled(): boolean {
    return this.legacyPlatform !== null;
  }

  /**
   * Get Razorpay client for a specific business, from the business's own
   * credentials only. A business without them gets GATEWAY_NOT_CONFIGURED.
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
    if (!cred || cred.source !== 'business' || !cred.keyId || !cred.secretKey) {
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
   * Run a refund call on the business's own account. Only when the legacy
   * flag is on, and only when the business has no keys or its account says
   * the payment doesn't exist there, retry it on the platform account. A
   * payment id lives on exactly one account, so this can't refund twice.
   *
   * Errors keep their meaning for PaymentService, which decides between
   * "refused, nothing refunded" and "outcome unknown, keep pending":
   * - the platform doesn't know the payment either: the business's own error
   *   wins (credentials missing stays credentials missing; a refusal stays a
   *   refusal);
   * - anything else from the platform (a real refusal, a 5xx, a timeout) is
   *   the platform's own error, never masked as a definitive 400.
   */
  private async withLegacyRefundFallback<T>(
    businessId: string,
    paymentId: string,
    call: (instance: Razorpay) => Promise<T>,
  ): Promise<T> {
    let instance: Razorpay | null = null;
    let businessError: unknown;
    try {
      instance = (await this.getClientForBusiness(businessId)).instance;
    } catch (error) {
      if (
        !this.legacyPlatform ||
        !(error instanceof GatewayCredentialsMissingException)
      ) {
        throw error;
      }
      businessError = error;
    }
    if (instance) {
      try {
        return await call(instance);
      } catch (error) {
        if (!this.legacyPlatform || !isNotOnThisAccount(error)) throw error;
        businessError = error;
      }
    }

    let result: T;
    try {
      result = await call(this.legacyPlatform);
    } catch (platformError) {
      throw isNotOnThisAccount(platformError) ? businessError : platformError;
    }
    this.logger.warn(
      `Legacy platform refund path used for business ${businessId}, payment ${paymentId}`,
    );
    return result;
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

    const currency = options.currency || 'INR';
    const order = await instance.orders.create({
      // CH-1c: the currency's own smallest unit (paise, yen, fils).
      amount: toGatewayMinorUnits('razorpay', options.amount, currency),
      currency,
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
   * Process a refund for a specific business. `money.amount` is in major
   * units of `money.currency` (the payment's currency) and is sent in that
   * currency's smallest unit (CH-1c); no `money` = a full refund.
   */
  async createRefundForBusiness(
    businessId: string,
    paymentId: string,
    money?: { amount: number; currency: string },
    notes?: Record<string, string>,
  ): Promise<any> {
    const refundOptions: any = { notes: notes || {} };
    if (money?.amount) {
      refundOptions.amount = toGatewayMinorUnits(
        'razorpay',
        money.amount,
        money.currency,
      );
    }

    const refund = await this.withLegacyRefundFallback(
      businessId,
      paymentId,
      (instance) => instance.payments.refund(paymentId, refundOptions),
    );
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
    const list = await this.withLegacyRefundFallback(
      businessId,
      paymentId,
      (instance) =>
        instance.payments.fetchMultipleRefund(paymentId, { count: 100 }),
    );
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
      // UPI is rupees only.
      payment_amount: toGatewayMinorUnits('razorpay', options.amount, 'INR'),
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

  /**
   * Verify an event on the platform webhook (`/webhook/razorpay`). Only the
   * legacy refund path has a secret for it; otherwise every event is refused.
   * Its events are recorded and ACKed, never settled.
   */
  verifyLegacyPlatformWebhookSignature(
    body: string,
    signature: string,
  ): boolean {
    if (!this.legacyPlatform || !this.legacyWebhookSecret || !signature) {
      return false;
    }
    const expectedSignature = crypto
      .createHmac('sha256', this.legacyWebhookSecret)
      .update(body)
      .digest('hex');
    return this.timingSafeEqualHex(expectedSignature, signature);
  }
}
