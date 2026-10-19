import {
  loadAccountLocale,
  type AccountLocaleReader,
} from '../i18n/recipients';
import { betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { emailOTP, admin, openAPI, twoFactor } from 'better-auth/plugins';
import { PrismaClient } from '@prisma/client';
import { Logger } from '@nestjs/common';
import type { MailService } from '../../modules/mail/mail.service';
import {
  frontendOrigins,
  primaryFrontendUrl,
  useSecureCookies,
  cookieDomain,
  CLIENT_IP_HEADER,
} from '../common/utils';

const logger = new Logger('AuthConfig');
import {
  dodopayments,
  checkout,
  portal,
  webhooks,
  usage,
} from '@dodopayments/better-auth';
import DodoPayments from 'dodopayments';
import { DISABLED_AUTH_PATHS } from './disabled-auth-paths';
import { PRODUCT_NAME } from '../branding/brand';
import { maskEmail } from '../common/utils/pii-mask';
import { staffSessionCache, withSessionCache } from './session-cache';
import {
  createDeviceSessionBinder,
  deviceBearer,
  deviceBearerResponse,
  trustedOriginsFor,
} from './device-bearer';
import { nativeOAuth } from './native-oauth';
import { writePlatformAudit } from '../billing/platform-audit';

// Initialize Dodo Payments client
const dodoPaymentsClient = process.env.DODO_PAYMENTS_API_KEY
  ? new DodoPayments({
      bearerToken: process.env.DODO_PAYMENTS_API_KEY,
      environment:
        process.env.NODE_ENV === 'production' ? 'live_mode' : 'test_mode',
    })
  : null;

export const createAuthConfig = (
  prisma: PrismaClient,
  mailService: MailService,
) => {
  if (!process.env.BETTER_AUTH_SECRET) {
    throw new Error('BETTER_AUTH_SECRET environment variable is not set');
  }

  const baseURL = process.env.AUTH_BASE_URL || 'http://localhost:3000';
  const bindDeviceSession = createDeviceSessionBinder(prisma);

  const auth = betterAuth({
    baseURL,
    basePath: '/api/auth',
    // The admin plugin's own HTTP endpoints bypass /api/v1/admin's session
    // revocation, cache invalidation and audit (R2-L2); see the list's doc.
    disabledPaths: DISABLED_AUTH_PATHS,
    secret: process.env.BETTER_AUTH_SECRET,
    // The web origins always; the native app origins only on requests a
    // registered device signed (TAURI-03, device-bearer.ts).
    trustedOrigins: trustedOriginsFor([baseURL, ...frontendOrigins()]),

    // Cast to better-auth's own `database` option type. `prismaAdapter` is
    // typed via `@better-auth/prisma-adapter`'s *nested* copy of
    // `@better-auth/core`; without this cast that nested, non-portable import
    // path leaks into the inferred return type and trips TS2742 on the emitted
    // .d.ts. Casting normalizes it to the top-level core type.
    database: prismaAdapter(prisma, {
      provider: 'postgresql',
    }) as BetterAuthOptions['database'],

    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      requireEmailVerification: true,
    },

    // Sign-up verification is a 6-digit code (decision 2026-10-06, the same
    // email-OTP flow as password reset). The emailOTP plugin below supplies
    // `sendVerificationEmail` (overrideDefaultEmailVerification); it must NOT
    // be set here, because options set here win over a plugin's and the old
    // link sender kept sending links. Links already emailed to pending users
    // still verify: GET /api/auth/verify-email checks the signed token and
    // needs no sender.
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
    },

    // Send welcome email when a new user is created
    databaseHooks: {
      // A session signed in on a registered device is bound to it
      // (`session.deviceId`); a browser sign-in is untouched (TAURI-03).
      session: {
        create: {
          before: async (session, ctx) =>
            bindDeviceSession(
              session as { userId: string; impersonatedBy?: string | null },
              ctx as { headers?: Headers; request?: Request } | null,
            ),
        },
      },
      user: {
        create: {
          after: async (user) => {
            try {
              const frontendUrl = primaryFrontendUrl();
              const lang = await loadAccountLocale(
                prisma as unknown as AccountLocaleReader,
                { id: user.id },
              ).catch(() => 'en' as const);
              await mailService.sendWelcomeEmail(
                user.email,
                {
                  userName: user.name || user.email.split('@')[0],
                  dashboardUrl: `${frontendUrl}/dashboard`,
                },
                lang,
              );
            } catch (error) {
              logger.error(
                `Failed to send welcome email to ${maskEmail(user.email)}: ${error instanceof Error ? error.message : error}`,
              );
            }
          },
        },
      },
    },

    plugins: [
      openAPI(),
      // Bearer tokens for registered devices only (BE-TAURI-02).
      deviceBearer((token) =>
        prisma.session.findUnique({
          where: { token },
          select: { deviceId: true },
        }),
      ),
      // Google sign-in in the native apps through the system browser, with a
      // device-bound one-time code (TAURI-07 shared design, native-oauth.ts).
      nativeOAuth({
        audit: (entry) => writePlatformAudit(prisma, entry),
      }),
      // Email OTP Plugin
      emailOTP({
        async sendVerificationOTP({ email, otp, type }) {
          try {
            // In the person's language (their choice → their business's
            // default → English; i18n PR 5). Unknown email → English.
            const lang = await loadAccountLocale(
              prisma as unknown as AccountLocaleReader,
              { email },
            ).catch(() => 'en' as const);
            await mailService.sendOtpEmail(email, type, otp, lang);
          } catch (error) {
            // Log the error but don't fail the OTP request
            logger.error(
              `Failed to send OTP email to ${maskEmail(email)}: ${error instanceof Error ? error.message : error}`,
            );
          }
        },
        otpLength: 6,
        expiresIn: 300, // 5 minutes
        overrideDefaultEmailVerification: true,
      }),

      // Admin Plugin with custom roles
      admin({
        defaultRole: 'user',
        adminRoles: ['admin'],
        defaultBanReason: 'No reason provided',
        defaultBanExpiresIn: undefined, // Permanent ban by default
        bannedUserMessage:
          'Your account has been banned. Please contact support for assistance.',
        impersonationSessionDuration: 60 * 60 * 1, // 1 hour
      }),

      // Two-Factor Authentication
      twoFactor({
        issuer: PRODUCT_NAME,
        backupCodes: {
          length: 10,
          characterSet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
        },
      }),

      // Dodo Payments Plugin (only if API key is configured)
      ...(dodoPaymentsClient
        ? [
            dodopayments({
              client: dodoPaymentsClient,
              createCustomerOnSignUp: true,
              use: [
                checkout({
                  products: [
                    // Add your product IDs and slugs here
                    // { productId: 'pdt_xxxxx', slug: 'premium-plan' },
                  ],
                  successUrl: '/dashboard/billing/success',
                  authenticatedUsersOnly: true,
                }),
                portal(),
                webhooks({
                  webhookKey: process.env.DODO_WEBHOOK_SECRET || '',
                  onPayload: async (_payload) => {
                    // Webhook processing handled by DodoWebhookController
                  },
                }),
                usage(),
              ],
            }),
          ]
        : []),
      // Last: the device's session token, device id and pending second
      // factor, read from the response every other plugin left (TAURI-03).
      deviceBearerResponse(),
    ],

    // Advanced features
    //
    // Cookie security derives from baseURL rather than NODE_ENV — see
    // cookie-security.util.ts. A staging-shaped .env used locally would
    // otherwise emit Secure cookies over http, which the browser drops.
    advanced: {
      // Read the client IP only from the header our own middleware sets from
      // the trust-proxy-resolved address (clientIpHeaderMiddleware in main.ts).
      // The default, a raw X-Forwarded-For, is spoofable on a single hop and
      // unresolvable on multiple hops, where Better Auth falls back to one
      // shared rate-limit bucket for every user (INF-06).
      ipAddress: {
        ipAddressHeaders: [CLIENT_IP_HEADER],
      },
      useSecureCookies: useSecureCookies(baseURL),
      crossSubDomainCookies: {
        enabled: !!cookieDomain(baseURL),
        domain: cookieDomain(baseURL),
      },
      cookies: {
        session_token: {
          attributes: {
            sameSite: 'lax' as const,
            secure: useSecureCookies(baseURL),
          },
        },
      },
    },

    // Session configuration
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // Update every 1 day
      additionalFields: {
        // TAURI-03: set only by the device binder, never from client input.
        deviceId: { type: 'string', required: false, input: false },
      },
    },

    // Account linking
    socialProviders: {
      google: {
        prompt: 'select_account',
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      },
      // Add social providers later if needed
    },
  });

  // Every authenticated request resolves its session through this (the global
  // AuthGuard and the socket gateways call `auth.api.getSession`). Cache it
  // in-process for a few seconds; writes to sessions/users invalidate it (see
  // session-cache.ts for the revocation semantics).
  auth.api.getSession = withSessionCache(
    auth.api.getSession,
    staffSessionCache,
    // Key on exactly the cookie getSession authenticates, never a look-alike.
    async () => (await auth.$context).authCookies.sessionToken.name,
  );
  return auth;
};

// Export a type for the auth instance
export type AuthConfig = ReturnType<typeof createAuthConfig>;
