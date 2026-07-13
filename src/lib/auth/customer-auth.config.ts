import { betterAuth } from 'better-auth';
import type { BetterAuthOptions } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { phoneNumber } from 'better-auth/plugins';
import { PrismaClient } from '@prisma/client';
import { Logger } from '@nestjs/common';
import type { SmsSender } from '../sms/sms-sender.interface';
import type { CustomerOtpRateLimiter } from './customer-otp-rate-limiter';

const logger = new Logger('CustomerAuthConfig');

export const createCustomerAuthConfig = (
  prisma: PrismaClient,
  smsSender: SmsSender,
  rateLimiter: CustomerOtpRateLimiter,
) => {
  if (!process.env.CUSTOMER_AUTH_SECRET) {
    throw new Error('CUSTOMER_AUTH_SECRET environment variable is not set');
  }

  return betterAuth({
    baseURL: process.env.CUSTOMER_AUTH_BASE_URL || 'http://localhost:3000',
    basePath: '/api/customer-auth',
    secret: process.env.CUSTOMER_AUTH_SECRET,
    trustedOrigins: [
      process.env.CUSTOMER_AUTH_BASE_URL || 'http://localhost:3000',
      process.env.FRONTEND_URL || 'http://localhost:5173',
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

    advanced: {
      cookiePrefix: 'customer',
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
          // Phone-level rate limiting applied here.
          // IP-level enforcement (5/hr per IP) will be added at the Nest controller
          // layer in the mounting phase (Phase 4), since Better Auth's sendOTP
          // callback does not expose the originating request or IP address.
          rateLimiter.assertCanSend(to, null);
          logger.log(
            { event: 'customer.otp_sent', phoneSuffix: to.slice(-4) },
            'Customer OTP sent',
          );
          await smsSender.send({
            to,
            body: `Your verification code is ${code}`,
          });
        },
        otpLength: 6,
        expiresIn: 300, // 5 min
        allowedAttempts: 5,
      }),
    ],
  });
};

// Export a type for the customer auth instance
export type CustomerAuthConfig = ReturnType<typeof createCustomerAuthConfig>;
