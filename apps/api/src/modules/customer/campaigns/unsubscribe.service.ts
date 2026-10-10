import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CONSENT_NOTICE_VERSION, maskEmailAddress } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  decryptField,
  isCiphertextEnvelope,
} from 'src/lib/crypto/field-encryption';
import {
  hashClientIp,
  userAgentFamily,
  verifyUnsubscribeToken,
} from 'src/lib/customers';
import { CustomerConsentService } from '../customer-consent.service';
import { loadCampaignContext } from './campaign-context';

/**
 * The public unsubscribe link (customers-brief §5.8; BE-CUS-08). Anonymous:
 * the HMAC token is the credential and names only opaque ids. GET reads (mail
 * scanners prefetch links, so it must never act); POST acts, idempotently,
 * and is also the RFC 8058 one-click target. Works whether or not the
 * campaigns feature is on (an unsubscribe is always honoured, D17).
 */
@Injectable()
export class UnsubscribeService {
  private readonly logger = new Logger(UnsubscribeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: CustomerConsentService,
  ) {}

  private invalid(): never {
    throw new NotFoundException({
      code: 'UNSUBSCRIBE_TOKEN_INVALID',
      message: "This link isn't valid.",
    });
  }

  /** The customer a token names, following a merge to the survivor. */
  private async resolve(token: string) {
    const p = verifyUnsubscribeToken(token);
    if (!p || p.channel !== 'email') this.invalid();
    let customer = await this.prisma.customer.findFirst({
      where: { id: p.customerId, restaurantId: p.restaurantId },
      select: {
        id: true,
        status: true,
        email: true,
        mergedIntoId: true,
        erasedAt: true,
      },
    });
    // Follow the merge chain to the live survivor (A → B → C): an old email
    // to A must unsubscribe C, not the dead row B. Bounded against cycles.
    for (
      let hop = 0;
      hop < 5 && customer?.status === 'merged' && customer.mergedIntoId;
      hop++
    ) {
      customer = await this.prisma.customer.findFirst({
        where: { id: customer.mergedIntoId, restaurantId: p.restaurantId },
        select: {
          id: true,
          status: true,
          email: true,
          mergedIntoId: true,
          erasedAt: true,
        },
      });
    }
    if (!customer || customer.status === 'merged') this.invalid();
    const ctx = await loadCampaignContext(this.prisma, p.restaurantId);
    if (!ctx) this.invalid();
    return { p, customer, ctx };
  }

  private maskedEmail(customer: {
    email: string | null;
    erasedAt: Date | null;
  }): string {
    if (customer.erasedAt || !customer.email) return '';
    const email = decryptField(customer.email);
    return email && !isCiphertextEnvelope(email) ? maskEmailAddress(email) : '';
  }

  async view(token: string) {
    const { p, customer, ctx } = await this.resolve(token);
    const consent = await this.prisma.customerConsent.findFirst({
      where: {
        restaurantId: p.restaurantId,
        customerId: customer.id,
        channel: 'email',
        purpose: 'marketing',
      },
      select: { state: true },
    });
    return {
      businessName: ctx.businessName,
      logoUrl: ctx.logoUrl,
      accent: ctx.accent,
      palette: ctx.palette,
      emailMasked: this.maskedEmail(customer),
      state:
        consent?.state === 'granted' && !customer.erasedAt
          ? 'subscribed'
          : 'unsubscribed',
      channel: 'email',
    };
  }

  async unsubscribe(
    token: string,
    context: { ip?: string | null; userAgent?: string | null },
  ) {
    const { p, customer, ctx } = await this.resolve(token);
    const campaignExists = p.campaignId
      ? !!(await this.prisma.campaign.findFirst({
          where: { id: p.campaignId, restaurantId: p.restaurantId },
          select: { id: true },
        }))
      : false;
    const changed = customer.erasedAt
      ? false
      : await this.prisma.$transaction((tx) =>
          this.consents.applyChange(tx, {
            restaurantId: p.restaurantId,
            customerId: customer.id,
            channel: 'email',
            to: 'unsubscribed',
            source: 'unsubscribe_link',
            noticeVersion: CONSENT_NOTICE_VERSION,
            noticeTextHash: null,
            actorUserId: null,
            actorRole: null,
            campaignId: campaignExists ? p.campaignId : null,
            ipHash: hashClientIp(context.ip),
            userAgentFamily: userAgentFamily(context.userAgent),
          }),
        );
    if (changed)
      this.logger.log(`Customer ${customer.id} unsubscribed via link`);
    return {
      businessName: ctx.businessName,
      emailMasked: this.maskedEmail(customer),
      state: 'unsubscribed',
      alreadyUnsubscribed: !changed,
    };
  }
}
