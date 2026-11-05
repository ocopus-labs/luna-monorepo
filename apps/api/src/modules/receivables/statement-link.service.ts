import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  hashStatementToken,
  pastDueOf,
  newStatementToken,
  STATEMENT_TOKEN_PATTERN,
  statementLinkExpiry,
} from 'src/lib/receivables';
import { PrismaService } from 'src/modules/prisma';
import { ReceivablesService } from './receivables.service';
import type { PublicStatementDto } from './dto/dues-reminder.dto';

type Tx = Prisma.TransactionClient;

const BLOCKED_BUSINESS = ['deleted', 'suspended'];

/** One answer for every miss, so a link can't be probed. */
function linkNotFound() {
  return new NotFoundException({
    code: 'STATEMENT_LINK_NOT_FOUND',
    message:
      'This statement link has expired or is no longer valid. Ask the shop for a new one.',
  });
}

/** What a UPI pay link asks for. */
export interface UpiPayment {
  businessName: string;
  amount: string;
  note: string;
  currency: string;
}

interface UpiSettings {
  enabled?: unknown;
  vpa?: unknown;
  merchantName?: unknown;
}

/**
 * The business's UPI pay link for what is owed (`upi://pay`), when UPI is on
 * with a VPA (Settings › Payments). The customer pays in their own UPI app;
 * the business records the receipt when the money arrives (nothing here
 * marks a bill paid).
 */
export function upiPayUri(settings: unknown, pay: UpiPayment): string | null {
  // UPI moves rupees only: a business in another currency gets no pay link.
  if (pay.currency !== 'INR') return null;
  const upi = (settings as { upi?: UpiSettings } | null)?.upi;
  const vpa = trimmed(upi?.vpa);
  if (upi?.enabled !== true || !vpa) return null;
  const params = new URLSearchParams();
  params.set('pa', vpa);
  params.set('pn', trimmed(upi.merchantName) || pay.businessName);
  params.set('am', pay.amount);
  params.set('cu', 'INR');
  params.set('tn', pay.note.slice(0, 50));
  return `upi://pay?${params.toString()}`;
}

/** A settings string trimmed, or '' when it isn't one. */
function trimmed(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function activeCustomer(
  c: { erasedAt: Date | null; status: string } | null,
): boolean {
  if (!c || c.erasedAt) return false;
  return c.status === 'active';
}

/**
 * RX-69: the customer's statement link. {@link issue} makes a new one (the
 * customer's earlier live links are revoked as `replaced`), inside the
 * caller's transaction; {@link publicView} answers `/s/<token>` with the
 * open bills and balance from `ReceivablesService.customerDetail` (the
 * Receivables page's own figures), for that business only. A wrong,
 * expired, replaced or cleared link is one 404; a link whose balance is
 * cleared is revoked on the spot. No contact details are ever read here.
 */
@Injectable()
export class StatementLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
  ) {}

  async issue(
    tx: Tx,
    p: {
      businessId: string;
      customerId: string;
      days: number;
      createdBy: string | null;
      now?: Date;
    },
  ): Promise<{ id: string; token: string; expiresAt: Date }> {
    const now = p.now ?? new Date();
    await tx.customerStatementLink.updateMany({
      where: {
        businessId: p.businessId,
        customerId: p.customerId,
        revokedAt: null,
      },
      data: { revokedAt: now, revokedReason: 'replaced' },
    });
    const token = newStatementToken();
    const expiresAt = statementLinkExpiry(now, p.days);
    const row = await tx.customerStatementLink.create({
      data: {
        businessId: p.businessId,
        customerId: p.customerId,
        tokenHash: hashStatementToken(token),
        expiresAt,
        createdBy: p.createdBy,
      },
      select: { id: true },
    });
    return { id: row.id, token, expiresAt };
  }

  /** The link behind a token while it is live, else null. */
  async liveLink(
    token: string,
    now: Date = new Date(),
  ): Promise<{
    id: string;
    businessId: string;
    customerId: string;
    expiresAt: Date;
  } | null> {
    if (!STATEMENT_TOKEN_PATTERN.test(token)) return null;
    // Looked up by the token's hash (globally unique): the business comes
    // from the row, never from the request.
    const link = await this.prisma.customerStatementLink.findUnique({
      where: { tokenHash: hashStatementToken(token) },
      select: {
        id: true,
        businessId: true,
        customerId: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
    if (!link || link.revokedAt || link.expiresAt <= now) return null;
    return link;
  }

  async publicView(token: string): Promise<PublicStatementDto> {
    const now = new Date();
    const link = await this.liveLink(token, now);
    if (!link) throw linkNotFound();
    const { business, customer } = await this.parties(link);
    const detail = await this.receivables.customerDetail(
      link.businessId,
      link.customerId,
    );
    const r = detail.receivable;
    if (!(Number(r.balance) > 0)) {
      await this.revoke(link.businessId, link.id, 'cleared', now);
      throw linkNotFound();
    }
    await this.prisma.customerStatementLink.updateMany({
      where: { id: link.id, businessId: link.businessId },
      data: { lastOpenedAt: now, openCount: { increment: 1 } },
    });
    return {
      business: { name: business.name, logo: business.logo ?? null },
      customer: { name: customer.name },
      currency: r.currency,
      asOf: detail.asOf,
      balance: r.balance,
      overdue: pastDueOf(r.overdue, r.balance),
      credit: r.credit,
      openBills: detail.openInvoices.map((i) => ({
        label: i.label,
        kind: i.kind,
        docDate: i.docDate,
        dueDate: i.dueDate,
        outstanding: i.outstanding,
        daysPastDue: Math.max(0, i.daysPastDue),
      })),
      expiresAt: link.expiresAt.toISOString(),
      upiPayUrl: upiPayUri(business.settings, {
        businessName: business.name,
        amount: r.balance,
        note: `Account ${business.name}`,
        currency: r.currency,
      }),
    };
  }

  /** The link's business and customer, or the one 404 when either may not be shown. */
  private async parties(link: { businessId: string; customerId: string }) {
    const [business, customer] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: link.businessId },
        select: { name: true, logo: true, status: true, settings: true },
      }),
      this.prisma.customer.findFirst({
        where: { id: link.customerId, businessId: link.businessId },
        select: { name: true, status: true, erasedAt: true },
      }),
    ]);
    if (!business || BLOCKED_BUSINESS.includes(business.status))
      throw linkNotFound();
    if (!activeCustomer(customer)) throw linkNotFound();
    return { business, customer };
  }

  private async revoke(
    businessId: string,
    id: string,
    reason: 'cleared',
    now: Date,
  ): Promise<void> {
    await this.prisma.customerStatementLink.updateMany({
      where: { id, businessId, revokedAt: null },
      data: { revokedAt: now, revokedReason: reason },
    });
  }
}
