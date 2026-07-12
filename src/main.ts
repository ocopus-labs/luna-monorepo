import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import dotenv from 'dotenv';
import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { toNodeHandler } from 'better-auth/node';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { AllExceptionsFilter } from './lib/common';
import { CUSTOMER_AUTH_INSTANCE } from './modules/customer-auth';

dotenv.config();

// Validate required environment variables at startup
const REQUIRED_ENV_VARS = [
  'DATABASE_URL',
  'BETTER_AUTH_SECRET',
  'AUTH_BASE_URL',
  'CUSTOMER_AUTH_SECRET',
  'CUSTOMER_AUTH_BASE_URL',
] as const;

const RECOMMENDED_ENV_VARS = [
  'FRONTEND_URL',
  'RESEND_API_KEY',
  'DODO_WEBHOOK_SECRET',
] as const;

// Hard-required in production only: without these, field encryption silently
// falls back to storing PII as plaintext — unacceptable in prod, tolerated in
// dev for convenience.
const PRODUCTION_REQUIRED_ENV_VARS = [
  'FIELD_ENCRYPTION_KEY',
  'BLIND_INDEX_KEY',
] as const;

function validateEnv() {
  const logger = new Logger('EnvValidation');
  const isProd = process.env.NODE_ENV === 'production';

  const required = [
    ...REQUIRED_ENV_VARS,
    ...(isProd ? PRODUCTION_REQUIRED_ENV_VARS : []),
  ];
  const missing = required.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. ` +
        'Copy .env.example to .env and fill in the values.',
    );
  }

  const missingRecommended = RECOMMENDED_ENV_VARS.filter(
    (key) => !process.env[key],
  );
  if (missingRecommended.length > 0) {
    logger.warn(
      `Missing recommended environment variables: ${missingRecommended.join(', ')}`,
    );
  }

  // REDIS_URL is not hard-required (single-instance deploys are valid), but its
  // absence in production silently makes the rate-limiter and cache per-instance
  // and points BullMQ at localhost — warn loudly so it's a deliberate choice.
  if (isProd && !process.env.REDIS_URL) {
    logger.warn(
      'REDIS_URL is not set in production: the throttler and cache will be ' +
        'per-instance (rate limits bypassable across instances, cache ' +
        'incoherent) and BullMQ will default to localhost:6379.',
    );
  }
}

validateEnv();

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  // Disable body parser for Better Auth
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
  });

  // Enable CORS BEFORE any route handlers so all responses get CORS headers
  app.enableCors({
    origin: (process.env.FRONTEND_URL || 'http://localhost:5173').split(','),
    credentials: true,
  });

  // Mount Better Auth handler directly at Express level
  // NestJS middleware forRoutes('/api/auth') doesn't match sub-paths in path-to-regexp v8+
  const betterAuthService = app.get(BetterAuthService);
  const authHandler = toNodeHandler(betterAuthService.instance as any);
  app.use('/api/auth', authHandler);

  // Mount the customer Better Auth handler on Express at /api/customer-auth
  const customerAuthHandler = toNodeHandler(app.get(CUSTOMER_AUTH_INSTANCE));
  app.use('/api/customer-auth', customerAuthHandler);

  // Apply raw body capture for webhook routes BEFORE any other middleware.
  // This must be done first to capture the raw body for signature verification.
  // Express mounts middleware as a path prefix, so these entries cover both
  // the platform-level routes (e.g. /webhook/stripe) and the per-business
  // variants (e.g. /webhook/stripe/<businessId>).
  const captureRawBody = bodyParser.json({
    verify: (req: any, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  });

  app.use('/webhook/dodo', captureRawBody);
  app.use('/webhook/razorpay', captureRawBody);
  app.use('/webhook/stripe', captureRawBody);

  // Apply JSON body parser for MCP endpoint
  app.use('/api/mcp', bodyParser.json());

  // General JSON body parser for all other API routes (5MB limit for base64 image uploads)
  app.use('/api', bodyParser.json({ limit: '5mb' }));
  app.use('/api', bodyParser.urlencoded({ extended: true, limit: '5mb' }));

  // Parse cookies for impersonation and other cookie-based features
  app.use(cookieParser());

  // Gzip/deflate compression for all responses
  app.use(
    compression({
      threshold: 1024, // Only compress responses > 1KB
    }),
  );

  // Global exception filter — sanitizes error responses and logs
  app.useGlobalFilters(new AllExceptionsFilter());

  // Set global API prefix (exclude Better Auth routes and webhook routes).
  // Both the platform-level routes and the per-business variants
  // (/webhook/<provider>/:businessId) are excluded so they are not
  // accidentally served under /api/v1.
  app.setGlobalPrefix('api/v1', {
    exclude: [
      'webhook/dodo',
      'webhook/razorpay',
      'webhook/razorpay/(.*)',
      'webhook/stripe',
      'webhook/stripe/(.*)',
      'health',
      'api/auth/(.*)',
      'api/customer-auth/(.*)',
    ],
  });

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  logger.log(`Server is running on port ${port}`);
}
bootstrap();
