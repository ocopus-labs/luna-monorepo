import { Injectable, NotFoundException } from '@nestjs/common';
import {
  addDaysToDate,
  effectiveEstimateStatus,
  ESTIMATE_LINK_GRACE_DAYS,
  estimateShareText,
  registeredGstinOf,
} from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { guestEstimateUrl } from 'src/lib/common/utils/frontend-url.util';
import { storeTimeZone } from 'src/lib/common/utils/store-hours.util';
import { openText } from 'src/lib/crypto';
import {
  hashStatementToken,
  newStatementToken,
  STATEMENT_TOKEN_PATTERN,
} from 'src/lib/receivables';
import { PrismaService } from 'src/modules/prisma';
import {
  addressLinesOf,
  printedDate,
  statementMoney,
} from 'src/modules/purchase-order';
import type {
  EstimateShareResponseDto,
  PublicEstimateDto,
} from './dto/estimate.dto';
import { estimatePdfDoc } from './estimate-pdf';
import {
  dateKey,
  dateValue,
  ESTIMATE_SELECT,
  pricingOf,
  type BusinessKey,
  type EstimateActor,
  type EstimateKey,
  type EstimateRow,
  type ShareToken,
} from './estimate-present';
import { EstimateService, statusInvalid } from './estimate.service';

const BLOCKED_BUSINESS = ['deleted', 'suspended'];

/** One answer for every miss, so a link can't be probed. */
const linkNotFound = () =>
  new NotFoundException({
    code: 'ESTIMATE_LINK_NOT_FOUND',
    message:
      'This estimate link has expired or is no longer valid. Ask the shop for a new one.',
  });

/** The share link's expiry: the end of the last valid day plus the grace. */
export function shareExpiry(validUntil: string): Date {
  return dateValue(addDaysToDate(validUntil, ESTIMATE_LINK_GRACE_DAYS + 1));
}

const BUSINESS_PRINT_SELECT = {
  name: true,
  logo: true,
  address: true,
  settings: true,
  status: true,
  timezone: true,
  enabledFeatures: true,
} as const;

type PrintBusiness = {
  name: string;
  logo: string | null;
  address: unknown;
  settings: unknown;
  status: string;
  timezone: string | null;
  enabledFeatures: string[];
};

/** A link answers until it expires; a declined estimate's never (the same 404). */
function linkLive(
  row: Pick<EstimateRow, 'shareExpiresAt' | 'status'>,
  now: Date,
): boolean {
  if (row.status === 'declined') return false;
  return !!row.shareExpiresAt && row.shareExpiresAt > now;
}

/** A business shows its estimate links while live and with Estimates on. */
function showsLinks(b: PrintBusiness): boolean {
  if (BLOCKED_BUSINESS.includes(b.status)) return false;
  return b.enabledFeatures.includes('estimates');
}

function partyOf(b: PrintBusiness) {
  const gstin = registeredGstinOf(b.settings);
  return {
    name: b.name,
    addressLines: addressLinesOf(b.address),
    gstin,
    stateCode: gstin ? gstin.slice(0, 2) : null,
  };
}

/**
 * RX-70: an estimate leaves the shop as a PDF (staff download) or a public
 * link (`/e/<token>` on the guest host): a bearer token of 32 random bytes,
 * stored as its SHA-256 only, open until 30 days after the validity date,
 * replaced by the next share and gone with the estimate. The public page
 * shows the business, the estimate and the customer's name, never contact
 * details. Sharing a draft marks it sent.
 */
@Injectable()
export class EstimateShareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly estimates: EstimateService,
    private readonly pdf: PdfService,
    private readonly audit: AuditLogService,
  ) {}

  private async customerName(row: EstimateRow): Promise<string | null> {
    if (!row.customerId) return openText(row.walkInName);
    const c = await this.prisma.customer.findFirst({
      where: { id: row.customerId, businessId: row.businessId },
      select: { name: true, erasedAt: true },
    });
    return c && !c.erasedAt ? c.name : null;
  }

  private printBusiness(
    businessId: BusinessKey,
  ): Promise<PrintBusiness | null> {
    return this.prisma.business.findUnique({
      where: { id: businessId },
      select: BUSINESS_PRINT_SELECT,
    });
  }

  async share(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
  ): Promise<EstimateShareResponseDto> {
    await this.estimates.assertMayWrite(businessId, actor);
    const row = await this.estimates.owned(businessId, actor, id);
    if (row.status === 'declined') {
      throw statusInvalid(
        row.status,
        'sent',
        'A declined estimate can’t be shared. Mark it sent again first.',
      );
    }
    const token = newStatementToken();
    const expiresAt = shareExpiry(dateKey(row.validUntil));
    await this.prisma.estimate.updateMany({
      where: { id, businessId },
      data: {
        shareTokenHash: hashStatementToken(token),
        shareExpiresAt: expiresAt,
      },
    });
    await this.estimates.markSent(businessId, id, actor.userId);
    const business = await this.printBusiness(businessId);
    const url = guestEstimateUrl(token);
    await this.audit.create(
      businessId,
      actor.userId,
      'estimate.shared',
      'estimate',
      id,
      { number: row.number, expiresAt: expiresAt.toISOString() },
      actor.context,
    );
    return {
      url,
      expiresAt: expiresAt.toISOString(),
      text: estimateShareText({
        businessName: business?.name ?? '',
        number: row.number,
        total: `${row.currency} ${statementMoney(Number(row.total).toFixed(2))}`,
        validUntil: printedDate(dateKey(row.validUntil)),
        url,
      }),
      estimate: await this.estimates.get(businessId, actor, id),
    };
  }

  async pdfOf(
    businessId: BusinessKey,
    actor: EstimateActor,
    id: EstimateKey,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const row = await this.estimates.owned(businessId, actor, id);
    const business = await this.printBusiness(businessId);
    if (!business) throw linkNotFound();
    const pricing = pricingOf(row);
    const buffer = await this.pdf.render(
      estimatePdfDoc({
        number: row.number,
        issuedOn: dateKey(row.issuedOn),
        validUntil: dateKey(row.validUntil),
        status: row.status,
        currency: row.currency,
        customerName: await this.customerName(row),
        business: partyOf(business),
        lines: pricing.lines,
        totals: pricing.totals,
        notes: openText(row.notes),
        renderedAt: new Date(),
      }),
    );
    return {
      buffer,
      filename: `Estimate-${row.number.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`,
    };
  }

  /** The estimate behind a live link (by the token's hash), else the one 404. */
  private async liveRow(token: ShareToken, now: Date): Promise<EstimateRow> {
    if (!STATEMENT_TOKEN_PATTERN.test(token)) throw linkNotFound();
    // By the token's hash (globally unique): the business comes from the
    // row, never from the request.
    const row = await this.prisma.estimate.findUnique({
      where: { shareTokenHash: hashStatementToken(token) },
      select: { ...ESTIMATE_SELECT },
    });
    if (!row || !linkLive(row, now)) throw linkNotFound();
    return row;
  }

  /** The business while it may show the link: live, with Estimates on. */
  private async showingBusiness(
    businessId: BusinessKey,
  ): Promise<PrintBusiness> {
    const business = await this.printBusiness(businessId);
    if (!business || !showsLinks(business)) throw linkNotFound();
    return business;
  }

  /** `/e/<token>`: the estimate behind a live link, else the one 404. */
  async publicView(token: ShareToken): Promise<PublicEstimateDto> {
    const now = new Date();
    const row = await this.liveRow(token, now);
    const business = await this.showingBusiness(row.businessId);
    const today = formatDateOnlyInTz(now, storeTimeZone(business.timezone));
    const pricing = pricingOf(row);
    const party = partyOf(business);
    return {
      business: {
        name: business.name,
        logo: business.logo ?? null,
        addressLines: party.addressLines,
        gstin: party.gstin,
      },
      number: row.number,
      status: effectiveEstimateStatus(
        row.status,
        dateKey(row.validUntil),
        today,
      ),
      issuedOn: dateKey(row.issuedOn),
      validUntil: dateKey(row.validUntil),
      customerName: await this.customerName(row),
      currency: row.currency,
      lines: pricing.lines.map((l) => ({
        name: l.name,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        amount: l.amount,
        discountAmount: l.discountAmount,
        taxRate: l.taxRate,
        taxCode: l.taxCode,
      })),
      totals: pricing.totals,
      notes: openText(row.notes),
    };
  }
}
