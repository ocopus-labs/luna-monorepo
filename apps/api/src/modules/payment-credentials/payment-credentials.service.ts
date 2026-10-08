import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { readSettingsForUpdate } from 'src/lib/common/utils/business-settings.util';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import {
  encryptField,
  decryptField,
  isEncryptionEnabled,
} from 'src/lib/crypto/field-encryption';
import {
  BLOCKING_GATEWAY_ISSUES,
  BUSINESS_GATEWAYS,
  type BusinessGateway,
  type GatewayIssue,
} from '@ocopus/domain';
import type { GatewayReadinessDto, PaymentsReadinessDto } from './dto';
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
   * Test keys take no real money. In production they block readiness (a
   * storefront would mark orders paid that nobody paid for) unless the
   * deployment opts in with `PAYMENTS_ALLOW_TEST_MODE=true` (staging).
   */
  private testModeBlocks(): boolean {
    const allow =
      String(
        this.config.get<string>('PAYMENTS_ALLOW_TEST_MODE') ?? '',
      ).toLowerCase() === 'true';
    return this.config.get<string>('NODE_ENV') === 'production' && !allow;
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

    // Dodo is platform billing, not a business gateway: not listed (SET-FR-18).
    return BUSINESS_GATEWAYS.map((provider) => {
      const stored = creds[provider];

      if (!stored || !stored.encryptedSecretKey) {
        // Platform fallback (same rule as getCredential: Stripe and Razorpay
        // only when platform-collect is explicitly enabled).
        const platform = this.platformCollectEnabled()
          ? this.getPlatformCredential(provider)
          : null;
        return {
          provider,
          enabled: !!platform,
          mode: platform?.mode || 'test',
          publishableKey: platform?.publishableKey,
          keyId: platform?.keyId,
          // Never even part of the platform's own secret (BE-SET-05).
          secretKeyLastFour: undefined,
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
   * Can this business take online payments, and if not, why (BE-SET-03)?
   * Built from the masked view (franchise inheritance and the platform-collect
   * rule included), so it never touches a secret. Shared by the settings
   * screens and the online-ordering / QR-prepayment save checks.
   */
  async getReadiness(businessId: string): Promise<PaymentsReadinessDto> {
    const [masked, upiRow] = await Promise.all([
      this.getMaskedCredentials(businessId),
      this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { settings: true },
      }),
    ]);
    const upi = ((upiRow?.settings as Record<string, any> | null)?.upi ??
      {}) as { enabled?: boolean; vpa?: string };
    return evaluatePaymentsReadiness(masked, {
      platformCollect: this.platformCollectEnabled(),
      upiEnabled: upi.enabled === true,
      upiVpa: typeof upi.vpa === 'string' ? upi.vpa : '',
      // Same check as DodoService.isOrderPaymentConfigured: the platform
      // checkout QR customers pay through when UPI is off.
      qrCheckout: !!this.config.get<string>('DODO_ORDER_PRODUCT_ID'),
      testModeBlocks: this.testModeBlocks(),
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
    // Trim once, so the checked value is the stored value (a pasted key
    // often carries a space or newline).
    input = trimCredentialInput(input);
    assertCredentialKeyShapes(provider, input);

    // Read-modify-write under the business row lock (business-settings.util).
    const updated = await this.prisma.$transaction(async (tx) => {
      const existingSettings = await readSettingsForUpdate(tx, businessId);
      const existingCreds = (existingSettings.paymentCredentials ||
        {}) as Record<string, StoredPaymentCredential>;
      const existing =
        existingCreds[provider] || ({} as StoredPaymentCredential);

      // The mode is what the keys say, not what the form says (BE-SET-06):
      // a `rzp_test_` key saved as "live" would let a test checkout mark
      // real orders paid.
      const keyMode = credentialKeyMode(provider, {
        publishableKey: input.publishableKey ?? existing.publishableKey,
        keyId: input.keyId ?? existing.keyId,
        secretKey: input.secretKey,
      });
      if (keyMode && input.mode && input.mode !== keyMode) {
        throw new BadRequestException({
          code: 'CREDENTIAL_MODE_MISMATCH',
          message: `These are ${keyMode} keys. Switch the mode to ${keyMode === 'live' ? 'Live' : 'Test'}, or paste ${input.mode} keys.`,
          details: { provider, keyMode, mode: input.mode },
        });
      }

      const updated: StoredPaymentCredential = {
        enabled: input.enabled ?? existing.enabled ?? false,
        mode: keyMode ?? input.mode ?? existing.mode ?? 'test',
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

      await tx.restaurant.update({
        where: { id: businessId },
        data: { settings: newSettings as object },
      });
      return updated;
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
    await this.prisma.$transaction(async (tx) => {
      const existingSettings = await readSettingsForUpdate(tx, businessId);
      const existingCreds = {
        ...((existingSettings.paymentCredentials || {}) as Record<string, any>),
      };
      delete existingCreds[provider];

      await tx.restaurant.update({
        where: { id: businessId },
        data: {
          settings: {
            ...existingSettings,
            paymentCredentials: existingCreds,
          } as object,
        },
      });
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
        await this.prisma.$transaction(async (tx) => {
          const settings = await readSettingsForUpdate(tx, businessId);
          const creds = { ...(settings.paymentCredentials || {}) };
          if (!creds[provider]) return;
          creds[provider] = {
            ...creds[provider],
            lastVerifiedAt: new Date().toISOString(),
          };
          await tx.restaurant.update({
            where: { id: businessId },
            data: {
              settings: { ...settings, paymentCredentials: creds } as object,
            },
          });
        });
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

/** Blocking first, then warnings (the order the UI lists them in). */
function gatewayIssues(c: MaskedPaymentCredential): GatewayIssue[] {
  if (c.source === 'none') return ['not_configured'];
  const issues: GatewayIssue[] = [];
  if (!c.enabled) issues.push('disabled');
  if (!c.hasSecretKey) issues.push('secret_missing');
  // Stripe settles only by webhook; Razorpay confirms by webhook too.
  if (!c.hasWebhookSecret) issues.push('webhook_secret_missing');
  if (c.mode === 'test') issues.push('test_mode');
  if (c.source === 'business' && !c.lastVerifiedAt) issues.push('not_verified');
  return issues;
}

/**
 * The payments-readiness evaluator (PRD 16 SET-FR-20/41, Q75). Pure, so it is
 * unit-tested on its own. A gateway is ready when it is enabled with a secret
 * key and a webhook secret, from the business's own keys or from the
 * platform (which `getMaskedCredentials` only reports when the deployment
 * allows platform collect and has the keys). Razorpay is preferred when both
 * are ready (INR launch).
 */
export function evaluatePaymentsReadiness(
  masked: readonly MaskedPaymentCredential[],
  opts: {
    platformCollect: boolean;
    upiEnabled: boolean;
    upiVpa: string;
    /** The platform order checkout (Dodo) is configured for QR customers. */
    qrCheckout?: boolean;
    /** Production without PAYMENTS_ALLOW_TEST_MODE: test keys don't count. */
    testModeBlocks?: boolean;
  },
): PaymentsReadinessDto {
  const blocking: readonly GatewayIssue[] = opts.testModeBlocks
    ? [...BLOCKING_GATEWAY_ISSUES, 'test_mode']
    : BLOCKING_GATEWAY_ISSUES;
  const gateways: GatewayReadinessDto[] = BUSINESS_GATEWAYS.map((provider) => {
    const c = masked.find((m) => m.provider === provider) ?? {
      provider,
      enabled: false,
      mode: 'test' as const,
      hasSecretKey: false,
      hasWebhookSecret: false,
      source: 'none' as const,
    };
    const issues = gatewayIssues(c);
    return {
      provider: provider as BusinessGateway,
      source: c.source,
      enabled: c.enabled,
      mode: c.mode,
      hasSecretKey: c.hasSecretKey,
      hasWebhookSecret: c.hasWebhookSecret,
      lastVerifiedAt: c.lastVerifiedAt ?? null,
      ready: !issues.some((i) => blocking.includes(i)),
      issues,
    };
  });
  const active = gateways.find((g) => g.ready) ?? null;
  // The closest-to-ready gateway names the overall problem.
  const rank = (g: GatewayReadinessDto) =>
    g.source === 'none' ? 4 : !g.enabled ? 3 : !g.hasSecretKey ? 2 : 1;
  const nearest = [...gateways].sort((a, b) => rank(a) - rank(b))[0];
  const status: PaymentsReadinessDto['status'] = active
    ? 'ready'
    : nearest.source === 'none'
      ? 'not_configured'
      : !nearest.enabled
        ? 'disabled'
        : !nearest.hasSecretKey
          ? 'secret_missing'
          : !nearest.hasWebhookSecret
            ? 'webhook_secret_missing'
            : 'test_mode';
  const upiReady = opts.upiEnabled && opts.upiVpa.trim().length > 0;
  const qrCheckout = opts.qrCheckout === true;
  return {
    ready: active !== null,
    status,
    activeProvider: active ? active.provider : null,
    platformCollect: opts.platformCollect,
    gateways,
    upi: {
      enabled: opts.upiEnabled,
      hasVpa: opts.upiVpa.trim().length > 0,
      ready: upiReady,
    },
    testModeBlocks: opts.testModeBlocks === true,
    qrCheckout,
    // QR customers pay by UPI (self-reported, staff-confirmed) or through the
    // platform order checkout; the business's own gateway isn't offered on
    // the QR surface (customer-order.service getPublicBusinessInfo).
    qrPaymentPath: upiReady || qrCheckout,
  };
}

/** The prefix each key must start with, by provider (SET-FR-21, BE-SET-06). */
const KEY_PREFIXES: Partial<
  Record<PaymentProvider, Partial<Record<keyof UpdateCredentialInput, string[]>>>
> = {
  stripe: {
    publishableKey: ['pk_test_', 'pk_live_'],
    secretKey: ['sk_test_', 'sk_live_', 'rk_test_', 'rk_live_'],
    webhookSecret: ['whsec_'],
  },
  razorpay: {
    keyId: ['rzp_test_', 'rzp_live_'],
  },
};

/**
 * Refuse a key pasted into the wrong field or for the wrong provider (a
 * Razorpay key id in Stripe, a publishable key as the secret). A key whose
 * mode disagrees with the selected mode is allowed: the web app warns and the
 * owner acknowledges. Blank means "keep" (or clear, for secrets).
 */
export function assertCredentialKeyShapes(
  provider: PaymentProvider,
  input: UpdateCredentialInput,
): void {
  const rules = KEY_PREFIXES[provider] ?? {};
  for (const [field, prefixes] of Object.entries(rules)) {
    const value = input[field as keyof UpdateCredentialInput];
    if (typeof value !== 'string' || value === '') continue;
    if (!prefixes!.some((p) => value.trim().startsWith(p))) {
      throw new BadRequestException({
        code: 'CREDENTIAL_KEY_INVALID',
        message: `That doesn't look like a ${provider === 'stripe' ? 'Stripe' : 'Razorpay'} ${FIELD_LABELS[field] ?? field}. It should start with ${prefixes!.join(' or ')}.`,
        details: { field, provider },
      });
    }
  }
}

const FIELD_LABELS: Record<string, string> = {
  publishableKey: 'publishable key',
  secretKey: 'secret key',
  webhookSecret: 'webhook signing secret',
  keyId: 'key id',
};

function trimCredentialInput(
  input: UpdateCredentialInput,
): UpdateCredentialInput {
  const out: UpdateCredentialInput = { ...input };
  for (const key of [
    'publishableKey',
    'keyId',
    'secretKey',
    'webhookSecret',
  ] as const) {
    const v = out[key];
    if (typeof v === 'string') out[key] = v.trim();
  }
  return out;
}

/** The mode a set of keys belongs to, from their prefixes; null when no key says. */
export function credentialKeyMode(
  provider: PaymentProvider,
  keys: { publishableKey?: string; keyId?: string; secretKey?: string },
): 'test' | 'live' | null {
  const candidates =
    provider === 'stripe'
      ? [keys.secretKey, keys.publishableKey]
      : provider === 'razorpay'
        ? [keys.keyId]
        : [];
  for (const key of candidates) {
    if (!key) continue;
    if (/^(pk|sk|rk)_live_|^rzp_live_/.test(key)) return 'live';
    if (/^(pk|sk|rk)_test_|^rzp_test_/.test(key)) return 'test';
  }
  return null;
}
