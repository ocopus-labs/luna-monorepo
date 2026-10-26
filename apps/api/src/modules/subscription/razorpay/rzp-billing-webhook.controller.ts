import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipIpThrottle } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import type { Request } from 'express';
import { verifyRzpWebhookSignature } from 'src/lib/billing';
import {
  RzpBillingWebhookService,
  type RzpEventPayload,
} from './rzp-billing-webhook.service';
import { rzpWebhookSecrets } from './rzp-webhook-secrets';

/** Razorpay's event ids (`evt_…`); a sane bound on what we store. */
const EVENT_ID = /^[A-Za-z0-9_:-]{4,128}$/;

/**
 * `POST /webhook/rzp-billing` (billing-razorpay brief §6.1–6.2, BE-RZP-08):
 * platform billing on ocopus's own Razorpay account. Not the tenants'
 * `/webhook/razorpay` (whose `:businessId` route would swallow a sibling
 * path), and outside the `api/v1` prefix.
 *
 * Razorpay disables a webhook that fails for 24 h and wants a 2xx within
 * 5 s, so this only verifies, stores and acknowledges:
 * 1. **Verify** the HMAC-SHA256 of the raw body (current secret, then the
 *    previous one during a rotation), timing-safe. Fail → 401. No event id
 *    → 400.
 * 2. **Store** once per `(provider, event_id)`.
 * 3. **200** for a new or a duplicate event. Processing errors never reach
 *    Razorpay as a non-2xx; only a database failure while storing is 500.
 * 4. Process after the response; the retry job catches anything left.
 */
@Controller('webhook')
@AllowAnonymous()
@SkipIpThrottle()
export class RzpBillingWebhookController {
  private readonly logger = new Logger(RzpBillingWebhookController.name);

  constructor(private readonly webhooks: RzpBillingWebhookService) {}

  @Post('rzp-billing')
  @HttpCode(HttpStatus.OK)
  async handle(
    @Headers('x-razorpay-signature') signature: string | undefined,
    @Headers('x-razorpay-event-id') eventId: string | undefined,
    @Req() req: Request,
  ): Promise<{ received: true; duplicate: boolean }> {
    const rawBody = (req as unknown as { rawBody?: string }).rawBody;
    const secrets = rzpWebhookSecrets();
    const verified = verifyRzpWebhookSignature(rawBody, signature, secrets);
    if (!verified) {
      // Fails closed: no secret configured, no raw body, or a bad signature.
      this.logger.warn('Razorpay billing webhook: signature rejected');
      throw new UnauthorizedException('Invalid webhook signature');
    }
    if (!eventId || !EVENT_ID.test(eventId)) {
      throw new BadRequestException('Missing x-razorpay-event-id');
    }
    let payload: RzpEventPayload;
    try {
      payload = JSON.parse(rawBody) as RzpEventPayload;
    } catch {
      throw new BadRequestException('Body is not JSON');
    }
    if (!payload || typeof payload.event !== 'string' || !payload.payload) {
      throw new BadRequestException('Not a Razorpay event');
    }
    if (verified === 'previous') {
      this.logger.log(
        'Razorpay billing webhook signed with the previous secret',
      );
    }

    let stored: { id: string; duplicate: boolean };
    try {
      stored = await this.webhooks.store(eventId, payload);
    } catch (err) {
      this.logger.error(
        `Razorpay billing webhook not stored: ${err instanceof Error ? err.message.split('\n')[0] : err}`,
      );
      throw new InternalServerErrorException('Temporary failure, please retry');
    }
    if (!stored.duplicate) this.webhooks.processSoon(stored.id);
    return { received: true, duplicate: stored.duplicate };
  }
}
