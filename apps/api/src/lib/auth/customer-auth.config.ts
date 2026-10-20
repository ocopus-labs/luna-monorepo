// APIError comes from the package root, not 'better-auth/api': the subpath
// resolves to ESM-only under Jest's CJS runtime and fails to parse.
import { firstLocale } from '../i18n/locale';
import { OTP_SMS_COPY } from '../i18n/sms';
import { betterAuth, APIError } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { phoneNumber } from 'better-auth/plugins';
import { PrismaClient } from '@prisma/client';
import { Logger, HttpException, HttpStatus } from '@nestjs/common';
import type { SmsSender } from '../sms/sms-sender.interface';
import { isCustomerPhoneOtpEnabled } from '../sms/sms-boot-check';
import type { CustomerOtpRateLimiter } from './customer-otp-rate-limiter';
import {
  frontendOrigins,
  guestOrigin,
  useSecureCookies,
  cookieDomain,
  isValidPhone,
  CLIENT_IP_HEADER,
} from '../common/utils';
import { getCustomerOtpContext } from './customer-otp-context';

const logger = new Logger('CustomerAuthConfig');

export const createCustomerAuthConfig = (
  prisma: PrismaClient,
  smsSender: SmsSender,
  rateLimiter: CustomerOtpRateLimiter,
) => {
  if (!process.env.CUSTOMER_AUTH_SECRET) {
    throw new Error('CUSTOMER_AUTH_SECRET environment variable is not set');
  }

  const baseURL = process.env.CUSTOMER_AUTH_BASE_URL || 'http://localhost:3000';

  return betterAuth({
    baseURL,
    basePath: '/api/customer-auth',
    secret: process.env.CUSTOMER_AUTH_SECRET,
    // The guest origin (PR D1) runs the storefront: its pages call this
    // handler through the guest host's same-origin `/api` forward, so the
    // browser's Origin is the guest origin.
    trustedOrigins: [
      ...new Set([baseURL, ...frontendOrigins(), guestOrigin()]),
    ],

    // See auth.config.ts: cast normalizes the Prisma adapter's nested
    // `@better-auth/core` type to the top-level one, avoiding a non-portable
    // .d.ts import path (TS2742).
    database: prismaAdapter(prisma, {
      provider: 'postgresql',
    }) as BetterAuthOptions['database'],

    // Better Auth's Prisma adapter looks up models via `prisma[modelName]`, so
    // modelName must be the Prisma model accessor (camelCase), NOT the DB table
    // name. The DB table names are set via @@map in schema.prisma.
    //
    // `fields` remaps Better Auth's default column names onto our schema's
    // names. Better Auth writes `userId` on session/account rows; our schema's
    // FK is `endCustomerId` (named so staff/customer models never share a
    // column name and can't be accidentally joined).
    user: { modelName: 'endCustomer' },
    session: {
      modelName: 'endCustomerSession',
      fields: { userId: 'endCustomerId' },
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    account: {
      modelName: 'endCustomerAccount',
      fields: { userId: 'endCustomerId' },
    },
    verification: { modelName: 'endCustomerVerification' },

    // Mirrors the staff instance's cookie handling (see auth.config.ts). The
    // two run as separate Better Auth instances, so nothing is shared between
    // them by default and every attribute has to be restated here.
    //
    // cookiePrefix keeps customer cookies namespaced away from staff ones
    // (customer.session_token vs session_token) — required because
    // COOKIE_DOMAIN scopes both to the parent domain, so they now travel to
    // the same hosts and would otherwise collide.
    //
    // Both security attributes derive from baseURL rather than NODE_ENV — see
    // cookie-security.util.ts for why. cookieDomain() returns undefined when
    // COOKIE_DOMAIN doesn't cover the host we're serving from, which leaves the
    // cookie host-only instead of unusable.
    advanced: {
      // Read the client IP only from the header our own middleware sets from
      // the trust-proxy-resolved address (clientIpHeaderMiddleware in main.ts).
      // The default, a raw X-Forwarded-For, is spoofable on a single hop and
      // unresolvable on multiple hops, where Better Auth falls back to one
      // shared rate-limit bucket for every user (INF-06).
      ipAddress: {
        ipAddressHeaders: [CLIENT_IP_HEADER],
      },
      cookiePrefix: 'customer',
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

    socialProviders: {
      google: {
        clientId: process.env.CUSTOMER_AUTH_GOOGLE_CLIENT_ID ?? '',
        clientSecret: process.env.CUSTOMER_AUTH_GOOGLE_CLIENT_SECRET ?? '',
      },
    },

    plugins: [
      phoneNumber({
        sendOTP: async ({
          phoneNumber: to,
          code,
        }: {
          phoneNumber: string;
          code: string;
        }) => {
          // CUSTOMER_PHONE_OTP=off switches phone sign-in off (and lets
          // production boot without a real SMS provider, BE-CUS-10). Refuse
          // before the limiter so nothing is counted or sent.
          if (!isCustomerPhoneOtpEnabled()) {
            throw new APIError('FORBIDDEN', {
              message: 'Phone sign-in is not available.',
              code: 'CUSTOMER_PHONE_OTP_DISABLED',
            });
          }
          // Better Auth does not pass the request into this callback, so the
          // IP arrives via async context established by
          // createCustomerAuthRequestMiddleware. It is null when the request
          // came over loopback with no CF-Connecting-IP, in which case the
          // limiter applies its phone-scoped limits only.
          //
          // The limiter throws a Nest HttpException, but this handler is
          // mounted straight onto Express and never reaches Nest's exception
          // filter — an uncaught one surfaces as a blank 500. Translating it
          // to Better Auth's APIError is what makes the client see a real 429.
          try {
            rateLimiter.assertCanSend(
              to,
              getCustomerOtpContext()?.ip ?? null,
              Date.now(),
              getCustomerOtpContext()?.deviceId ?? null,
            );
          } catch (err) {
            if (
              err instanceof HttpException &&
              err.getStatus() === HttpStatus.TOO_MANY_REQUESTS
            ) {
              throw new APIError('TOO_MANY_REQUESTS', {
                message: err.message,
                code: 'OTP_RATE_LIMITED',
              });
            }
            throw err;
          }
          logger.log(
            { event: 'customer.otp_sent', phoneSuffix: to.slice(-4) },
            'Customer OTP sent',
          );
          await smsSender.send({
            to,
            // In the guest's language (one SMS in every language).
            body: OTP_SMS_COPY[firstLocale(getCustomerOtpContext()?.locale)](
              code,
            ),
          });
        },
        // Without this Better Auth skips validation entirely (see
        // plugins/phone-number/routes.mjs:53) and any string — "abc", "123" —
        // is dispatched to the SMS sender as a real, billable send.
        phoneNumberValidator: (phone: string) => isValidPhone(phone),
        otpLength: 6,
        expiresIn: 300, // 5 min
        allowedAttempts: 5,
      }),
    ],
  });
};

// Export a type for the customer auth instance
export type CustomerAuthConfig = ReturnType<typeof createCustomerAuthConfig>;
