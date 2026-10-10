import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import {
  CONSENT_CHANNELS_ACCEPTED,
  CONSENT_NOTICE_VERSION,
  consentNoticeText,
  consentTransitionError,
  mostRestrictiveConsent,
  type ConsentChannel,
  type ConsentSource,
  type ConsentState,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { RecordCustomerConsentDto } from './dto';
import type { CustomerViewer } from './customer-view';

type Tx = Prisma.TransactionClient;

const PURPOSE = 'marketing';

/** SHA-256 of the exact notice text, stored on every event (DPDP §6(10)). */
export function noticeHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface ConsentChange {
  restaurantId: string;
  customerId: string;
  channel: ConsentChannel;
  to: ConsentState;
  source: ConsentSource;
  noticeVersion: string;
  noticeTextHash: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  campaignId?: string | null;
  ipHash?: string | null;
  userAgentFamily?: string | null;
}

/**
 * Marketing consent per customer × channel × purpose (customers-brief §6.2-6.3,
 * §10; BE-CUS-06). `customer_consents` holds the current state; every change
 * appends a `customer_consent_events` row with the notice version and hash, the
 * source and the actor, which is the business's proof. No row = no consent;
 * legacy customers have none (D4).
 */
@Injectable()
export class CustomerConsentService {
  constructor(private readonly prisma: PrismaService) {}

  /** The notice a manager shows before recording consent, for this business. */
  async notice(restaurantId: string) {
    const biz = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { name: true },
    });
    const text = consentNoticeText(biz?.name ?? 'This business');
    return { version: CONSENT_NOTICE_VERSION, text };
  }

  /**
   * Apply one change inside the caller's transaction: upsert the state row and
   * append an event. A change to the current state is a no-op (no event).
   * Returns whether anything changed.
   */
  async applyChange(tx: Tx, change: ConsentChange): Promise<boolean> {
    const current = await tx.customerConsent.findUnique({
      where: {
        restaurantId_customerId_channel_purpose: {
          restaurantId: change.restaurantId,
          customerId: change.customerId,
          channel: change.channel,
          purpose: PURPOSE,
        },
      },
    });
    const from = (current?.state as ConsentState | undefined) ?? null;
    if (from === change.to) return false;
    // Withdrawing what was never given changes nothing — except the
    // customer's own unsubscribe, which is recorded so a later grant needs a
    // fresh attestation (the stricter state is the safer one).
    if (from === null && change.to !== 'granted' && change.source !== 'unsubscribe_link') {
      return false;
    }
    const refused = consentTransitionError(from, change.to, change.source);
    if (refused) {
      throw new UnprocessableEntityException({
        code: refused,
        message:
          'This customer unsubscribed. Only a fresh agreement recorded by staff can subscribe them again.',
      });
    }

    await tx.customerConsent.upsert({
      where: {
        restaurantId_customerId_channel_purpose: {
          restaurantId: change.restaurantId,
          customerId: change.customerId,
          channel: change.channel,
          purpose: PURPOSE,
        },
      },
      create: {
        restaurantId: change.restaurantId,
        customerId: change.customerId,
        channel: change.channel,
        purpose: PURPOSE,
        state: change.to,
        source: change.source,
        noticeVersion: change.noticeVersion,
        updatedBy: change.actorUserId,
      },
      update: {
        state: change.to,
        source: change.source,
        noticeVersion: change.noticeVersion,
        updatedBy: change.actorUserId,
      },
    });
    await tx.customerConsentEvent.create({
      data: {
        restaurantId: change.restaurantId,
        customerId: change.customerId,
        channel: change.channel,
        purpose: PURPOSE,
        fromState: from,
        toState: change.to,
        source: change.source,
        noticeVersion: change.noticeVersion,
        noticeTextHash: change.noticeTextHash,
        actorUserId: change.actorUserId,
        actorRole: change.actorRole,
        campaignId: change.campaignId ?? null,
        ipHash: change.ipHash ?? null,
        userAgentFamily: change.userAgentFamily ?? null,
      },
    });
    return true;
  }

  /** The staff grant/withdraw path (`POST …/customers/:id/consents`, M+). */
  async record(
    restaurantId: string,
    customerId: string,
    dto: RecordCustomerConsentDto,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    if (!(CONSENT_CHANNELS_ACCEPTED as readonly string[]).includes(dto.channel)) {
      throw new UnprocessableEntityException({
        code: 'CONSENT_CHANNEL_UNAVAILABLE',
        message: 'Only email marketing consent is collected for now.',
      });
    }
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId },
      select: { id: true, status: true, emailIndex: true, email: true },
    });
    if (!customer || customer.status === 'merged') {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer not found',
      });
    }
    if (customer.status === 'erased') {
      throw new UnprocessableEntityException({
        code: 'CUSTOMER_ERASED',
        message: 'This customer was erased.',
      });
    }
    if (dto.state === 'granted') {
      if (dto.attestation !== true) {
        throw new UnprocessableEntityException({
          code: 'CONSENT_ATTESTATION_REQUIRED',
          message: 'Confirm the customer agreed to the notice.',
        });
      }
      if (!customer.email) {
        throw new UnprocessableEntityException({
          code: 'CONSENT_EMAIL_REQUIRED',
          message: 'Add an email address before recording email consent.',
        });
      }
    }
    const notice = await this.notice(restaurantId);
    const source: ConsentSource = dto.source ?? 'staff_in_person';

    const changed = await this.prisma.$transaction(async (tx) => {
      const did = await this.applyChange(tx, {
        restaurantId,
        customerId,
        channel: dto.channel,
        to: dto.state,
        source,
        noticeVersion: notice.version,
        noticeTextHash: dto.state === 'granted' ? noticeHash(notice.text) : null,
        actorUserId: viewer.userId,
        actorRole: viewer.role,
      });
      if (did) {
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId: viewer.userId,
            action: dto.state === 'granted' ? 'customer.consent_grant' : 'customer.consent_withdraw',
            resource: 'customer',
            resourceId: customerId,
            // State and channel only; no contact details.
            details: { channel: dto.channel, state: dto.state, source } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });
      }
      return did;
    });
    return { changed, ...(await this.list(restaurantId, customerId)) };
  }

  /**
   * Current state per channel and the full history, PII-free: actor names are
   * staff names (not customer data), and events carry no contact details.
   */
  async list(restaurantId: string, customerId: string) {
    const [consents, events] = await Promise.all([
      this.prisma.customerConsent.findMany({
        where: { restaurantId, customerId },
        orderBy: { channel: 'asc' },
      }),
      this.prisma.customerConsentEvent.findMany({
        where: { restaurantId, customerId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    const actorIds = [
      ...new Set(
        [...consents.map((c) => c.updatedBy), ...events.map((e) => e.actorUserId)].filter(
          (v): v is string => !!v,
        ),
      ),
    ];
    const actors = actorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = new Map(actors.map((a) => [a.id, a.name]));
    return {
      consents: consents.map((c) => ({
        channel: c.channel,
        purpose: c.purpose,
        state: c.state,
        source: c.source,
        noticeVersion: c.noticeVersion,
        updatedAt: c.updatedAt,
        updatedByName: c.updatedBy ? (nameOf.get(c.updatedBy) ?? null) : null,
      })),
      events: events.map((e) => ({
        id: e.id,
        channel: e.channel,
        fromState: e.fromState,
        toState: e.toState,
        source: e.source,
        noticeVersion: e.noticeVersion,
        actorName: e.actorUserId ? (nameOf.get(e.actorUserId) ?? null) : null,
        actorRole: e.actorRole,
        createdAt: e.createdAt,
      })),
    };
  }

  /**
   * For PRD 06 (online checkout): record a grant the customer gave by ticking
   * the unbundled checkout box. Same model, source `online_checkout`.
   */
  async grantFromCheckout(
    tx: Tx,
    args: {
      restaurantId: string;
      customerId: string;
      noticeText: string;
      ipHash?: string | null;
      userAgentFamily?: string | null;
    },
  ): Promise<boolean> {
    return this.applyChange(tx, {
      restaurantId: args.restaurantId,
      customerId: args.customerId,
      channel: 'email',
      to: 'granted',
      source: 'online_checkout',
      noticeVersion: CONSENT_NOTICE_VERSION,
      noticeTextHash: noticeHash(args.noticeText),
      actorUserId: null,
      actorRole: null,
      ipHash: args.ipHash ?? null,
      userAgentFamily: args.userAgentFamily ?? null,
    });
  }

  /** Erase: every granted channel → withdrawn (source `erasure`); events kept. */
  async withdrawAllForErase(
    tx: Tx,
    restaurantId: string,
    customerId: string,
    actor: CustomerViewer,
  ): Promise<number> {
    const rows = await tx.customerConsent.findMany({
      where: { restaurantId, customerId, state: 'granted' },
    });
    for (const r of rows) {
      await this.applyChange(tx, {
        restaurantId,
        customerId,
        channel: r.channel as ConsentChannel,
        to: 'withdrawn',
        source: 'erasure',
        noticeVersion: r.noticeVersion,
        noticeTextHash: null,
        actorUserId: actor.userId,
        actorRole: actor.role,
      });
    }
    return rows.length;
  }

  /**
   * Merge: per channel, the survivor ends with the MOST restrictive of the two
   * states (an unsubscribe beats a grant, D16), recorded as a `merge` event.
   * The duplicate's own rows stay with the (anonymised) duplicate.
   */
  async mergeInto(
    tx: Tx,
    restaurantId: string,
    survivorId: string,
    duplicateId: string,
    actor: CustomerViewer,
  ): Promise<Array<{ channel: string; state: ConsentState | null }>> {
    const [s, d] = await Promise.all([
      tx.customerConsent.findMany({ where: { restaurantId, customerId: survivorId } }),
      tx.customerConsent.findMany({ where: { restaurantId, customerId: duplicateId } }),
    ]);
    const channels = new Set([...s, ...d].map((r) => r.channel));
    const out: Array<{ channel: string; state: ConsentState | null }> = [];
    for (const channel of channels) {
      const sv = s.find((r) => r.channel === channel);
      const dv = d.find((r) => r.channel === channel);
      const result = mergedConsentState(
        (sv?.state as ConsentState | undefined) ?? null,
        (dv?.state as ConsentState | undefined) ?? null,
      );
      out.push({ channel, state: result });
      const survivorState = (sv?.state as ConsentState | undefined) ?? null;
      if (result && result !== survivorState) {
        await tx.customerConsent.upsert({
          where: {
            restaurantId_customerId_channel_purpose: {
              restaurantId,
              customerId: survivorId,
              channel,
              purpose: PURPOSE,
            },
          },
          create: {
            restaurantId,
            customerId: survivorId,
            channel,
            purpose: PURPOSE,
            state: result,
            source: 'merge',
            noticeVersion: (dv ?? sv)!.noticeVersion,
            updatedBy: actor.userId,
          },
          update: { state: result, source: 'merge', updatedBy: actor.userId },
        });
        await tx.customerConsentEvent.create({
          data: {
            restaurantId,
            customerId: survivorId,
            channel,
            purpose: PURPOSE,
            fromState: survivorState,
            toState: result,
            source: 'merge',
            noticeVersion: (dv ?? sv)!.noticeVersion,
            actorUserId: actor.userId,
            actorRole: actor.role,
          },
        });
      }
    }
    return out;
  }
}

/**
 * The survivor's state after a merge. Both sides have a row → the most
 * restrictive (unsubscribed > withdrawn > granted). Only one side has a row →
 * that row stands: "no row" means nobody asked, which restricts nothing, and a
 * grant on the duplicate is the same person's recorded agreement (its event
 * stays on the duplicate's history as proof). Default — confirm.
 */
export function mergedConsentState(
  survivor: ConsentState | null,
  duplicate: ConsentState | null,
): ConsentState | null {
  if (survivor === null) return duplicate;
  if (duplicate === null) return survivor;
  return mostRestrictiveConsent(survivor, duplicate);
}
