import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import {
  encryptField,
  decryptField,
  isEncryptionEnabled,
} from 'src/lib/crypto/field-encryption';
import type {
  PaymentProvider,
  StoredPaymentCredential,
  DecryptedPaymentCredential,
  MaskedPaymentCredential,
} from './interfaces/payment-credentials.interface';

export interface UpdateCredentialInput {
  enabled?: boolean;
  mode?: 'test' | 'live';
  publishableKey?: string; // for Stripe
  keyId?: string; // for Razorpay
  secretKey?: string; // plain text - will be encrypted
  webhookSecret?: string; // plain text - will be encrypted
}

@Injectable()
export class PaymentCredentialsService {
  private readonly logger = new Logger(PaymentCredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly auditLog: AuditLogService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private readonly PROVIDERS: PaymentProvider[] = [
    'stripe',
    'razorpay',
    'dodo',
  ];

  /**
   * Invalidate cached gateway clients for a business after credential writes.
   * Uses ModuleRef + dynamic import to avoid the circular dependency that
   * would arise if payment-credentials statically imported the payment module.
   * Silently no-ops if the gateway isn't available (e.g. during early init).
   */
  private async invalidateGatewayCaches(businessId: string): Promise<void> {
    try {
      const { StripeGateway } =
        await import('src/modules/payment/gateways/stripe.gateway');
      const stripeGateway = this.moduleRef.get(StripeGateway, {
        strict: false,
      });
      stripeGateway?.invalidateBusinessCache(businessId);
    } catch {
      // Gateway not available — fine
    }

    try {
      const { RazorpayService } =
        await import('src/modules/payment/razorpay/razorpay.service');
      const razorpayService = this.moduleRef.get(RazorpayService, {
        strict: false,
      });
      razorpayService?.invalidateBusinessCache(businessId);
    } catch {
      // Gateway not available — fine
    }
  }

  /**
   * Get the effective credentials for a business + provider.
   * Returns decrypted credential ready for gateway initialization.
   * Falls back to platform env vars if business has not configured.
   * Returns null if neither source has credentials.
   */
  async getCredential(
    businessId: string,
    provider: PaymentProvider,
  ): Promise<DecryptedPaymentCredential | null> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true, franchiseId: true, configSource: true },
    });
    if (!restaurant) return null;

    // Get effective settings considering franchise inheritance
    let effectiveSettings = (restaurant.settings || {}) as Record<string, any>;
    if (restaurant.franchiseId && restaurant.configSource !== 'local') {
      const franchise = await this.prisma.franchise.findUnique({
        where: { id: restaurant.franchiseId },
        select: { settings: true },
      });
      if (franchise) {
        const franchiseSettings = (franchise.settings || {}) as Record<
          string,
          any
        >;
        if (restaurant.configSource === 'franchise') {
          effectiveSettings = franchiseSettings;
        } else if (restaurant.configSource === 'hybrid') {
          // Merge: location overrides franchise
          effectiveSettings = {
            ...franchiseSettings,
            ...effectiveSettings,
            paymentCredentials: {
              ...(franchiseSettings?.paymentCredentials || {}),
              ...(effectiveSettings?.paymentCredentials || {}),
            },
          };
        }
      }
    }

    const stored = effectiveSettings?.paymentCredentials?.[provider] as
      StoredPaymentCredential | undefined;

    if (stored && stored.enabled && stored.encryptedSecretKey) {
      return {
        provider,
        enabled: true,
        mode: stored.mode || 'test',
        publishableKey: stored.publishableKey,
        keyId: stored.keyId,
        secretKey: decryptField(stored.encryptedSecretKey),
        webhookSecret: stored.encryptedWebhookSecret
          ? decryptField(stored.encryptedWebhookSecret)
          : undefined,
        source: 'business',
      };
    }

    // Customer-facing charges (Stripe / Razorpay) must settle into the
    // business's own merchant account. Falling back to the platform's keys
    // would collect tenant money on the platform account (payment
    // aggregation) and verify tenant webhooks with the platform secret
    // (ORD-15). Only an explicit platform-collect deployment opts back in.
    // Dodo is platform billing and keeps the env fallback.
    if (provider !== 'dodo' && !this.platformCollectEnabled()) {
      return null;
    }
    return this.getPlatformCredential(provider);
  }

  /**
   * `PAYMENTS_ALLOW_PLATFORM_COLLECT=true` lets businesses without their own
   * Stripe/Razorpay keys take payments on the platform's account. Off by
   * default; a platform-level decision, not a per-business setting.
   */
  private platformCollectEnabled(): boolean {
    return (
      String(
        this.config.get<string>('PAYMENTS_ALLOW_PLATFORM_COLLECT') ?? '',
      ).toLowerCase() === 'true'
    );
  }

  /**
   * Get platform-level credentials from env vars (backward compat).
   */
  private getPlatformCredential(
    provider: PaymentProvider,
  ): DecryptedPaymentCredential | null {
    switch (provider) {
      case 'stripe': {
        const secretKey = this.config.get<string>('STRIPE_SECRET_KEY');
        if (!secretKey) return null;
        return {
          provider: 'stripe',
          enabled: true,
          mode: secretKey.startsWith('sk_live_') ? 'live' : 'test',
          publishableKey: this.config.get<string>('STRIPE_PUBLISHABLE_KEY'),
          secretKey,
          webhookSecret: this.config.get<string>('STRIPE_WEBHOOK_SECRET'),
          source: 'platform',
        };
      }
      case 'razorpay': {
        const keyId = this.config.get<string>('RAZORPAY_KEY_ID');
        const secretKey = this.config.get<string>('RAZORPAY_KEY_SECRET');
        if (!keyId || !secretKey) return null;
        return {
          provider: 'razorpay',
          enabled: true,
          mode: keyId.startsWith('rzp_live_') ? 'live' : 'test',
          keyId,
          secretKey,
          webhookSecret: this.config.get<string>('RAZORPAY_WEBHOOK_SECRET'),
          source: 'platform',
        };
      }
      case 'dodo': {
        const apiKey = this.config.get<string>('DODO_API_KEY');
        if (!apiKey) return null;
        return {
          provider: 'dodo',
          enabled: true,
          mode:
            this.config.get<string>('DODO_TEST_MODE') === 'true'
              ? 'test'
              : 'live',
          secretKey: apiKey,
          webhookSecret: this.config.get<string>('DODO_WEBHOOK_SECRET'),
          source: 'platform',
        };
      }
    }
  }

  /**
   * Get masked credentials for all providers for display in settings UI.
   * Never returns secrets.
   */
  async getMaskedCredentials(
    businessId: string,
  ): Promise<MaskedPaymentCredential[]> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true, franchiseId: true, configSource: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    // Resolve effective settings with franchise inheritance, matching
    // getCredential() so the POS sees the same creds online ordering uses.
    let effectiveSettings = (restaurant.settings || {}) as Record<string, any>;
    if (restaurant.franchiseId && restaurant.configSource !== 'local') {
      const franchise = await this.prisma.franchise.findUnique({
        where: { id: restaurant.franchiseId },
        select: { settings: true },
      });
      if (franchise) {
        const franchiseSettings = (franchise.settings || {}) as Record<
          string,
          any
        >;
        if (restaurant.configSource === 'franchise') {
          effectiveSettings = franchiseSettings;
        } else if (restaurant.configSource === 'hybrid') {
          effectiveSettings = {
            ...franchiseSettings,
            ...effectiveSettings,
            paymentCredentials: {
              ...(franchiseSettings?.paymentCredentials || {}),
              ...(effectiveSettings?.paymentCredentials || {}),
            },
          };
        }
      }
    }

    const creds = (effectiveSettings?.paymentCredentials || {}) as Record<
      string,
      StoredPaymentCredential | undefined
    >;

    return this.PROVIDERS.map((provider) => {
      const stored = creds[provider];

      if (!stored || !stored.encryptedSecretKey) {
        // Check platform fallback (same rule as getCredential: Stripe and
        // Razorpay only when platform-collect is explicitly enabled)
        const platform =
          provider === 'dodo' || this.platformCollectEnabled()
            ? this.getPlatformCredential(provider)
            : null;
        return {
          provider,
          enabled: !!platform,
          mode: platform?.mode || 'test',
          publishableKey: platform?.publishableKey,
          keyId: platform?.keyId,
          secretKeyLastFour: platform?.secretKey
            ? platform.secretKey.slice(-4)
            : undefined,
          hasSecretKey: !!platform?.secretKey,
          hasWebhookSecret: !!platform?.webhookSecret,
          source: platform ? 'platform' : 'none',
        };
      }

      return {
        provider,
        enabled: stored.enabled,
        mode: stored.mode || 'test',
        publishableKey: stored.publishableKey,
        keyId: stored.keyId,
        secretKeyLastFour: stored.lastFour,
        hasSecretKey: !!stored.encryptedSecretKey,
        hasWebhookSecret: !!stored.encryptedWebhookSecret,
        lastVerifiedAt: stored.lastVerifiedAt,
        source: 'business',
      };
    });
  }

  /**
   * Update credentials for a business + provider.
   * Plaintext secrets are encrypted before storage.
   * If a secret field is not provided (undefined), existing encrypted value is kept.
   */
  async updateCredential(
    businessId: string,
    provider: PaymentProvider,
    input: UpdateCredentialInput,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<MaskedPaymentCredential> {
    if (!isEncryptionEnabled()) {
      throw new BadRequestException(
        'Field encryption is not configured on the server. Set FIELD_ENCRYPTION_KEY to store payment credentials.',
      );
    }

    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    const existingSettings = (restaurant.settings || {}) as Record<string, any>;
    const existingCreds = (existingSettings.paymentCredentials || {}) as Record<
      string,
      StoredPaymentCredential
    >;
    const existing = existingCreds[provider] || ({} as StoredPaymentCredential);

    const updated: StoredPaymentCredential = {
      enabled: input.enabled ?? existing.enabled ?? false,
      mode: input.mode ?? existing.mode ?? 'test',
      publishableKey:
        input.publishableKey !== undefined
          ? input.publishableKey
          : existing.publishableKey,
      keyId: input.keyId !== undefined ? input.keyId : existing.keyId,
      encryptedSecretKey: existing.encryptedSecretKey,
      encryptedWebhookSecret: existing.encryptedWebhookSecret,
      lastFour: existing.lastFour,
      lastVerifiedAt: existing.lastVerifiedAt,
      updatedBy: userId,
      updatedAt: new Date().toISOString(),
    };

    // Encrypt new secrets if provided
    if (input.secretKey !== undefined) {
      if (input.secretKey === '') {
        updated.encryptedSecretKey = undefined;
        updated.lastFour = undefined;
      } else {
        updated.encryptedSecretKey = encryptField(input.secretKey);
        updated.lastFour = input.secretKey.slice(-4);
      }
      // Clear verification timestamp on key change
      updated.lastVerifiedAt = undefined;
    }

    if (input.webhookSecret !== undefined) {
      updated.encryptedWebhookSecret =
        input.webhookSecret === ''
          ? undefined
          : encryptField(input.webhookSecret);
    }

    const newSettings = {
      ...existingSettings,
      paymentCredentials: {
        ...existingCreds,
        [provider]: updated,
      },
    };

    await this.prisma.restaurant.update({
      where: { id: businessId },
      data: { settings: newSettings as object },
    });

    // Invalidate any cached gateway clients so the new credentials take
    // effect immediately rather than waiting for the 5-minute cache TTL.
    await this.invalidateGatewayCaches(businessId);

    // Audit log (don't log the actual secret)
    await this.auditLog.create(
      businessId,
      userId,
      'payment_credentials.update',
      'payment_credentials',
      provider,
      {
        provider,
        enabled: updated.enabled,
        mode: updated.mode,
        secretKeyChanged: input.secretKey !== undefined,
        webhookSecretChanged: input.webhookSecret !== undefined,
      },
      context,
    );

    this.logger.log(
      `Payment credential updated: ${businessId}/${provider} by ${userId}`,
    );

    const masked = await this.getMaskedCredentials(businessId);
    return masked.find((m) => m.provider === provider);
  }

  /**
   * Delete credentials for a business + provider.
   */
  async deleteCredential(
    businessId: string,
    provider: PaymentProvider,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    const existingSettings = (restaurant.settings || {}) as Record<string, any>;
    const existingCreds = (existingSettings.paymentCredentials || {}) as Record<
      string,
      any
    >;
    delete existingCreds[provider];

    await this.prisma.restaurant.update({
      where: { id: businessId },
      data: {
        settings: {
          ...existingSettings,
          paymentCredentials: existingCreds,
        } as object,
      },
    });

    // Invalidate any cached gateway clients so the removal takes effect
    // immediately rather than waiting for the 5-minute cache TTL.
    await this.invalidateGatewayCaches(businessId);

    await this.auditLog.create(
      businessId,
      userId,
      'payment_credentials.delete',
      'payment_credentials',
      provider,
      { provider },
      context,
    );

    this.logger.log(
      `Payment credential deleted: ${businessId}/${provider} by ${userId}`,
    );
  }

  /**
   * Verify credentials by making a lightweight call to the gateway.
   * Updates lastVerifiedAt on success.
   */
  async verifyCredential(
    businessId: string,
    provider: PaymentProvider,
  ): Promise<{ success: boolean; error?: string }> {
    const cred = await this.getCredential(businessId, provider);
    if (!cred) {
      return { success: false, error: 'No credentials configured' };
    }

    try {
      switch (provider) {
        case 'stripe': {
          // Lightweight Stripe ping
          const StripeMod = await import('stripe');
          const Stripe = (StripeMod as any).default || StripeMod;
          const stripe = new Stripe(cred.secretKey);
          await stripe.balance.retrieve();
          break;
        }
        case 'razorpay': {
          // Razorpay doesn't have a ping — try listing orders with limit 1
          const RazorpayMod = await import('razorpay');
          const Razorpay = (RazorpayMod as any).default || RazorpayMod;
          const rzp = new Razorpay({
            key_id: cred.keyId,
            key_secret: cred.secretKey,
          });
          await rzp.orders.all({ count: 1 });
          break;
        }
        case 'dodo': {
          // Dodo doesn't expose a simple ping; just validate the key format
          if (!cred.secretKey || cred.secretKey.length < 20) {
            throw new Error('Invalid API key format');
          }
          break;
        }
      }

      // Mark as verified (only if it's a business credential, not platform)
      if (cred.source === 'business') {
        const restaurant = await this.prisma.restaurant.findUnique({
          where: { id: businessId },
          select: { settings: true },
        });
        const settings = (restaurant.settings || {}) as Record<string, any>;
        const creds = settings.paymentCredentials || {};
        if (creds[provider]) {
          creds[provider].lastVerifiedAt = new Date().toISOString();
          await this.prisma.restaurant.update({
            where: { id: businessId },
            data: {
              settings: { ...settings, paymentCredentials: creds } as object,
            },
          });
        }
      }

      return { success: true };
    } catch (error: any) {
      this.logger.warn(
        `Credential verification failed for ${businessId}/${provider}: ${error.message}`,
      );
      return { success: false, error: error.message };
    }
  }
}
