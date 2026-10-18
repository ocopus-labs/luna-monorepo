import {
  BadRequestException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DSR_KIND_LABELS,
  PRIVACY_CODE_MAX_ATTEMPTS,
  PRIVACY_CODE_MINUTES,
  dsrDueAt,
  type DsrKind,
} from '@ocopus/domain';
import {
  createHash,
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'crypto';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { deriveSubkey, sealText, openText } from 'src/lib/crypto';
import { openDsr } from 'src/lib/privacy';
import { TenantContext } from 'src/lib/tenant';
import { MailService } from 'src/modules/mail';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type {
  CreatePrivacyRequestDto,
  PrivacyRequestSubmittedDto,
  PrivacyRequestVerifiedDto,
} from './dto/privacy-request.dto';
import { grievanceOfficerEmail } from './privacy-config';
import { PrivacyRequestService } from './privacy-request.service';

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Requests one address may start in a day (verified or not). */
export const PRIVACY_REQUESTS_PER_EMAIL_PER_DAY = 3;

const normalizeEmail = (e: string) => e.trim().toLowerCase();

/**
 * The public privacy request form (compliance PR-4): `POST /privacy/requests`
 * for people without an account (a restaurant's guest, a former employee,
 * anyone). The address is verified with a one-time code before anything is
 * routed: the clock starts then. A request naming a restaurant goes to that
 * restaurant's owners (it holds the data, Luna is its processor); anything
 * else goes to Luna's Grievance Officer.
 *
 * Abuse limits: the route's IP throttle, {@link PRIVACY_REQUESTS_PER_EMAIL_PER_DAY}
 * per address, a honeypot field, and {@link PRIVACY_CODE_MAX_ATTEMPTS} tries
 * per code within {@link PRIVACY_CODE_MINUTES} minutes. What the person typed
 * is sealed at rest; logs carry the reference only.
 */
@Injectable()
export class PrivacyIntakeService {
  private readonly logger = new Logger(PrivacyIntakeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
    private readonly requests: PrivacyRequestService,
  ) {}

  async submit(
    dto: CreatePrivacyRequestDto,
    now: Date = new Date(),
  ): Promise<PrivacyRequestSubmittedDto> {
    const codeExpiresAt = new Date(
      now.getTime() + PRIVACY_CODE_MINUTES * MINUTE,
    );
    // A bot filled the hidden field: answer like a success, store nothing.
    if (dto.website && dto.website.trim()) {
      return { requestId: randomUUID(), codeExpiresAt };
    }
    const email = normalizeEmail(dto.email);
    const emailIndex = this.emailIndex(email);
    const recent = await this.prisma.privacyRequestIntake.count({
      where: {
        emailIndex,
        createdAt: { gte: new Date(now.getTime() - DAY) },
      },
    });
    if (recent >= PRIVACY_REQUESTS_PER_EMAIL_PER_DAY) {
      throw new HttpException(
        {
          code: 'PRIVACY_REQUEST_LIMIT',
          message:
            'You have sent several requests today. Check your email for the codes, or try again tomorrow.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const request = await this.prisma.$transaction(async (tx) => {
      const r = await openDsr(
        tx,
        {
          subjectKind: 'unknown',
          kind: dto.kind,
          channel: 'web_form',
          regime: dto.inEuOrUk ? 'gdpr' : 'dpdp',
          status: 'pending_verification',
        },
        now,
      );
      await tx.privacyRequestIntake.create({
        data: {
          requestId: r.id,
          emailEnc: sealText(email),
          emailIndex,
          nameEnc: dto.name ? sealText(dto.name) : null,
          messageEnc: sealText(dto.message),
          restaurantHintEnc: dto.restaurant ? sealText(dto.restaurant) : null,
          codeHash: this.codeHash(r.id, code),
          codeExpiresAt,
        },
      });
      return r;
    });

    await this.mail.sendBillingNotice(email, {
      subject: 'Confirm your privacy request',
      preheader: `Enter ${code} to send your privacy request.`,
      heading: 'Confirm your privacy request',
      paragraphs: [
        `Enter this code on the request form to confirm it's your address: ${code}`,
        `It works for ${PRIVACY_CODE_MINUTES} minutes. Until you enter it, nobody sees your request.`,
        "If you didn't ask for this, ignore this email: nothing will happen.",
      ],
      actions: [],
    });
    this.logger.log(
      `Privacy request ${request.reference} awaiting email check`,
    );
    return { requestId: request.id, codeExpiresAt };
  }

  /**
   * Check the code. Right: the request opens (clock starts), is routed to
   * the restaurant it names or to the Grievance Officer, and the person gets
   * a receipt with the reference and the date we will answer by. Wrong:
   * 400 with the tries left; expired or out of tries: 410.
   */
  async verify(
    requestId: string,
    code: string,
    now: Date = new Date(),
  ): Promise<PrivacyRequestVerifiedDto> {
    const intake = await this.prisma.privacyRequestIntake.findUnique({
      where: { requestId },
      include: { request: true },
    });
    if (!intake || intake.request.status !== 'pending_verification') {
      throw new NotFoundException({
        code: 'PRIVACY_REQUEST_NOT_FOUND',
        message: 'No request waiting for a code. Send the form again.',
      });
    }
    if (
      !intake.codeHash ||
      !intake.codeExpiresAt ||
      intake.codeExpiresAt.getTime() <= now.getTime() ||
      intake.attempts >= PRIVACY_CODE_MAX_ATTEMPTS
    ) {
      throw new GoneException({
        code: 'PRIVACY_CODE_EXPIRED',
        message: 'This code has expired. Send the form again for a new one.',
      });
    }
    // Claim a try before comparing, atomically: parallel guesses can't all
    // pass the attempts check.
    const claimed = await this.prisma.privacyRequestIntake.updateMany({
      where: {
        requestId,
        attempts: { lt: PRIVACY_CODE_MAX_ATTEMPTS },
        codeExpiresAt: { gt: now },
        codeHash: { not: null },
      },
      data: { attempts: { increment: 1 } },
    });
    if (claimed.count === 0) {
      throw new GoneException({
        code: 'PRIVACY_CODE_EXPIRED',
        message: 'This code has expired. Send the form again for a new one.',
      });
    }
    const given = Buffer.from(this.codeHash(requestId, code), 'hex');
    const stored = Buffer.from(intake.codeHash, 'hex');
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
      const left = Math.max(
        0,
        PRIVACY_CODE_MAX_ATTEMPTS - (intake.attempts + 1),
      );
      throw new BadRequestException({
        code: 'PRIVACY_CODE_INVALID',
        message:
          left > 0
            ? `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.`
            : 'That code isn’t right, and there are no tries left. Send the form again.',
        details: { attemptsLeft: left },
      });
    }

    const hint = openText(intake.restaurantHintEnc);
    const restaurant = hint ? await this.findRestaurant(hint) : null;
    const dueAt = dsrDueAt(now, intake.request.regime);
    const request = await this.prisma.$transaction(async (tx) => {
      await tx.privacyRequestIntake.update({
        where: { requestId },
        data: { verifiedAt: now, codeHash: null, codeExpiresAt: null },
      });
      return tx.dataSubjectRequest.update({
        where: { id: requestId },
        data: {
          status: 'open',
          receivedAt: now,
          dueAt,
          ...(restaurant
            ? { restaurantId: restaurant.id, subjectKind: 'guest' }
            : {}),
        },
      });
    });

    const email = openText(intake.emailEnc);
    await this.route(request.reference, request.kind, dueAt, restaurant);
    if (email) {
      await this.receipt(
        email,
        request.reference,
        dueAt,
        restaurant?.name ?? null,
      );
    }
    this.logger.log(
      `Privacy request ${request.reference} verified, routed to ${restaurant ? 'a restaurant' : 'the grievance officer'}`,
    );
    return {
      reference: request.reference,
      dueAt,
      routedTo: restaurant ? 'restaurant' : 'luna',
      restaurantName: restaurant?.name ?? null,
    };
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  /**
   * The restaurant a person named: its link slug exactly, else exactly one
   * live business with that name. Ambiguous or unknown → Luna handles it
   * (and passes it on).
   */
  private async findRestaurant(
    hint: string,
  ): Promise<{ id: string; name: string } | null> {
    const value = hint.trim();
    if (!value) return null;
    return TenantContext.runCrossTenant(async () => {
      const slug = value.toLowerCase().replace(/^.*\/(order|t|privacy)\//, '');
      const bySlug = await this.prisma.restaurant.findFirst({
        where: { slug, status: { not: 'deleted' } },
        select: { id: true, name: true },
      });
      if (bySlug) return bySlug;
      const byName = await this.prisma.restaurant.findMany({
        where: {
          name: { equals: value, mode: 'insensitive' },
          status: { not: 'deleted' },
        },
        select: { id: true, name: true },
        take: 2,
      });
      return byName.length === 1 ? byName[0] : null;
    });
  }

  private async route(
    reference: string,
    kind: string,
    dueAt: Date,
    restaurant: { id: string; name: string } | null,
  ): Promise<void> {
    const label = (DSR_KIND_LABELS[kind as DsrKind] ?? kind).toLowerCase();
    const due = dueAt.toISOString().slice(0, 10);
    if (restaurant) {
      const owners = await this.requests.ownerEmails(restaurant.id);
      const url = await this.requests.ownerUrl(restaurant.id, reference);
      for (const to of owners) {
        await this.mail.sendBillingNotice(to, {
          subject: `A guest's privacy request: ${reference}`,
          preheader: `Answer by ${due}.`,
          heading: 'A guest has made a privacy request',
          paragraphs: [
            `Someone has asked ${restaurant.name} for a ${label} about the data you hold on them (reference ${reference}). They confirmed their email address.`,
            `Your business decides and replies: the law gives you until ${due}. Their details and message are on the request; you can export or erase their record from Customers.`,
            'Luna processes this data for you and can help. Reply to this email if you need us.',
          ],
          actions: [{ label: 'Open the request', url }],
        });
      }
      if (owners.length > 0) return;
      // No owner to tell: Luna's grievance officer picks it up.
    }
    await this.mail.sendBillingNotice(grievanceOfficerEmail(this.config), {
      subject: `Privacy request ${reference}`,
      preheader: `Answer by ${due}.`,
      heading: 'A new privacy request',
      paragraphs: [
        `A ${label} request came in through the public form (reference ${reference}). The address is verified.`,
        restaurant
          ? `It names ${restaurant.name}, which has no owner we can email: pass it on and help it answer.`
          : 'It names no restaurant we could match: answer it, or find the restaurant and pass it on.',
        `It is due on ${due}.`,
      ],
      actions: [
        {
          label: 'Open the request',
          url: `${primaryFrontendUrl()}/admin/privacy-requests?q=${encodeURIComponent(reference)}`,
        },
      ],
    });
  }

  private async receipt(
    email: string,
    reference: string,
    dueAt: Date,
    restaurantName: string | null,
  ): Promise<void> {
    const due = dueAt.toISOString().slice(0, 10);
    await this.mail.sendBillingNotice(email, {
      subject: `We have your privacy request (${reference})`,
      preheader: `We will answer by ${due}.`,
      heading: 'We have your request',
      paragraphs: [
        `Your reference is ${reference}. Quote it if you write to us.`,
        restaurantName
          ? `We have passed it to ${restaurantName}, which holds your details and will answer you by ${due}. Luna runs their software and will help them.`
          : `Our Grievance Officer will answer you by ${due}.`,
        `If you are not satisfied with the answer, you can complain to the Data Protection Board of India. Write to ${grievanceOfficerEmail(this.config)} first.`,
      ],
      actions: [],
    });
  }

  /**
   * A keyed index of the address for the per-address limit, under its own
   * subkey so it can't be joined with `customers.email_index`. Dev without
   * keys falls back to a plain hash; production refuses to.
   */
  private emailIndex(email: string): string {
    try {
      return createHmac('sha256', deriveSubkey('privacy-intake-email'))
        .update(email)
        .digest('hex');
    } catch (err) {
      if (process.env.NODE_ENV === 'production') throw err;
      return createHash('sha256')
        .update(`privacy-intake:${email}`)
        .digest('hex');
    }
  }

  private codeHash(requestId: string, code: string): string {
    let key: Buffer | string;
    try {
      key = deriveSubkey('privacy-request-code');
    } catch {
      // Dev without FIELD_ENCRYPTION_KEY.
      key = 'privacy-request-code-dev';
    }
    return createHmac('sha256', key)
      .update(`${requestId}:${code}`)
      .digest('hex');
  }
}
