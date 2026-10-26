import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Logger,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';
import { SkipIpThrottle } from 'src/lib/common/decorators/skip-ip-throttle.decorator';
import type { Request } from 'express';
import {
  metaChallengeResponse,
  parseMetaWebhook,
  readWhatsappConfig,
  verifyMetaSignature,
} from 'src/lib/whatsapp';
import { WhatsappWebhookService } from './whatsapp-webhook.service';

/**
 * `GET|POST /webhook/whatsapp` (WA-04), outside the `api/v1` prefix.
 *
 * - **GET**: Meta's subscribe handshake. `hub.verify_token` must equal
 *   `WHATSAPP_VERIFY_TOKEN` (timing-safe); the challenge is echoed as text.
 * - **POST**: `X-Hub-Signature-256` is the HMAC-SHA256 of the raw body under
 *   `WHATSAPP_APP_SECRET` (raw body captured in `main.ts`). Fails closed: no
 *   secret or a bad signature is 401. Events are stored once and processed
 *   inline (a few small updates), and Meta always gets a 200 for a signed
 *   request, so it never disables the subscription over our own error; only
 *   a database failure while storing is a 500 (Meta retries).
 */
@Controller('webhook/whatsapp')
@AllowAnonymous()
@SkipIpThrottle()
export class WhatsappWebhookController {
  private readonly logger = new Logger(WhatsappWebhookController.name);

  constructor(private readonly webhooks: WhatsappWebhookService) {}

  @Get()
  @Header('Content-Type', 'text/plain; charset=utf-8')
  challenge(@Query() query: Record<string, unknown>): string {
    const answer = metaChallengeResponse(
      query,
      readWhatsappConfig().verifyToken,
    );
    if (answer === null) throw new ForbiddenException('Verification failed');
    return answer;
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  async receive(
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Req() req: Request,
  ): Promise<{ received: true; processed: number; duplicates: number }> {
    const rawBody = (req as unknown as { rawBody?: string }).rawBody;
    if (
      !verifyMetaSignature(rawBody, signature, readWhatsappConfig().appSecret)
    ) {
      this.logger.warn('WhatsApp webhook: signature rejected');
      throw new UnauthorizedException('Invalid webhook signature');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Body is not JSON');
    }
    const events = parseMetaWebhook(payload);
    try {
      const r = await this.webhooks.handle(events);
      return { received: true, ...r };
    } catch (err) {
      this.logger.error(
        `WhatsApp webhook not stored: ${err instanceof Error ? err.message.split('\n')[0] : 'unknown'}`,
      );
      throw new InternalServerErrorException('Temporary failure, please retry');
    }
  }
}
