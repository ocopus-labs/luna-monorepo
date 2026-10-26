import {
  Controller,
  Post,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  UnauthorizedException,
  Req,
  Res,
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipIpThrottle } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import { Request, Response } from 'express';
import { DodoService } from './dodo.service';
import {
  BillingWebhookService,
  type DodoEventPayload,
} from '../billing-webhook.service';

/**
 * `POST /webhook/dodo` (platform-admin brief §5).
 *
 * 1. Verify: SDK `webhooks.unwrap` (Standard Webhooks HMAC, ±5 min, raw
 *    body), fail closed — unchanged.
 * 2. Claim atomically. Already processed/ignored/stale/needs_attention → 200;
 *    another worker has it in flight → **409** so Dodo retries later.
 * 3. Process: 200 with the outcome, or **500** on a transient error so Dodo's
 *    retry schedule (and our retry job) runs the handler again. Permanent
 *    problems are parked as `needs_attention` and acknowledged.
 */
@Controller('webhook')
@AllowAnonymous()
@SkipIpThrottle()
export class DodoWebhookController {
  private readonly logger = new Logger(DodoWebhookController.name);

  constructor(
    private dodoService: DodoService,
    private webhooks: BillingWebhookService,
  ) {}

  @Post('dodo')
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Headers('webhook-id') webhookId: string,
    @Headers('webhook-signature') signature: string,
    @Headers('webhook-timestamp') timestamp: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawBody = (req as unknown as { rawBody?: string }).rawBody;
    if (!rawBody) {
      this.logger.error(
        'Raw body not available - middleware may not be configured correctly',
      );
      throw new UnauthorizedException('Unable to verify webhook signature');
    }

    let payload: DodoEventPayload;
    try {
      payload = this.dodoService.verifyAndUnwrapWebhook(rawBody, {
        webhookId,
        webhookSignature: signature,
        webhookTimestamp: timestamp,
      }) as DodoEventPayload;
    } catch (error) {
      this.logger.warn(
        `Invalid webhook signature: ${error instanceof Error ? error.message : error}`,
      );
      throw new UnauthorizedException('Invalid webhook signature');
    }
    if (!webhookId || !payload?.type) {
      throw new UnauthorizedException('Invalid webhook');
    }

    const claim = await this.webhooks.claim(webhookId, payload);
    if (claim.kind === 'done') {
      return res.json({ received: true, status: claim.status });
    }
    if (claim.kind === 'in_flight') {
      return res
        .status(HttpStatus.CONFLICT)
        .json({ received: true, status: 'in_flight' });
    }

    try {
      const status = await this.webhooks.process(claim.id);
      if (status === 'processing') {
        // Another worker took the claim over; it applies the event.
        return res
          .status(HttpStatus.CONFLICT)
          .json({ received: true, status: 'in_flight' });
      }
      this.logger.log(`Dodo webhook ${payload.type}: ${status}`);
      return res.json({ received: true, status });
    } catch (error) {
      this.logger.error(
        `Dodo webhook ${payload.type} failed, asking for a retry: ${error instanceof Error ? error.message : error}`,
      );
      return res
        .status(HttpStatus.INTERNAL_SERVER_ERROR)
        .json({ received: true, error: 'Temporary failure, please retry' });
    }
  }
}
