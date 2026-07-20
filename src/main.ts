import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import dotenv from 'dotenv';
import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { toNodeHandler } from 'better-auth/node';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { AllExceptionsFilter } from './lib/common';
import { CUSTOMER_AUTH_INSTANCE } from './modules/customer-auth';
import { frontendOrigins } from './lib/common/utils';
import { createCustomerAuthRequestMiddleware } from './lib/auth';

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

// Hard-required in production only: without FIELD_ENCRYPTION_KEY, field
// encryption silently falls back to storing PII as plaintext — unacceptable in
// prod, tolerated in dev for convenience. (BLIND_INDEX_KEY is only a
// search-degradation risk, not a confidentiality one, so it warns rather than
// blocks — see below.)
const PRODUCTION_REQUIRED_ENV_VARS = ['FIELD_ENCRYPTION_KEY'] as const;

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

  // These degrade functionality in production but aren't confidentiality holes,
  // so warn loudly rather than block boot:
  // - REDIS_URL: without it the throttler and cache are per-instance (rate
  //   limits bypassable across instances, cache incoherent) and BullMQ falls
  //   back to localhost:6379.
  // - BLIND_INDEX_KEY: without it blind indexes are empty, so search over
  //   encrypted fields (email/phone) silently returns nothing.
  if (isProd && !process.env.REDIS_URL) {
    logger.warn(
      'REDIS_URL is not set in production: the throttler and cache will be ' +
        'per-instance (rate limits bypassable across instances, cache ' +
        'incoherent) and BullMQ will default to localhost:6379.',
    );
  }
  if (isProd && !process.env.BLIND_INDEX_KEY) {
    logger.warn(
      'BLIND_INDEX_KEY is not set in production: blind indexes will be empty, ' +
        'so search over encrypted fields (email/phone) will not match.',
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

  // Trust the reverse proxy so req.ip is the real client rather than the
  // proxy's own address. This app runs behind a Cloudflare tunnel, whose
  // cloudflared process connects over loopback — without this every external
  // request looks like 127.0.0.1 and anything keyed on req.ip (the throttler,
  // audit logs, the customer OTP IP limit) collapses into one shared bucket.
  //
  // 'loopback' means only a proxy on the local machine may set X-Forwarded-For,
  // so an external client cannot spoof its address. Override with TRUST_PROXY
  // for other topologies (e.g. a hop count for chained proxies).
  const trustProxy = process.env.TRUST_PROXY || 'loopback';
  app
    .getHttpAdapter()
    .getInstance()
    .set(
      'trust proxy',
      /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy,
    );

  // Enable CORS BEFORE any route handlers so all responses get CORS headers
  app.enableCors({
    origin: frontendOrigins(),
    credentials: true,
  });

  // Mount Better Auth handler directly at Express level
  // NestJS middleware forRoutes('/api/auth') doesn't match sub-paths in path-to-regexp v8+
  const betterAuthService = app.get(BetterAuthService);
  const authHandler = toNodeHandler(betterAuthService.instance as any);
  app.use('/api/auth', authHandler);

  // Mount the customer Better Auth handler on Express at /api/customer-auth.
  // The middleware must run first: it rejects untrusted origins (Better Auth's
  // own check does not cover the OTP send route) and establishes the async
  // context carrying the client IP into the sendOTP callback.
  const customerAuthHandler = toNodeHandler(app.get(CUSTOMER_AUTH_INSTANCE));
  app.use('/api/customer-auth', createCustomerAuthRequestMiddleware());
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

  // Global validation: strip properties not declared on the DTO (prevents
  // mass-assignment / over-posting across the API) and transform payloads to
  // their DTO types. All DTOs are class-validator decorated (PartialType DTOs
  // inherit their parent's decorators); webhook controllers read the raw body
  // via @Req(), not a typed @Body(), so they are unaffected.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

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
