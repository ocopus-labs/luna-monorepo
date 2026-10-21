import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe, type LogLevel } from '@nestjs/common';
import { AppModule } from './app.module';
import dotenv from 'dotenv';
import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import compression from 'compression';
import { compressionLevel } from './lib/common/utils/compression-level.util';
import { toNodeHandler } from 'better-auth/node';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { AllExceptionsFilter } from './lib/common';
import { CUSTOMER_AUTH_INSTANCE } from './modules/customer-auth';
import { corsOptionsDelegate } from './lib/common/utils';
import {
  createCustomerAuthRequestMiddleware,
  createDeviceAuthMiddleware,
  createImpersonationAuthMiddleware,
} from './lib/auth';
import { DeviceService } from './modules/device';
import {
  clientIpHeaderMiddleware,
  setSocketTrustProxy,
  type TrustProxyFn,
} from './lib/common/utils/client-ip.util';
import {
  GLOBAL_PREFIX,
  GLOBAL_PREFIX_OPTIONS,
} from './lib/common/utils/global-prefix';
import { RedisIoAdapter } from './lib/realtime/redis-io.adapter';
import { assertPiiKeysConsistent } from './lib/crypto/pii-keys';
import { assertKeyRotationConfig } from './lib/crypto/field-encryption';
import { assertAiProviderEnv } from './lib/ai/ai-provider-mode';
import {
  assertProductAnalyticsEnv,
  personDeleteWarning,
  ProductAnalyticsService,
} from './modules/product-analytics';
import { smsSenderBootWarning } from './lib/sms/sms-boot-check';
import { configureKeepAlive } from './lib/common/utils/http-server.util';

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

// Hard-required in production only (tolerated in dev for convenience):
// - FIELD_ENCRYPTION_KEY: without it field encryption silently falls back to
//   storing PII as plaintext.
// - BLIND_INDEX_KEY: without it blind indexes are empty, so every equality
//   lookup over encrypted fields silently misses. That is not just search:
//   customer dedup by phone breaks (a returning guest becomes a new Customer
//   row), which defeats first-order-only coupon detection and splits loyalty
//   and order history. A correctness/money hole, so it blocks boot.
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

  // Present but malformed keys used to boot fine and only throw on the first
  // encrypt / blind-index call -- i.e. in the middle of a customer's checkout.
  // Same rules as src/lib/crypto/field-encryption.ts, checked up front.
  const encKey = process.env.FIELD_ENCRYPTION_KEY;
  if (encKey && !/^[0-9a-fA-F]{64}$/.test(encKey)) {
    throw new Error(
      'FIELD_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).',
    );
  }
  const indexKey = process.env.BLIND_INDEX_KEY;
  if (indexKey && indexKey.length < 32) {
    throw new Error('BLIND_INDEX_KEY must be at least 32 characters.');
  }

  // The fake AI provider never in production; a real one never under
  // NODE_ENV=test (src/lib/ai/ai-provider-mode.ts).
  assertAiProviderEnv(process.env);
  // Product analytics (PostHog plan §1.7): never a key under NODE_ENV=test,
  // and an https host (modules/product-analytics/config).
  assertProductAnalyticsEnv(process.env);
  // Partly configured PostHog: erasures at PostHog can't run (PR 6). A
  // warning, not a refusal: the rest of analytics still works.
  const personDeleteProblem = personDeleteWarning(process.env);
  if (personDeleteProblem) logger.warn(personDeleteProblem);

  // Both PII keys or neither, in every environment (BE-CUS-14): one without
  // the other silently breaks phone dedupe. Throws PII_KEYS_INCOMPLETE.
  assertPiiKeysConsistent(process.env);
  // Malformed rotation settings fail boot, not the first decrypt (PR-2).
  assertKeyRotationConfig();

  // The console SMS sender can't deliver OTPs and never logs them, so in
  // production customer phone sign-in is refused until a real provider is
  // wired (fail closed, BE-CUS-10). Say so loudly at boot.
  const smsWarning = smsSenderBootWarning(process.env);
  if (smsWarning) logger.error(smsWarning);

  const missingRecommended = RECOMMENDED_ENV_VARS.filter(
    (key) => !process.env[key],
  );
  if (missingRecommended.length > 0) {
    logger.warn(
      `Missing recommended environment variables: ${missingRecommended.join(', ')}`,
    );
  }

  // This degrades functionality in production but isn't a confidentiality
  // hole, so warn loudly rather than block boot:
  // - REDIS_URL: without it the throttler, cache, cron locks and Socket.IO
  //   are per-instance and BullMQ falls back to localhost:6379. With it, all
  //   of those are shared through Redis.
  if (isProd && !process.env.REDIS_URL) {
    logger.warn(
      'REDIS_URL is not set in production: the throttler, cache, cron locks ' +
        'and Socket.IO fan-out are per-instance (run exactly one instance), ' +
        'and BullMQ will default to localhost:6379.',
    );
  }
}

validateEnv();

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  // Disable body parser for Better Auth
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: resolveLogLevels(process.env.LOG_LEVELS),
  });

  // Run onModuleDestroy / onApplicationShutdown on SIGTERM/SIGINT (every
  // rolling deploy): closes BullMQ workers (waiting for active jobs instead of
  // leaving them stalled to re-run elsewhere), the scheduler, Prisma, Redis
  // clients and the HTTP server. Give the container a stop grace period of at
  // least 30 s so in-flight jobs can finish (INF-09).
  app.enableShutdownHooks();

  // Trust the reverse proxy so req.ip is the real client rather than the
  // proxy's own address. Anything keyed on req.ip (the throttler, audit logs,
  // the customer OTP IP limit, Better Auth's limiter via the header below)
  // otherwise collapses into one shared bucket.
  //
  // TRUST_PROXY accepts what Express accepts: a hop count ("1"), a list of
  // addresses/CIDRs, or a preset ("loopback", "uniquelocal"); "true"/"false"
  // are booleans. Default in production is 1 — exactly one reverse proxy
  // (Traefik/Coolify, or cloudflared) in front of the app: req.ip is the
  // address that proxy saw, and anything a client prepends to
  // X-Forwarded-For beyond that one hop is ignored. Outside production the
  // default is "loopback". Raise the hop count only if there really are more
  // proxies that each append to X-Forwarded-For (INF-05).
  const trustProxy = resolveTrustProxy(process.env.TRUST_PROXY);
  app.set('trust proxy', trustProxy);
  logger.log(`trust proxy = ${JSON.stringify(trustProxy)}`);
  // Socket.IO handshakes never pass through Express, so they get no req.ip.
  // Give the socket path Express's compiled predicate, so a socket's client
  // IP (the WebSocket throttle key) follows the same TRUST_PROXY rules.
  setSocketTrustProxy(
    app.getHttpAdapter().getInstance().get('trust proxy fn') as TrustProxyFn,
  );

  // Pass the resolved client IP to Better Auth (whose limiter reads only
  // headers) in a header a client cannot set. Runs before both auth handlers.
  app.use(clientIpHeaderMiddleware);

  // Socket.IO fan-out across instances (INF-11). Without Redis, the default
  // in-process adapter is used (single instance only).
  if (process.env.REDIS_URL) {
    const ioAdapter = new RedisIoAdapter(app, process.env.REDIS_URL);
    try {
      await ioAdapter.connectToRedis();
      app.useWebSocketAdapter(ioAdapter);
    } catch (err) {
      logger.error(
        `Socket.IO Redis adapter unavailable, using in-process adapter: ${(err as Error).message}`,
      );
    }
  }

  // Enable CORS BEFORE any route handlers so all responses get CORS headers.
  // FRONTEND_URL origins: credentialed, every route. MARKETING_URL origins:
  // uncredentialed GET of the public plan list only (MKT-OPS-1).
  // Every response varies by Origin (the delegate sends no CORS headers for
  // an absent or unknown origin), so a shared cache never serves one
  // origin's answer to another.
  app.use(
    (
      _req: unknown,
      res: { vary: (field: string) => void },
      next: () => void,
    ) => {
      res.vary('Origin');
      next();
    },
  );
  app.enableCors(corsOptionsDelegate);

  // Registered devices (TAURI-03): verify a device-signed request before
  // Better Auth or any route sees it, and strip forged internal stamps from
  // every request. Browser requests carry no device headers and pass as is.
  app.use(createDeviceAuthMiddleware(app.get(DeviceService)));

  // Mount Better Auth handler directly at Express level
  // NestJS middleware forRoutes('/api/auth') doesn't match sub-paths in path-to-regexp v8+
  const betterAuthService = app.get(BetterAuthService);
  const authHandler = toNodeHandler(betterAuthService.instance as any);
  // A support (impersonation) session can't change sign-in settings (D16):
  // Better Auth sits outside the Nest guards, so it's refused here.
  app.use(
    '/api/auth',
    createImpersonationAuthMiddleware(betterAuthService.api as any),
  );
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
  // Platform billing on Razorpay (BE-RZP-08): its own route, a 1 MB cap.
  // `type: '*/*'` so a wrong content type still reaches the signature check
  // (and fails it) instead of skipping the capture.
  app.use(
    '/webhook/rzp-billing',
    bodyParser.raw({ type: '*/*', limit: '1mb' }),
    (
      req: { body?: unknown; rawBody?: string },
      _res: unknown,
      next: () => void,
    ) => {
      if (Buffer.isBuffer(req.body)) {
        req.rawBody = req.body.toString('utf8');
        req.body = {};
      }
      next();
    },
  );

  // Meta WhatsApp webhook (WA-04): the raw body for X-Hub-Signature-256,
  // 1 MB cap, any content type (a wrong one still fails the signature).
  app.use(
    '/webhook/whatsapp',
    bodyParser.raw({ type: '*/*', limit: '1mb' }),
    (
      req: { body?: unknown; rawBody?: string },
      _res: unknown,
      next: () => void,
    ) => {
      if (Buffer.isBuffer(req.body)) {
        req.rawBody = req.body.toString('utf8');
        req.body = {};
      }
      next();
    },
  );

  // Apply JSON body parser for MCP endpoint
  app.use('/api/mcp', bodyParser.json());

  // General JSON body parser for all other API routes (5MB limit for base64 image uploads)
  app.use('/api', bodyParser.json({ limit: '5mb' }));
  app.use('/api', bodyParser.urlencoded({ extended: true, limit: '5mb' }));

  // Parse cookies for impersonation and other cookie-based features
  app.use(cookieParser());

  // Gzip/deflate compression for all responses except streams. Server-sent
  // events (the assistant's streamed reply) must not go through zlib: nothing
  // flushes it, so chunks would be buffered and arrive in bursts or at the end
  // (INF-18). The filter runs when headers are written, so the SSE handler's
  // Content-Type is visible here.
  app.use(
    compression({
      threshold: 1024, // Only compress responses > 1KB
      // Level 1 (perf PR 2, throughput-tuning §8.7): ~3x less CPU than the
      // default 6 for JSON, at ~5-10 % larger bodies. `COMPRESSION_LEVEL`
      // overrides (0-9).
      level: compressionLevel(process.env.COMPRESSION_LEVEL),
      filter: (req, res) => {
        const type = res.getHeader('Content-Type');
        if (typeof type === 'string' && type.includes('text/event-stream')) {
          return false;
        }
        if (req.headers.accept?.includes('text/event-stream')) return false;
        return compression.filter(req, res);
      },
    }),
  );

  // Global exception filter — sanitizes error responses and logs
  // With product analytics on, 5xx reports (scrubbed, rate limited) go to it;
  // off, the filter gets no sink at all.
  const productAnalytics = app.get(ProductAnalyticsService);
  app.useGlobalFilters(
    new AllExceptionsFilter(
      productAnalytics.enabled ? productAnalytics : undefined,
    ),
  );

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

  // Global API prefix; Better Auth, webhook and health routes are excluded
  // (see lib/common/utils/global-prefix.ts).
  app.setGlobalPrefix(GLOBAL_PREFIX, GLOBAL_PREFIX_OPTIONS);

  // Idle keep-alive must outlast the reverse proxy's pooled-connection
  // timeout (Node's 5 s default causes 502s behind Traefik/ALB and a
  // reconnect per request for clients that pause between calls).
  configureKeepAlive(app.getHttpServer());

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  logger.log(`Server is running on port ${port}`);
}
const LOG_LEVELS: readonly LogLevel[] = [
  'fatal',
  'error',
  'warn',
  'log',
  'debug',
  'verbose',
];

/**
 * Parses LOG_LEVELS (comma-separated Nest levels) into the logger option.
 * Nest's default logger prints every level, `debug` included, so without this
 * production would still write a line per socket connect, join and leave
 * (benchmark bug #12). Default: everything but `debug`/`verbose` in
 * production, everything elsewhere.
 */
function resolveLogLevels(raw: string | undefined): LogLevel[] {
  const requested = (raw ?? '')
    .split(',')
    .map((level) => level.trim())
    .filter((level): level is LogLevel =>
      (LOG_LEVELS as readonly string[]).includes(level),
    );
  if (requested.length > 0) return requested;
  return process.env.NODE_ENV === 'production'
    ? ['fatal', 'error', 'warn', 'log']
    : [...LOG_LEVELS];
}

/** Parses TRUST_PROXY into the value Express's `trust proxy` setting expects. */
function resolveTrustProxy(raw: string | undefined): boolean | number | string {
  const value = raw?.trim();
  if (!value) return process.env.NODE_ENV === 'production' ? 1 : 'loopback';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}

bootstrap();
