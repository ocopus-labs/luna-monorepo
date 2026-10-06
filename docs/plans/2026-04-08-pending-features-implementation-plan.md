# Pending Features Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Implement all pending features for the POS platform across 4 priority tiers (P0→P3), totaling 16 features.

**Architecture:** Adapter pattern for external integrations (payments, notifications, accounting), standard NestJS modules for domain features. All models scoped by `restaurantId`. All external calls queued via BullMQ.

**Tech Stack:** NestJS 11, Prisma, PostgreSQL, BullMQ/Redis, SvelteKit 2, Svelte 5 (runes), Tailwind CSS v4, bits-ui/shadcn-svelte

**Design doc:** `docs/plans/2026-04-08-pending-features-design.md`

---

## Conventions (read before implementing)

**Backend patterns:**
- Module structure: `src/modules/{feature}/` with `module.ts`, `service.ts`, `controller.ts`, `index.ts`
- Controllers: `@Controller('business/:businessId/{resource}')`, `@UsePipes(new ValidationPipe({ transform: true }))`, `@Sanitize()`
- Feature gating: `@RequireBusinessFeature('featureName')`
- Roles: `@BusinessRoles(USER_ROLES.RESTAURANT_OWNER, ...)` — hierarchy: SUPER_ADMIN > FRANCHISE_OWNER > RESTAURANT_OWNER > MANAGER > STAFF > VIEWER
- Session: `@Session() session: UserSession` for authenticated user
- Audit: `this.auditLogService.create(restaurantId, userId, action, resource, resourceId, details, { ipAddress, userAgent })`
- Errors: `NotFoundException`, `BadRequestException`, `ConflictException`, `ForbiddenException`
- DTOs: class-validator decorators (`@IsString()`, `@IsNotEmpty()`, `@Type(() => Date)`, etc.)
- Barrel exports: every module has `index.ts` re-exporting module, service, controller, dto, interfaces
- Queue processor: extend `WorkerHost`, `@Processor('queue-name')`, implement `process(job: Job<T>)`
- Number gen: `generateXxxNumber()` using `timestampBase36() + randomSuffix()`

**Prisma patterns:**
- `id String @id @default(uuid())`
- `restaurantId String @map("restaurant_id")` with relation + `@@index([restaurantId])`
- `createdAt DateTime @default(now()) @map("created_at")`
- `updatedAt DateTime @updatedAt @map("updated_at")`
- snake_case `@@map("table_name")`, camelCase fields with `@map("snake_case")`
- Decimals: `@db.Decimal(10, 2)` for money
- JSON fields for flexible data: `Json`
- Indexes on frequently queried combos: `@@index([restaurantId, status])`, `@@index([restaurantId, createdAt(sort: Desc)])`

**Frontend patterns:**
- API client: `export async function getX(businessId, params?, options?: FetchOption)` — use `createApiClient({ fetch: options.fetch })` for SSR, `getApiClient()` for browser
- Page load: `+page.ts` with `depends('app:feature')`, `parent()` for businessId, `Promise.allSettled` for parallel loads
- State: `$state()`, `$derived()`, `$effect()` runes
- Props: `interface Props { ... }` then `let { ... }: Props = $props()`
- Dialogs: `open` prop + `onClose`/`onComplete` callbacks
- Toast: `import { toast } from 'svelte-sonner'`
- Invalidation: `invalidate('app:feature')` after mutations
- Icons: `@tabler/icons-svelte`
- URL state: `url.searchParams.get()` + `goto()` with `replaceState`

---

## P0 — Critical for Launch

---

### Task 1: Notification Module — Prisma Schema

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

**Step 1: Add notification models to Prisma schema**

Add after existing models:

```prisma
model DeviceToken {
  id             String   @id @default(uuid())
  userId         String   @map("user_id")
  restaurantId   String   @map("restaurant_id")
  token          String
  platform       String   // web, android, ios
  active         Boolean  @default(true)
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  user       User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@unique([userId, token])
  @@index([restaurantId])
  @@index([userId])
  @@map("device_tokens")
}

model NotificationLog {
  id             String    @id @default(uuid())
  restaurantId   String    @map("restaurant_id")
  recipientId    String?   @map("recipient_id")
  type           String    // sms, push, email
  channel        String    // twilio, firebase, resend
  recipient      String    // phone number or email or device token
  subject        String?
  body           String
  status         String    @default("pending") // pending, sent, delivered, failed
  error          String?
  metadata       Json?
  sentAt         DateTime? @map("sent_at")
  createdAt      DateTime  @default(now()) @map("created_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@index([restaurantId, type])
  @@index([restaurantId, status])
  @@index([recipientId])
  @@index([createdAt(sort: Desc)])
  @@map("notification_logs")
}
```

Also add `deviceTokens DeviceToken[]` and `notificationLogs NotificationLog[]` to the `Restaurant` model relations, and `deviceTokens DeviceToken[]` to `User` model relations.

**Step 2: Generate migration**

Run: `cd apps/api && npx prisma migrate dev --name add-notification-models`

**Step 3: Commit**

```bash
git add apps/api/prisma/
git commit -m "feat(notification): add DeviceToken and NotificationLog prisma models"
```

---

### Task 2: Notification Module — Provider Interface & Twilio SMS

**Files:**
- Create: `apps/api/src/modules/notification/providers/notification-provider.interface.ts`
- Create: `apps/api/src/modules/notification/providers/twilio-sms.provider.ts`
- Create: `apps/api/src/modules/notification/config/notification.config.ts`

**Step 1: Write provider interface**

```typescript
// apps/api/src/modules/notification/providers/notification-provider.interface.ts
export interface SendResult {
  success: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface SmsPayload {
  to: string;       // E.164 format: +919876543210
  body: string;
  from?: string;
}

export interface PushPayload {
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  imageUrl?: string;
}

export interface NotificationProvider {
  readonly type: 'sms' | 'push';
  send(payload: SmsPayload | PushPayload): Promise<SendResult>;
}
```

**Step 2: Write notification config**

```typescript
// apps/api/src/modules/notification/config/notification.config.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class NotificationConfigService {
  constructor(private config: ConfigService) {}

  get twilioAccountSid(): string {
    return this.config.getOrThrow('TWILIO_ACCOUNT_SID');
  }
  get twilioAuthToken(): string {
    return this.config.getOrThrow('TWILIO_AUTH_TOKEN');
  }
  get twilioFromNumber(): string {
    return this.config.getOrThrow('TWILIO_FROM_NUMBER');
  }
  get twilioWhatsappNumber(): string {
    return this.config.get('TWILIO_WHATSAPP_NUMBER', '');
  }
  get firebaseProjectId(): string {
    return this.config.get('FIREBASE_PROJECT_ID', '');
  }
  get firebasePrivateKey(): string {
    return this.config.get('FIREBASE_PRIVATE_KEY', '');
  }
  get firebaseClientEmail(): string {
    return this.config.get('FIREBASE_CLIENT_EMAIL', '');
  }
}
```

**Step 3: Write Twilio SMS provider**

```typescript
// apps/api/src/modules/notification/providers/twilio-sms.provider.ts
import { Injectable, Logger } from '@nestjs/common';
import { NotificationProvider, SendResult, SmsPayload } from './notification-provider.interface';
import { NotificationConfigService } from '../config/notification.config';
import Twilio from 'twilio';

@Injectable()
export class TwilioSmsProvider implements NotificationProvider {
  private readonly logger = new Logger(TwilioSmsProvider.name);
  readonly type = 'sms' as const;
  private client: Twilio.Twilio;

  constructor(private readonly config: NotificationConfigService) {
    this.client = Twilio(config.twilioAccountSid, config.twilioAuthToken);
  }

  async send(payload: SmsPayload): Promise<SendResult> {
    try {
      const message = await this.client.messages.create({
        to: payload.to,
        from: payload.from || this.config.twilioFromNumber,
        body: payload.body,
      });
      this.logger.log(`SMS sent: ${message.sid} → ${payload.to}`);
      return { success: true, providerMessageId: message.sid };
    } catch (error) {
      this.logger.error(`SMS failed → ${payload.to}: ${error.message}`);
      return { success: false, error: error.message };
    }
  }
}
```

**Step 4: Install Twilio SDK**

Run: `cd apps/api && npm install twilio`

**Step 5: Commit**

```bash
git add apps/api/src/modules/notification/ apps/api/package.json backend/package-lock.json
git commit -m "feat(notification): add provider interface, config, and Twilio SMS provider"
```

---

### Task 3: Notification Module — Firebase Push Provider

**Files:**
- Create: `apps/api/src/modules/notification/providers/firebase-push.provider.ts`

**Step 1: Write Firebase push provider**

```typescript
// apps/api/src/modules/notification/providers/firebase-push.provider.ts
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { NotificationProvider, PushPayload, SendResult } from './notification-provider.interface';
import { NotificationConfigService } from '../config/notification.config';
import * as admin from 'firebase-admin';

@Injectable()
export class FirebasePushProvider implements NotificationProvider, OnModuleInit {
  private readonly logger = new Logger(FirebasePushProvider.name);
  readonly type = 'push' as const;
  private app: admin.app.App;

  constructor(private readonly config: NotificationConfigService) {}

  onModuleInit() {
    if (this.config.firebaseProjectId) {
      this.app = admin.initializeApp({
        credential: admin.credential.cert({
          projectId: this.config.firebaseProjectId,
          privateKey: this.config.firebasePrivateKey?.replace(/\\n/g, '\n'),
          clientEmail: this.config.firebaseClientEmail,
        }),
      });
      this.logger.log('Firebase Admin initialized');
    } else {
      this.logger.warn('Firebase not configured — push notifications disabled');
    }
  }

  async send(payload: PushPayload): Promise<SendResult> {
    if (!this.app) {
      return { success: false, error: 'Firebase not configured' };
    }
    try {
      const messageId = await admin.messaging(this.app).send({
        token: payload.token,
        notification: { title: payload.title, body: payload.body, imageUrl: payload.imageUrl },
        data: payload.data,
      });
      this.logger.log(`Push sent: ${messageId}`);
      return { success: true, providerMessageId: messageId };
    } catch (error) {
      this.logger.error(`Push failed: ${error.message}`);
      return { success: false, error: error.message };
    }
  }
}
```

**Step 2: Install Firebase Admin**

Run: `cd apps/api && npm install firebase-admin`

**Step 3: Commit**

```bash
git add apps/api/src/modules/notification/providers/firebase-push.provider.ts apps/api/package.json backend/package-lock.json
git commit -m "feat(notification): add Firebase push notification provider"
```

---

### Task 4: Notification Module — Queue Processors

**Files:**
- Create: `apps/api/src/lib/queues/sms.processor.ts`
- Create: `apps/api/src/lib/queues/push.processor.ts`
- Modify: `apps/api/src/lib/queues/queues.module.ts` — register new processors and queues

**Step 1: Write SMS processor**

```typescript
// apps/api/src/lib/queues/sms.processor.ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { TwilioSmsProvider } from 'src/modules/notification/providers/twilio-sms.provider';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface SmsJobData {
  restaurantId: string;
  recipientId?: string;
  to: string;
  body: string;
  notificationLogId?: string;
}

@Processor('sms')
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(
    private readonly smsProvider: TwilioSmsProvider,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<SmsJobData>): Promise<void> {
    const { to, body, notificationLogId } = job.data;
    this.logger.log(`Processing SMS job ${job.id} → ${to}`);

    const result = await this.smsProvider.send({ to, body });

    if (notificationLogId) {
      await this.prisma.notificationLog.update({
        where: { id: notificationLogId },
        data: {
          status: result.success ? 'sent' : 'failed',
          error: result.error,
          sentAt: result.success ? new Date() : undefined,
          metadata: result.providerMessageId
            ? { providerMessageId: result.providerMessageId }
            : undefined,
        },
      });
    }
  }
}
```

**Step 2: Write Push processor** (same pattern — uses `FirebasePushProvider`)

```typescript
// apps/api/src/lib/queues/push.processor.ts
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { FirebasePushProvider } from 'src/modules/notification/providers/firebase-push.provider';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface PushJobData {
  restaurantId: string;
  recipientId?: string;
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  notificationLogId?: string;
}

@Processor('push')
export class PushProcessor extends WorkerHost {
  private readonly logger = new Logger(PushProcessor.name);

  constructor(
    private readonly pushProvider: FirebasePushProvider,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<PushJobData>): Promise<void> {
    const { token, title, body, data, notificationLogId } = job.data;
    this.logger.log(`Processing push job ${job.id}`);

    const result = await this.pushProvider.send({ token, title, body, data });

    if (notificationLogId) {
      await this.prisma.notificationLog.update({
        where: { id: notificationLogId },
        data: {
          status: result.success ? 'sent' : 'failed',
          error: result.error,
          sentAt: result.success ? new Date() : undefined,
        },
      });
    }
  }
}
```

**Step 3: Register in queues module**

Add to `apps/api/src/lib/queues/queues.module.ts`:
- `BullModule.registerQueue({ name: 'sms' })`, `BullModule.registerQueue({ name: 'push' })`
- Add `SmsProcessor`, `PushProcessor` to providers
- Import `NotificationConfigService`, `TwilioSmsProvider`, `FirebasePushProvider`

**Step 4: Commit**

```bash
git add apps/api/src/lib/queues/
git commit -m "feat(notification): add SMS and push BullMQ queue processors"
```

---

### Task 5: Notification Module — Service, Controller, Module

**Files:**
- Create: `apps/api/src/modules/notification/notification.service.ts`
- Create: `apps/api/src/modules/notification/notification.controller.ts`
- Create: `apps/api/src/modules/notification/notification.module.ts`
- Create: `apps/api/src/modules/notification/dto/index.ts`
- Create: `apps/api/src/modules/notification/index.ts`
- Modify: `apps/api/src/app.module.ts` — import NotificationModule

**Step 1: Write NotificationService**

The orchestrator service that:
- Creates `NotificationLog` entries
- Dispatches to correct queue (sms/push/email)
- Manages device token CRUD
- Reads notification preferences

Key methods:
- `sendSms(restaurantId, to, body, recipientId?)` — creates log, enqueues to `sms` queue
- `sendPush(restaurantId, userId, title, body, data?)` — looks up device tokens, enqueues to `push` queue for each
- `sendToUser(restaurantId, userId, { sms?, push?, email? })` — multi-channel dispatch based on user preferences
- `registerDevice(userId, restaurantId, token, platform)` — upsert DeviceToken
- `removeDevice(userId, token)` — deactivate token
- `getHistory(restaurantId, options?)` — paginated notification log

**Step 2: Write NotificationController**

Endpoints:
- `POST /business/:businessId/notifications/device-token` — register FCM token
- `DELETE /business/:businessId/notifications/device-token` — remove token
- `GET /business/:businessId/notifications/history` — notification log (admin)
- `GET /business/:businessId/notifications/preferences` — get user preferences
- `PUT /business/:businessId/notifications/preferences` — update preferences

Roles: Device token endpoints for all authenticated users. History for MANAGER+. Preferences for all authenticated.

**Step 3: Wire module**

```typescript
// apps/api/src/modules/notification/notification.module.ts
@Module({
  imports: [PrismaModule, BullModule.registerQueue({ name: 'sms' }), BullModule.registerQueue({ name: 'push' })],
  controllers: [NotificationController],
  providers: [NotificationService, NotificationConfigService, TwilioSmsProvider, FirebasePushProvider],
  exports: [NotificationService],
})
export class NotificationModule {}
```

**Step 4: Register in app.module.ts** — add `NotificationModule` to imports

**Step 5: Commit**

```bash
git add apps/api/src/modules/notification/ apps/api/src/app.module.ts
git commit -m "feat(notification): add notification service, controller, and module"
```

---

### Task 6: Notification Module — Frontend Integration

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/settings/+page.svelte` — add notification preferences section
- Create: `frontend/src/lib/api/notification.ts` — API client

**Step 1: Write notification API client**

```typescript
// frontend/src/lib/api/notification.ts
import { createApiClient, getApiClient } from './client';
type FetchOption = { fetch?: typeof fetch };

export async function registerDeviceToken(
  businessId: string,
  data: { token: string; platform: string },
  options?: FetchOption,
) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.post(`/business/${businessId}/notifications/device-token`, data);
}

export async function removeDeviceToken(
  businessId: string,
  token: string,
  options?: FetchOption,
) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.delete(`/business/${businessId}/notifications/device-token`, { body: { token } });
}

export async function getNotificationPreferences(
  businessId: string,
  options?: FetchOption,
) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.get(`/business/${businessId}/notifications/preferences`);
}

export async function updateNotificationPreferences(
  businessId: string,
  data: { smsEnabled?: boolean; pushEnabled?: boolean; emailEnabled?: boolean },
  options?: FetchOption,
) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.put(`/business/${businessId}/notifications/preferences`, data);
}
```

**Step 2: Add push notification registration**

In the main app layout or settings page, add Firebase client SDK initialization:
- `npm install firebase` in frontend
- On settings page, add toggle for push notifications
- When enabled: request notification permission → get FCM token → call `registerDeviceToken()`
- When disabled: call `removeDeviceToken()`

**Step 3: Add notification preferences UI to settings page**

Add a "Notifications" section with toggles for:
- Email notifications (on/off)
- SMS notifications (on/off)  
- Push notifications (on/off) — triggers browser permission request

**Step 4: Commit**

```bash
git add frontend/src/lib/api/notification.ts frontend/src/routes/ frontend/package.json frontend/package-lock.json
git commit -m "feat(notification): add frontend notification API client and preferences UI"
```

---

### Task 7: Stripe Integration — Prisma Schema Changes

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

**Step 1: Add gateway fields**

Add to `Payment` model:
```prisma
gatewayType     String?   @map("gateway_type")    // razorpay, stripe, dodo
gatewayPaymentId String?  @map("gateway_payment_id")
```

Add to `Customer` model:
```prisma
stripeCustomerId String?  @map("stripe_customer_id")
```

Add to `Restaurant` model `settings` JSON (no schema change needed — handled in code):
- `paymentGateways: { stripe: { enabled, publishableKey, secretKey }, razorpay: { enabled, keyId, keySecret } }`

**Step 2: Generate migration**

Run: `cd apps/api && npx prisma migrate dev --name add-payment-gateway-fields`

**Step 3: Commit**

```bash
git add apps/api/prisma/
git commit -m "feat(payment): add gateway type and stripe customer fields to schema"
```

---

### Task 8: Stripe Integration — Gateway Interface & Implementation

**Files:**
- Create: `apps/api/src/modules/payment/gateways/payment-gateway.interface.ts`
- Create: `apps/api/src/modules/payment/gateways/stripe.gateway.ts`
- Create: `apps/api/src/modules/payment/gateways/razorpay.gateway.ts`

**Step 1: Write gateway interface**

```typescript
// apps/api/src/modules/payment/gateways/payment-gateway.interface.ts
export interface CreatePaymentIntentInput {
  amount: number;        // in smallest currency unit (paise/cents)
  currency: string;      // INR, USD, etc.
  orderId: string;
  customerEmail?: string;
  metadata?: Record<string, string>;
}

export interface PaymentIntentResult {
  intentId: string;
  clientSecret: string;
  status: string;
}

export interface RefundInput {
  paymentIntentId: string;
  amount?: number;       // partial refund amount, omit for full
  reason?: string;
}

export interface RefundResult {
  refundId: string;
  status: string;
  amount: number;
}

export interface PaymentGateway {
  readonly name: string;
  createPaymentIntent(input: CreatePaymentIntentInput): Promise<PaymentIntentResult>;
  confirmPayment(intentId: string): Promise<{ status: string }>;
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhookSignature(payload: string | Buffer, signature: string): boolean;
}
```

**Step 2: Write Stripe gateway**

Uses `stripe` npm package. Implements `PaymentGateway` interface:
- `createPaymentIntent()` → `stripe.paymentIntents.create()`
- `confirmPayment()` → `stripe.paymentIntents.retrieve()`
- `refund()` → `stripe.refunds.create()`
- `verifyWebhookSignature()` → `stripe.webhooks.constructEvent()`

**Step 3: Write Razorpay gateway wrapper**

Wraps existing `RazorpayService` to implement `PaymentGateway` interface. Minimal changes — adapter around existing code.

**Step 4: Install Stripe**

Run: `cd apps/api && npm install stripe`

**Step 5: Commit**

```bash
git add apps/api/src/modules/payment/gateways/ apps/api/package.json backend/package-lock.json
git commit -m "feat(payment): add payment gateway interface with Stripe and Razorpay implementations"
```

---

### Task 9: Stripe Integration — Controller & Webhook

**Files:**
- Create: `apps/api/src/modules/payment/stripe/stripe.controller.ts`
- Create: `apps/api/src/modules/payment/stripe/stripe-webhook.controller.ts`
- Modify: `apps/api/src/modules/payment/payment.module.ts` — register new controllers/providers
- Modify: `apps/api/src/main.ts` — add raw body for `/webhook/stripe` (same pattern as dodo)

**Step 1: Write Stripe controller**

Endpoints:
- `POST /api/business/:businessId/payments/stripe/create-intent` — creates Stripe PaymentIntent
- `POST /api/business/:businessId/payments/stripe/confirm` — confirms after client-side completion

**Step 2: Write Stripe webhook controller**

- Mounted at `/webhook/stripe` (excluded from global API prefix, like dodo)
- Verifies signature using `stripe.webhooks.constructEvent()`
- Handles: `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`
- Deduplicates via `WebhookEvent` table (existing pattern)

**Step 3: Register raw body capture for `/webhook/stripe` in main.ts** (same pattern as existing dodo webhook)

**Step 4: Update payment module** — add StripeGateway, StripeController, StripeWebhookController

**Step 5: Commit**

```bash
git add apps/api/src/modules/payment/ apps/api/src/main.ts
git commit -m "feat(payment): add Stripe controller and webhook handler"
```

---

### Task 10: Stripe Integration — Frontend

**Files:**
- Create: `frontend/src/lib/api/stripe.ts`
- Modify: `frontend/src/lib/components/pos/PaymentDialog.svelte` — add Stripe payment method
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/settings/payments/+page.svelte` — add Stripe config

**Step 1: Install Stripe.js**

Run: `cd frontend && npm install @stripe/stripe-js`

**Step 2: Write Stripe API client**

```typescript
// frontend/src/lib/api/stripe.ts
import { createApiClient, getApiClient } from './client';
type FetchOption = { fetch?: typeof fetch };

export async function createStripeIntent(
  businessId: string,
  data: { amount: number; currency: string; orderId: string },
  options?: FetchOption,
) {
  const api = options?.fetch ? createApiClient({ fetch: options.fetch }) : getApiClient();
  return api.post<{ clientSecret: string; intentId: string }>(
    `/business/${businessId}/payments/stripe/create-intent`,
    data,
  );
}
```

**Step 3: Update PaymentDialog.svelte**

- Add Stripe as a payment method option (alongside cash, card, UPI)
- When Stripe selected: load `@stripe/stripe-js`, mount Stripe Elements card input
- On submit: create intent via API → confirm with Stripe.js → report result
- Apple Pay / Google Pay: add Stripe `PaymentRequestButton` element (auto-detects supported wallets)

**Step 4: Add Stripe configuration to payment settings**

- Fields: Stripe publishable key, secret key (stored in restaurant settings JSON)
- Enable/disable toggle
- Test mode indicator

**Step 5: Commit**

```bash
git add frontend/src/lib/api/stripe.ts frontend/src/lib/components/pos/PaymentDialog.svelte frontend/src/routes/ frontend/package.json frontend/package-lock.json
git commit -m "feat(payment): add Stripe payment flow and Apple Pay/Google Pay support in frontend"
```

---

### Task 11: Receipt Delivery — Prisma & Backend

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add ReceiptDelivery model
- Create: `apps/api/src/modules/receipt/receipt-delivery.service.ts`
- Create: `apps/api/src/modules/receipt/receipt-delivery.controller.ts`
- Create: `apps/api/src/modules/receipt/receipt-delivery.module.ts`
- Create: `apps/api/src/modules/receipt/whatsapp/whatsapp.provider.ts`
- Create: `apps/api/src/modules/receipt/index.ts`

**Step 1: Add Prisma model**

```prisma
model ReceiptDelivery {
  id             String    @id @default(uuid())
  restaurantId   String    @map("restaurant_id")
  orderId        String    @map("order_id")
  paymentId      String?   @map("payment_id")
  channel        String    // email, whatsapp
  recipient      String    // email address or phone number
  status         String    @default("pending") // pending, sent, delivered, failed
  error          String?
  sentAt         DateTime? @map("sent_at")
  createdBy      String    @map("created_by")
  createdAt      DateTime  @default(now()) @map("created_at")

  order      Order      @relation(fields: [orderId], references: [id], onDelete: Cascade)
  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@index([restaurantId, orderId])
  @@index([status])
  @@map("receipt_deliveries")
}
```

**Step 2: Run migration**

Run: `cd apps/api && npx prisma migrate dev --name add-receipt-delivery`

**Step 3: Write WhatsApp provider**

Uses Twilio WhatsApp API (same Twilio client as SMS, different `from` number with `whatsapp:` prefix):

```typescript
// apps/api/src/modules/receipt/whatsapp/whatsapp.provider.ts
@Injectable()
export class WhatsappProvider {
  private client: Twilio.Twilio;

  constructor(private config: NotificationConfigService) {
    this.client = Twilio(config.twilioAccountSid, config.twilioAuthToken);
  }

  async sendPdf(to: string, pdfBuffer: Buffer, message: string): Promise<{ success: boolean; error?: string }> {
    // Upload PDF to temporary URL (Cloudinary or S3), then send via Twilio WhatsApp with mediaUrl
    const mediaUrl = await this.uploadToCloudinary(pdfBuffer);
    await this.client.messages.create({
      from: `whatsapp:${this.config.twilioWhatsappNumber}`,
      to: `whatsapp:${to}`,
      body: message,
      mediaUrl: [mediaUrl],
    });
    return { success: true };
  }
}
```

**Step 4: Write ReceiptDeliveryService**

Flow:
1. Fetch order + payment data
2. Generate PDF via existing `PdfService.generateInvoice()`
3. If email: attach PDF to email via existing `MailService` using invoice template
4. If WhatsApp: send via `WhatsappProvider.sendPdf()`
5. Create `ReceiptDelivery` record with status
6. Queue via BullMQ for async processing

**Step 5: Write controller**

- `POST /api/business/:businessId/orders/:orderId/send-receipt` — body: `{ channel: 'email' | 'whatsapp', recipient: string }`
- `GET /api/business/:businessId/orders/:orderId/receipt-deliveries` — delivery history for order

**Step 6: Register module, add to app.module.ts**

**Step 7: Commit**

```bash
git add apps/api/prisma/ apps/api/src/modules/receipt/ apps/api/src/app.module.ts
git commit -m "feat(receipt): add receipt delivery service with email and WhatsApp channels"
```

---

### Task 12: Receipt Delivery — Frontend

**Files:**
- Create: `frontend/src/lib/api/receipt.ts`
- Modify: `frontend/src/lib/components/pos/ReceiptDialog.svelte` — add "Send Receipt" dropdown

**Step 1: Write receipt API client**

```typescript
// frontend/src/lib/api/receipt.ts
export async function sendReceipt(
  businessId: string,
  orderId: string,
  data: { channel: 'email' | 'whatsapp'; recipient: string },
  options?: FetchOption,
) { ... }

export async function getReceiptDeliveries(
  businessId: string,
  orderId: string,
  options?: FetchOption,
) { ... }
```

**Step 2: Update ReceiptDialog.svelte**

Add after existing Print/Download buttons:
- "Send Receipt" dropdown button with options: "Email" and "WhatsApp"
- On click: show input for recipient (pre-fill from customer if linked)
- On submit: call `sendReceipt()` → toast success/error
- Show delivery history below (small list of previous sends)

**Step 3: Commit**

```bash
git add frontend/src/lib/api/receipt.ts frontend/src/lib/components/pos/ReceiptDialog.svelte
git commit -m "feat(receipt): add send receipt UI with email and WhatsApp options"
```

---

### Task 13: Print Flow Polish

**Files:**
- Modify: `apps/api/src/modules/order/order.controller.ts` — add thermal print endpoint
- Modify: `frontend/src/lib/components/pos/ReceiptDialog.svelte` — improve print flow

**Step 1: Add thermal print endpoint**

Add to order controller:
- `GET /api/business/:businessId/orders/:orderId/thermal-receipt` — returns ESC/POS binary data as `application/octet-stream`
- Uses existing `PrintService` to generate ESC/POS encoded receipt
- Content-Type: `application/octet-stream`

**Step 2: Improve frontend print flow**

In ReceiptDialog.svelte:
- "Print" button: first try `window.print()` (browser print dialog with print-optimized CSS)
- Add "Thermal Print" button: fetches ESC/POS data from endpoint → sends to printer via WebUSB API if supported, otherwise shows instructions for connecting a thermal printer
- Fallback: download ESC/POS file for manual print

**Step 3: Commit**

```bash
git add apps/api/src/modules/order/ frontend/src/lib/components/pos/ReceiptDialog.svelte
git commit -m "feat(receipt): polish print flow with thermal printer support and WebUSB"
```

---

## P1 — Important for Operations

---

### Task 14: Staff Scheduling — Prisma Schema

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

**Step 1: Add scheduling models**

```prisma
model ShiftTemplate {
  id             String   @id @default(uuid())
  restaurantId   String   @map("restaurant_id")
  name           String   // "Morning", "Evening", "Night"
  startTime      String   // "09:00" (HH:mm format)
  endTime        String   // "17:00"
  breakMinutes   Int      @default(0) @map("break_minutes")
  color          String?
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  shifts     Shift[]

  @@index([restaurantId])
  @@map("shift_templates")
}

model Shift {
  id               String    @id @default(uuid())
  restaurantId     String    @map("restaurant_id")
  businessUserId   String    @map("business_user_id")
  templateId       String?   @map("template_id")
  date             DateTime  @db.Date
  startTime        String    @map("start_time")   // "09:00"
  endTime          String    @map("end_time")     // "17:00"
  breakMinutes     Int       @default(0) @map("break_minutes")
  status           String    @default("scheduled") // scheduled, confirmed, completed, absent, swapped
  notes            String?
  createdBy        String    @map("created_by")
  createdAt        DateTime  @default(now()) @map("created_at")
  updatedAt        DateTime  @updatedAt @map("updated_at")

  restaurant   Restaurant    @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  businessUser BusinessUser  @relation(fields: [businessUserId], references: [id], onDelete: Cascade)
  template     ShiftTemplate? @relation(fields: [templateId], references: [id])
  overtimeLog  OvertimeLog?

  @@index([restaurantId, date])
  @@index([businessUserId, date])
  @@index([restaurantId, businessUserId, date])
  @@map("shifts")
}

model LeaveRequest {
  id               String    @id @default(uuid())
  restaurantId     String    @map("restaurant_id")
  businessUserId   String    @map("business_user_id")
  type             String    // sick, casual, earned, unpaid
  startDate        DateTime  @map("start_date") @db.Date
  endDate          DateTime  @map("end_date") @db.Date
  reason           String?
  status           String    @default("pending") // pending, approved, rejected
  approvedBy       String?   @map("approved_by")
  approvedAt       DateTime? @map("approved_at")
  createdAt        DateTime  @default(now()) @map("created_at")
  updatedAt        DateTime  @updatedAt @map("updated_at")

  restaurant   Restaurant   @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  businessUser BusinessUser @relation(fields: [businessUserId], references: [id], onDelete: Cascade)

  @@index([restaurantId, status])
  @@index([businessUserId, startDate])
  @@map("leave_requests")
}

model OvertimeLog {
  id               String   @id @default(uuid())
  restaurantId     String   @map("restaurant_id")
  businessUserId   String   @map("business_user_id")
  shiftId          String   @unique @map("shift_id")
  extraMinutes     Int      @map("extra_minutes")
  rate             Decimal? @db.Decimal(10, 2)
  approved         Boolean  @default(false)
  approvedBy       String?  @map("approved_by")
  createdAt        DateTime @default(now()) @map("created_at")

  restaurant   Restaurant   @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  businessUser BusinessUser @relation(fields: [businessUserId], references: [id], onDelete: Cascade)
  shift        Shift        @relation(fields: [shiftId], references: [id], onDelete: Cascade)

  @@index([restaurantId])
  @@index([businessUserId])
  @@map("overtime_logs")
}
```

**Step 2: Add relations to existing models** (`Restaurant`, `BusinessUser`)

**Step 3: Run migration**

Run: `cd apps/api && npx prisma migrate dev --name add-scheduling-models`

**Step 4: Commit**

```bash
git add apps/api/prisma/
git commit -m "feat(schedule): add Shift, ShiftTemplate, LeaveRequest, OvertimeLog prisma models"
```

---

### Task 15: Staff Scheduling — Backend Module

**Files:**
- Create: `apps/api/src/modules/schedule/schedule.module.ts`
- Create: `apps/api/src/modules/schedule/schedule.service.ts`
- Create: `apps/api/src/modules/schedule/schedule.controller.ts`
- Create: `apps/api/src/modules/schedule/dto/` — CreateShiftDto, CreateShiftTemplateDto, CreateLeaveRequestDto, etc.
- Create: `apps/api/src/modules/schedule/index.ts`
- Modify: `apps/api/src/app.module.ts`

**Step 1: Write ScheduleService**

Key methods:
- `createShiftTemplate(businessId, dto, userId)` — CRUD for templates
- `createShift(businessId, dto, userId)` — assign shift to staff member
- `bulkCreateShifts(businessId, shifts[], userId)` — week roster creation
- `getRoster(businessId, weekStart, weekEnd)` — returns shifts grouped by staff × day
- `detectConflicts(businessId, businessUserId, date, startTime, endTime)` — check for overlapping shifts
- `createLeaveRequest(businessId, businessUserId, dto)` — submit leave
- `approveLeaveRequest(id, approvedBy)` / `rejectLeaveRequest(id, approvedBy)`
- `getOvertimeReport(businessId, startDate, endDate)` — aggregate overtime by staff

**Step 2: Write ScheduleController**

Route: `business/:businessId/schedule`

Endpoints:
- `POST /templates` — create shift template (MANAGER+)
- `GET /templates` — list templates
- `POST /shifts` — create single shift (MANAGER+)
- `POST /shifts/bulk` — bulk create (MANAGER+)
- `GET /roster` — weekly roster (query: `weekStart`)
- `GET /conflicts` — check conflicts (query: `businessUserId`, `date`, `startTime`, `endTime`)
- `POST /leave-requests` — submit leave (STAFF+)
- `GET /leave-requests` — list leave requests (MANAGER+ sees all, STAFF sees own)
- `PATCH /leave-requests/:id/approve` — approve (MANAGER+)
- `PATCH /leave-requests/:id/reject` — reject (MANAGER+)
- `GET /overtime` — overtime report (MANAGER+)

**Step 3: Wire module and register in app.module.ts**

**Step 4: Commit**

```bash
git add apps/api/src/modules/schedule/ apps/api/src/app.module.ts
git commit -m "feat(schedule): add staff scheduling backend module with roster, leaves, and overtime"
```

---

### Task 16: Staff Scheduling — Frontend

**Files:**
- Create: `frontend/src/lib/api/schedule.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/team/schedule/+page.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/team/schedule/+page.svelte`

**Step 1: Write schedule API client**

Functions: `getShiftTemplates`, `createShiftTemplate`, `getRoster`, `createShift`, `bulkCreateShifts`, `getLeaveRequests`, `createLeaveRequest`, `approveLeaveRequest`, `rejectLeaveRequest`, `getOvertimeReport`

**Step 2: Create roster page**

Weekly grid view:
- Rows: staff members
- Columns: days of the week
- Cells: shift assignments (color-coded by template)
- Click cell to assign/edit shift
- "Add Shift" dialog with template picker, time override, staff picker
- Week navigation (prev/next arrows)
- Leave indicators (striped cells for approved leave)
- Conflict warnings (red border)

**Step 3: Add leave management tab**

Tab within the schedule page:
- Pending requests list with approve/reject buttons
- Leave calendar view showing who's off when
- Leave request form for staff

**Step 4: Commit**

```bash
git add frontend/src/lib/api/schedule.ts frontend/src/routes/
git commit -m "feat(schedule): add staff scheduling frontend with roster grid and leave management"
```

---

### Task 17: Delivery Management — Prisma Schema

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

**Step 1: Add delivery models**

```prisma
model DeliveryDriver {
  id             String   @id @default(uuid())
  restaurantId   String   @map("restaurant_id")
  name           String
  phone          String
  vehicleType    String?  @map("vehicle_type")  // bike, car, bicycle
  status         String   @default("offline")    // available, busy, offline
  isActive       Boolean  @default(true) @map("is_active")
  createdAt      DateTime @default(now()) @map("created_at")
  updatedAt      DateTime @updatedAt @map("updated_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  deliveries Delivery[]

  @@index([restaurantId, status])
  @@map("delivery_drivers")
}

model DeliveryZone {
  id              String   @id @default(uuid())
  restaurantId    String   @map("restaurant_id")
  name            String
  polygon         Json     // GeoJSON polygon coordinates
  deliveryFee     Decimal  @map("delivery_fee") @db.Decimal(10, 2)
  minOrderAmount  Decimal  @map("min_order_amount") @db.Decimal(10, 2)
  estimatedMinutes Int     @map("estimated_minutes")
  isActive        Boolean  @default(true) @map("is_active")
  createdAt       DateTime @default(now()) @map("created_at")
  updatedAt       DateTime @updatedAt @map("updated_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  deliveries Delivery[]

  @@index([restaurantId])
  @@map("delivery_zones")
}

model Delivery {
  id               String    @id @default(uuid())
  restaurantId     String    @map("restaurant_id")
  orderId          String    @map("order_id")
  driverId         String?   @map("driver_id")
  zoneId           String?   @map("zone_id")
  status           String    @default("pending") // pending, assigned, picked_up, in_transit, delivered, failed
  customerAddress  String    @map("customer_address")
  customerPhone    String    @map("customer_phone")
  customerName     String?   @map("customer_name")
  deliveryFee      Decimal   @map("delivery_fee") @db.Decimal(10, 2)
  estimatedMinutes Int?      @map("estimated_minutes")
  trackingToken    String    @unique @map("tracking_token")
  notes            String?
  assignedAt       DateTime? @map("assigned_at")
  pickedUpAt       DateTime? @map("picked_up_at")
  deliveredAt      DateTime? @map("delivered_at")
  createdAt        DateTime  @default(now()) @map("created_at")
  updatedAt        DateTime  @updatedAt @map("updated_at")

  restaurant Restaurant     @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  order      Order           @relation(fields: [orderId], references: [id])
  driver     DeliveryDriver? @relation(fields: [driverId], references: [id])
  zone       DeliveryZone?   @relation(fields: [zoneId], references: [id])

  @@index([restaurantId, status])
  @@index([driverId, status])
  @@index([trackingToken])
  @@index([orderId])
  @@map("deliveries")
}
```

**Step 2: Run migration**

Run: `cd apps/api && npx prisma migrate dev --name add-delivery-models`

**Step 3: Commit**

```bash
git add apps/api/prisma/
git commit -m "feat(delivery): add DeliveryDriver, DeliveryZone, and Delivery prisma models"
```

---

### Task 18: Delivery Management — Backend Module

**Files:**
- Create: `apps/api/src/modules/delivery/delivery.module.ts`
- Create: `apps/api/src/modules/delivery/delivery.service.ts`
- Create: `apps/api/src/modules/delivery/delivery.controller.ts`
- Create: `apps/api/src/modules/delivery/delivery-zone.service.ts`
- Create: `apps/api/src/modules/delivery/dto/`
- Create: `apps/api/src/modules/delivery/index.ts`
- Modify: `apps/api/src/app.module.ts`

Key service methods:
- Driver CRUD with status management
- Zone CRUD with point-in-polygon check (`isPointInZone(lat, lng)`)
- `assignDelivery(orderId, driverId)` — creates Delivery, sets driver busy, notifies via push
- `updateStatus(deliveryId, status)` — state machine transitions with timestamp updates
- `getActiveDeliveries(businessId)` — all non-terminal deliveries
- `trackDelivery(trackingToken)` — public, returns status + driver info + estimated time
- `calculateDeliveryFee(businessId, lat, lng)` — find matching zone, return fee

Public tracking endpoint: `GET /api/delivery/track/:token` (no auth guard — use `@Public()` decorator)

**Commit after implementation**

---

### Task 19: Delivery Management — Frontend

**Files:**
- Create: `frontend/src/lib/api/delivery.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/delivery/` — drivers, zones, active pages
- Create: `frontend/src/routes/(public)/delivery/track/[token]/+page.svelte`

Three pages:
1. **Drivers** — table with name, phone, vehicle, status badge. Add/edit dialog.
2. **Zones** — table with name, fee, min order, estimated time. Add/edit with coordinate entry (or map if feasible).
3. **Active** — kanban-style pipeline: Pending → Assigned → Picked Up → In Transit → Delivered. Cards with order number, driver, address, time elapsed.

Public tracking page: shows delivery status steps, driver name/phone, estimated time.

**Commit after implementation**

---

### Task 20: Purchase Orders — Prisma Schema

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

**Step 1: Add PO models** (check if Supplier model exists first — extend if so, create if not)

```prisma
model PurchaseOrder {
  id             String    @id @default(uuid())
  restaurantId   String    @map("restaurant_id")
  supplierId     String    @map("supplier_id")
  orderNumber    String    @unique @map("order_number")
  status         String    @default("draft") // draft, sent, partially_received, received, cancelled
  orderDate      DateTime  @map("order_date") @db.Date
  expectedDate   DateTime? @map("expected_date") @db.Date
  totalAmount    Decimal   @default(0) @map("total_amount") @db.Decimal(10, 2)
  notes          String?
  createdBy      String    @map("created_by")
  createdAt      DateTime  @default(now()) @map("created_at")
  updatedAt      DateTime  @updatedAt @map("updated_at")

  restaurant Restaurant          @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  supplier   Supplier             @relation(fields: [supplierId], references: [id])
  items      PurchaseOrderItem[]

  @@index([restaurantId, status])
  @@index([supplierId])
  @@index([orderDate(sort: Desc)])
  @@map("purchase_orders")
}

model PurchaseOrderItem {
  id               String  @id @default(uuid())
  purchaseOrderId  String  @map("purchase_order_id")
  inventoryItemId  String  @map("inventory_item_id")
  quantity         Decimal @db.Decimal(10, 3)
  unitPrice        Decimal @map("unit_price") @db.Decimal(10, 2)
  receivedQuantity Decimal @default(0) @map("received_quantity") @db.Decimal(10, 3)

  purchaseOrder PurchaseOrder @relation(fields: [purchaseOrderId], references: [id], onDelete: Cascade)
  inventoryItem InventoryItem @relation(fields: [inventoryItemId], references: [id])

  @@index([purchaseOrderId])
  @@map("purchase_order_items")
}

model AutoReorderRule {
  id              String  @id @default(uuid())
  restaurantId    String  @map("restaurant_id")
  inventoryItemId String  @map("inventory_item_id")
  supplierId      String  @map("supplier_id")
  reorderPoint    Decimal @map("reorder_point") @db.Decimal(10, 3)
  reorderQuantity Decimal @map("reorder_quantity") @db.Decimal(10, 3)
  enabled         Boolean @default(true)

  restaurant    Restaurant    @relation(fields: [restaurantId], references: [id], onDelete: Cascade)
  inventoryItem InventoryItem @relation(fields: [inventoryItemId], references: [id])
  supplier      Supplier      @relation(fields: [supplierId], references: [id])

  @@unique([restaurantId, inventoryItemId])
  @@map("auto_reorder_rules")
}
```

**Step 2: Run migration, commit**

---

### Task 21: Purchase Orders — Backend Module

**Files:**
- Create: `apps/api/src/modules/purchase-order/` — full module
- Modify: `apps/api/src/app.module.ts`

Key service methods:
- PO CRUD with status lifecycle
- `receivePurchaseOrder(poId, items: { itemId, receivedQty }[])` — in a transaction: update PO item received quantities, create StockTransactions (type: 'add'), update InventoryItem stock levels, set PO status to received/partially_received
- `generatePurchaseOrderNumber()` — `PO-{timestampBase36}-{suffix}`
- Auto-reorder cron: `@Cron('0 */6 * * *')` — check inventory levels against `AutoReorderRule`, create draft POs

**Commit after implementation**

---

### Task 22: Purchase Orders — Frontend

**Files:**
- Create: `frontend/src/lib/api/purchase-order.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/inventory/purchase-orders/+page.svelte`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/inventory/purchase-orders/new/+page.svelte`

Pages:
1. **PO List** — table with order number, supplier, status badge, date, total. Filter by status. Click to view details.
2. **New PO** — select supplier, add items from inventory (searchable), set quantities + prices, save as draft or send.
3. **PO Detail** (dialog or page) — line items, receiving form (enter received quantities), mark received button.

**Commit after implementation**

---

### Task 23: Waitlist — Prisma Schema

**Files:**
- Modify: `apps/api/prisma/schema.prisma`

```prisma
model WaitlistEntry {
  id                   String    @id @default(uuid())
  restaurantId         String    @map("restaurant_id")
  customerName         String    @map("customer_name")
  customerPhone        String?   @map("customer_phone")
  partySize            Int       @map("party_size")
  status               String    @default("waiting") // waiting, notified, seated, cancelled, no_show
  position             Int
  estimatedWaitMinutes Int?      @map("estimated_wait_minutes")
  trackingToken        String    @unique @map("tracking_token")
  notes                String?
  notifiedAt           DateTime? @map("notified_at")
  seatedAt             DateTime? @map("seated_at")
  joinedAt             DateTime  @default(now()) @map("joined_at")
  createdAt            DateTime  @default(now()) @map("created_at")
  updatedAt            DateTime  @updatedAt @map("updated_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@index([restaurantId, status])
  @@index([trackingToken])
  @@index([restaurantId, position])
  @@map("waitlist_entries")
}
```

**Run migration, commit**

---

### Task 24: Waitlist — Backend Module

**Files:**
- Create: `apps/api/src/modules/waitlist/` — full module with WebSocket gateway
- Modify: `apps/api/src/app.module.ts`

Key service methods:
- `addToWaitlist(businessId, dto)` — creates entry, calculates position + estimated wait
- `notifyCustomer(entryId)` — sends SMS via NotificationService "Your table is ready!"
- `seatCustomer(entryId)` — marks seated, recalculates positions
- `cancelEntry(entryId)` — marks cancelled, recalculates positions
- `getActiveQueue(businessId)` — all waiting/notified entries ordered by position
- `estimateWaitTime(businessId, partySize)` — avg of last 20 seated entries with similar party size × queue depth factor
- `trackPosition(trackingToken)` — public, returns position + estimated wait

WebSocket gateway: emit `waitlist:updated` event on every status change.

Public endpoint: `GET /api/waitlist/track/:token` (no auth)

**Commit after implementation**

---

### Task 25: Waitlist — Frontend

**Files:**
- Create: `frontend/src/lib/api/waitlist.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/tables/waitlist/+page.svelte`
- Create: `frontend/src/routes/(public)/waitlist/track/[token]/+page.svelte`

Staff page:
- Queue list: cards with name, party size, wait time, position number
- "Add to Waitlist" button → dialog with name, phone, party size
- Action buttons per entry: "Notify" (sends SMS), "Seat" (marks seated), "Cancel", "No Show"
- Live updates via WebSocket

Public tracking page:
- Shows: position in queue, estimated wait time, party size
- Auto-refreshes
- "You're next!" state when position === 1

**Commit after implementation**

---

## P2 — Important for Growth

---

### Task 26: Accounting Integration — Prisma & Backend

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add AccountingExport model
- Create: `apps/api/src/modules/accounting/` — full module with provider interface

**Prisma model:**

```prisma
model AccountingExport {
  id             String    @id @default(uuid())
  restaurantId   String    @map("restaurant_id")
  provider       String    // quickbooks, tally, xero, zoho, generic
  format         String    // csv, iif, xml, json
  startDate      DateTime  @map("start_date") @db.Date
  endDate        DateTime  @map("end_date") @db.Date
  status         String    @default("generating") // generating, ready, downloaded, failed
  fileUrl        String?   @map("file_url")
  recordCount    Int?      @map("record_count")
  error          String?
  createdBy      String    @map("created_by")
  createdAt      DateTime  @default(now()) @map("created_at")

  restaurant Restaurant @relation(fields: [restaurantId], references: [id], onDelete: Cascade)

  @@index([restaurantId, createdAt(sort: Desc)])
  @@map("accounting_exports")
}
```

**Provider interface:**
```typescript
export interface AccountingExportProvider {
  readonly name: string;
  readonly format: string;
  generateExport(data: AccountingData): Promise<Buffer>;
}
```

**AccountingService:** Fetches orders, payments, expenses, refunds for date range → transforms into `AccountingData` → passes to provider → stores buffer (Cloudinary or local) → updates export record.

Providers: QuickBooks (IIF), Tally (XML), Xero (CSV), Zoho (CSV), Generic (CSV)

**Commit after implementation**

---

### Task 27: Accounting Integration — Frontend

**Files:**
- Create: `frontend/src/lib/api/accounting.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/settings/accounting/+page.svelte`

Export wizard page:
1. Select provider (cards with logos: QuickBooks, Tally, Xero, Zoho, Generic CSV)
2. Select date range
3. Preview summary (order count, payment total, expense total)
4. Generate button → loading state → download link
5. Export history table below

**Commit after implementation**

---

### Task 28: Customer Segmentation & Campaigns — Prisma & Backend

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add segment/campaign models
- Create: `apps/api/src/modules/customer/segmentation/` and `campaigns/` subdirectories

**Prisma models:** CustomerSegment, Campaign, CampaignRecipient (as per design doc)

**Segment rules engine:** Builds Prisma `where` clause from JSON rules:
```typescript
function buildSegmentFilter(rules: SegmentRules, businessId: string) {
  const where: any = { restaurantId: businessId };
  if (rules.minOrders) where.orders = { _count: { gte: rules.minOrders } };
  if (rules.minSpend) where.totalSpent = { gte: rules.minSpend };
  if (rules.lastVisitDays) where.lastVisitAt = { gte: subDays(new Date(), rules.lastVisitDays) };
  if (rules.tags?.length) where.tags = { hasSome: rules.tags };
  return where;
}
```

**Campaign send:** Queued via BullMQ. Processor iterates recipients, dispatches via NotificationService (email/SMS based on channel).

**Commit after implementation**

---

### Task 29: Customer Segmentation & Campaigns — Frontend

**Files:**
- Create: `frontend/src/lib/api/segment.ts`, `frontend/src/lib/api/campaign.ts`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/customers/segments/+page.svelte`
- Create: `frontend/src/routes/(protected)/[business]/[slug]/customers/campaigns/+page.svelte`

Segments page:
- List of segments with name, customer count, rules summary
- "Create Segment" → rule builder dialog (field dropdown → operator → value, add more conditions)
- Preview button shows matching customers

Campaigns page:
- List with name, segment, channel, status, sent/opened stats
- "Create Campaign" → select segment → write subject + body → preview → schedule or send now
- Campaign detail: delivery funnel (sent → delivered → opened)

**Commit after implementation**

---

### Task 30: Advanced Loyalty — Backend

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add LoyaltyTier, LoyaltyReferral, LoyaltyPromotion
- Modify: `apps/api/src/modules/loyalty/loyalty.service.ts` — add tier logic, point expiry, referrals
- Modify: `apps/api/src/modules/loyalty/loyalty.controller.ts` — add new endpoints

**Prisma models:** As per design doc.

**Extend LoyaltyAccount:** Add `tierId`, `pointsExpireAt` fields.
**Extend LoyaltyTransaction:** Add `expiresAt`, `expired` fields.

**New service methods:**
- `configureTiers(businessId, tiers[])` — CRUD tier config
- `evaluateTier(accountId)` — check lifetime points against tier thresholds, upgrade/downgrade
- `generateReferralCode(customerId)` — unique referral code
- `processReferral(referralCode, newCustomerId)` — award points to referrer when referee makes first order
- `createPromotion(businessId, dto)` — time-bound bonus/multiplier promo
- `expirePoints()` — `@Cron('0 0 * * *')` — expire transactions past expiresAt
- `evaluateAllTiers()` — `@Cron('0 0 1 * *')` — monthly tier recalculation

**Commit after implementation**

---

### Task 31: Advanced Loyalty — Frontend

**Files:**
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/settings/loyalty/+page.svelte` — add tier config
- Modify: `frontend/src/routes/(protected)/[business]/[slug]/customers/[customerId]/+page.svelte` — add loyalty card
- Create: `frontend/src/lib/components/loyalty/` — TierBadge.svelte, TierProgress.svelte, ReferralCard.svelte

Settings: tier configuration form (name, min points, multiplier, perks, color per tier)
Customer detail: loyalty card showing tier badge, points, progress bar to next tier, point expiry warning, referral code
Promotions: list + create dialog in loyalty settings

**Commit after implementation**

---

### Task 32: Online Ordering Website — Backend

**Files:**
- Modify: `apps/api/prisma/schema.prisma` — add `orderChannel` and delivery fields to Order
- Modify: `apps/api/src/modules/customer-order/` — extend for takeaway/delivery channels

**Prisma changes:** Add to Order model:
```prisma
orderChannel     String?  @map("order_channel")  // dine_in, takeaway, delivery, online
deliveryAddress  String?  @map("delivery_address")
deliveryNotes    String?  @map("delivery_notes")
```

**New endpoints:**
- `GET /api/order-online/:slug/menu` — public, returns menu with categories/items/modifiers
- `GET /api/order-online/:slug/config` — business hours, delivery zones, min order, accepted payment methods
- `POST /api/order-online/:slug/checkout` — creates order with channel=ONLINE, handles delivery address validation

**Commit after implementation**

---

### Task 33: Online Ordering Website — Frontend

**Files:**
- Create: `frontend/src/routes/(order-online)/[slug]/+page.svelte` (and +page.ts)
- Create: `frontend/src/routes/(order-online)/[slug]/+layout.svelte`
- Create: `frontend/src/routes/(order-online)/[slug]/checkout/+page.svelte`

Standalone ordering page:
- Business header with logo, name, description
- Category sidebar/tabs
- Menu item grid with images, prices, "Add" buttons
- Item customization dialog (modifiers, quantity, special instructions)
- Floating cart with item count + total
- Checkout page: takeaway/delivery toggle, delivery address form, payment (Razorpay/Stripe), order confirmation
- Reuses menu data structures and item customization logic from existing QR ordering

**Commit after implementation**

---

## P3 — Nice-to-Have

---

### Task 34: Barcode Scanning

**Backend:** Add `barcode` and `barcodeFormat` fields to `InventoryItem` and `MenuItem`. Add lookup endpoints.

**Frontend:** Create `BarcodeScanner.svelte` component using `BarcodeDetector` API. Integrate into POS (scan to add item), inventory receiving (scan to find item).

**Commit after implementation**

---

### Task 35: Predictive Analytics

**Backend:** Add `SalesForecast` model. Add forecast service with weighted moving average. Cron generates daily forecasts. Endpoints: `/forecast`, `/demand`, `/reorder-suggestions`.

**Frontend:** Forecast overlay chart on analytics dashboard. Demand planning table. Reorder suggestion cards.

**Commit after implementation**

---

### Task 36: Full i18n

**Frontend:** Install `paraglide-sveltekit`. Create `messages/en.json` and `messages/hi.json`. Configure in `svelte.config.js`. Extract strings from new features first, existing pages incrementally.

**Commit after implementation**

---

### Task 37: Custom Report Builder

**Backend:** Add `SavedReport` model. Report builder service translates config → Prisma aggregation queries. Endpoints for query, save, list, run.

**Frontend:** Multi-step builder page: metrics → dimensions → filters → preview table + chart. Save/export.

**Commit after implementation**

---

### Task 38: Customer-Facing Waiting Display

**Backend:** Add `GET /api/display/:slug/queue` — public endpoint returning active orders with token + status.

**Frontend:** New route `(public)/display/[slug]`. Full-screen two-column layout. WebSocket subscription for live updates. Sound chime on "ready".

**Commit after implementation**

---

### Task 39: E-Invoicing Compliance (India)

**Backend:** Add `irn`, `ewayBillNumber`, `einvoiceStatus` to Order model. Create `src/modules/tax/einvoice/` with IRN generator (SHA-256) and NIC API client. E-way bill service for delivery orders above threshold.

**Frontend:** E-invoice badge on order detail. Auto-generate toggle in tax settings. E-way bill button for qualifying orders.

**Commit after implementation**

---

## Execution Order Summary

| Task | Feature | Estimated Effort |
|------|---------|-----------------|
| 1-6 | P0: Notifications (SMS + Push) | Large |
| 7-10 | P0: Stripe + Apple Pay / Google Pay | Large |
| 11-12 | P0: Receipt Delivery | Medium |
| 13 | P0: Print Flow Polish | Small |
| 14-16 | P1: Staff Scheduling | Large |
| 17-19 | P1: Delivery Management | Large |
| 20-22 | P1: Purchase Orders | Medium |
| 23-25 | P1: Waitlist | Medium |
| 26-27 | P2: Accounting Integration | Medium |
| 28-29 | P2: Customer Segmentation | Large |
| 30-31 | P2: Advanced Loyalty | Medium |
| 32-33 | P2: Online Ordering Website | Large |
| 34 | P3: Barcode Scanning | Small |
| 35 | P3: Predictive Analytics | Medium |
| 36 | P3: Full i18n | Medium |
| 37 | P3: Custom Report Builder | Medium |
| 38 | P3: Waiting Display | Small |
| 39 | P3: E-Invoicing | Medium |

**Total: 39 tasks across 16 features.**
