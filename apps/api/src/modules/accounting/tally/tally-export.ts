import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  checkGstin,
  defaultHsnFor,
  formatGoodsReceiptNumber,
  formatVendorPaymentNumber,
  formatVoucherNumber,
  registeredGstinOf,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import type { PrismaService } from 'src/modules/prisma';
import { assertWithinExportLimit, loadBuyers } from 'src/modules/tax';
import { LedgerProjector, PROJECTED_DOC_TYPES, dec } from 'src/modules/ledger';
import {
  buildTallyBook,
  docKey,
  type DocRef,
  type JournalEntryIn,
  type PartyIn,
  type TallyBook,
} from './tally-mapping';
import { renderTallyXml } from './tally-xml';

/** Tally books are kept in rupees; any other currency is refused. */
export const TALLY_CURRENCY = 'INR';

/** Units posted inline before an export (the rest wait for the cron). */
const DRAIN_LIMIT = 500;

const dateOf = (key: string) => new Date(`${key}T00:00:00.000Z`);
const keyOf = (d: Date) => d.toISOString().slice(0, 10);
const shortId = (id: string) => id.replace(/-/g, '').slice(0, 8).toUpperCase();

export interface TallyExportResult {
  xml: string;
  book: TallyBook;
  /** Vouchers in the file (cancelled ones included). */
  vouchers: number;
}

/**
 * RX-32: one business's journal for a period (books dates, inclusive) as a
 * TallyPrime import file. Reads the journal, the parties on its lines (B2B
 * buyers' name + GSTIN, suppliers' name + GSTIN + state) and the document
 * numbers; never a phone, email or address.
 */
export class TallyJournalExport {
  constructor(private readonly prisma: PrismaService) {}

  async build(
    businessId: string,
    range: { from: string; to: string },
  ): Promise<TallyExportResult> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { currency: true, settings: true, type: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    const currency = business.currency || TALLY_CURRENCY;
    if (currency !== TALLY_CURRENCY) {
      throw new BadRequestException({
        code: 'TALLY_CURRENCY_UNSUPPORTED',
        message: `Tally exports are in rupees (INR). This business keeps its books in ${currency}.`,
        details: { currencies: [currency] },
      });
    }

    // Bring the books up to date first: post what is waiting for this
    // business now (the same projection the 15 s cron runs; per-unit locks
    // make a race with it a no-op), so a sale made a moment ago is in.
    await new LedgerProjector(this.prisma)
      .drain(DRAIN_LIMIT, { businessId })
      .catch(() => undefined);
    // Anything still unposted would be missing from the file: refuse rather
    // than hand the CA incomplete statutory books. Any period: an old failing
    // document can move a balance in this one too.
    const [failing, pending] = await Promise.all([
      this.prisma.accountingOutbox.count({
        where: {
          businessId,
          projectedAt: null,
          attempts: { gt: 0 },
          docType: { in: [...PROJECTED_DOC_TYPES] },
        },
      }),
      this.prisma.accountingOutbox.count({
        where: {
          businessId,
          projectedAt: null,
          attempts: 0,
          docType: { in: [...PROJECTED_DOC_TYPES] },
        },
      }),
    ]);
    if (failing > 0) {
      throw new ConflictException({
        code: 'LEDGER_POSTING_FAILED',
        message: `${failing} document(s) could not be posted to the books yet, so the Tally file would be incomplete. Try again later or contact support.`,
        details: { failing },
      });
    }
    if (pending > 0) {
      throw new ConflictException({
        code: 'LEDGER_POSTING_PENDING',
        message: `${pending} document(s) are still being posted to the books. Try again in a minute.`,
        details: { pending },
      });
    }

    const window = { gte: dateOf(range.from), lte: dateOf(range.to) };
    const otherCurrencies = await this.prisma.journalEntry.findMany({
      where: {
        businessId,
        entryDate: window,
        currency: { not: TALLY_CURRENCY },
      },
      distinct: ['currency'],
      select: { currency: true },
    });
    if (otherCurrencies.length > 0) {
      throw new BadRequestException({
        code: 'TALLY_CURRENCY_UNSUPPORTED',
        message:
          'The books hold entries in another currency for this period; Tally exports are in rupees (INR) only.',
        details: {
          currencies: otherCurrencies.map((c) => c.currency).sort(),
        },
      });
    }

    const lineCount = await this.prisma.journalLine.count({
      where: { businessId, entry: { businessId, entryDate: window } },
    });
    assertWithinExportLimit(lineCount);

    const rows = await this.prisma.journalEntry.findMany({
      where: { businessId, entryDate: window, currency: TALLY_CURRENCY },
      orderBy: [{ entryDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        entryDate: true,
        kind: true,
        sourceType: true,
        sourceId: true,
        narration: true,
        reversesEntryId: true,
        lines: {
          where: { businessId },
          orderBy: { lineNo: 'asc' },
          select: {
            debit: true,
            credit: true,
            partyType: true,
            partyId: true,
            account: {
              select: { code: true, name: true, group: true, type: true },
            },
          },
        },
      },
    });
    const entries: JournalEntryIn[] = rows.map((r) => ({
      id: r.id,
      entryDate: keyOf(r.entryDate),
      kind: r.kind,
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      narration: r.narration,
      reversesEntryId: r.reversesEntryId,
      lines: r.lines.map((l) => ({
        accountCode: l.account.code,
        accountName: l.account.name,
        accountGroup: l.account.group,
        accountType: l.account.type,
        debit: dec(l.debit),
        credit: dec(l.credit),
        partyType: l.partyType,
        partyId: l.partyId,
      })),
    }));

    const postingIds = entries
      .filter((e) => e.kind === 'posting')
      .map((e) => e.id);
    const reversals = postingIds.length
      ? await this.prisma.journalEntry.findMany({
          where: { businessId, reversesEntryId: { in: postingIds } },
          select: { reversesEntryId: true, entryDate: true },
        })
      : [];
    const reversalDates = new Map(
      reversals
        .filter((r) => r.reversesEntryId)
        .map((r) => [r.reversesEntryId, keyOf(r.entryDate)] as const),
    );

    const parties = await this.parties(businessId, entries);
    const docs = await this.docs(businessId, entries);
    // Every head's name is reserved, moved in the period or not.
    const chart = await this.prisma.ledgerAccount.findMany({
      where: { businessId },
      select: { code: true, name: true },
    });
    const gstin = registeredGstinOf(business?.settings);
    const book = buildTallyBook({
      company: {
        gstin,
        stateCode: gstin ? gstin.slice(0, 2) : null,
        defaultHsn: defaultHsnFor(business?.type ?? null),
      },
      entries,
      reversalDates,
      parties,
      docs,
      chart,
    });
    return { xml: renderTallyXml(book), book, vouchers: book.vouchers.length };
  }

  /** Party ledgers: B2B buyers (name + GSTIN) and suppliers (name + GSTIN + state). */
  private async parties(
    businessId: string,
    entries: readonly JournalEntryIn[],
  ): Promise<Map<string, PartyIn>> {
    const ids = (type: string, code: string) => [
      ...new Set(
        entries.flatMap((e) =>
          e.lines
            .filter(
              (l) =>
                l.accountCode === code && l.partyType === type && l.partyId,
            )
            .map((l) => l.partyId),
        ),
      ),
    ];
    const out = new Map<string, PartyIn>();
    const customerIds = ids('customer', 'debtors');
    if (customerIds.length) {
      // Decrypted here, only for the file being built: name + GSTIN.
      const buyers = await loadBuyers(this.prisma, businessId, customerIds);
      const unregistered = [...buyers]
        .filter(([, b]) => !b.gstin)
        .map(([id]) => id);
      const onAccount = await onAccountCustomers(
        this.prisma,
        businessId,
        unregistered,
      );
      for (const [id, b] of buyers) {
        // A registered buyer gets a ledger of their own, and (RX-31) so does
        // an unregistered customer who buys on account (name only); every
        // other unregistered name never leaves Luna (walk-in ledger).
        if (!b.gstin && !onAccount.has(id)) continue;
        out.set(`customer:${id}`, {
          kind: 'customer',
          id,
          name: b.name,
          gstin: b.gstin,
          stateCode: b.gstin ? b.gstin.slice(0, 2) : null,
          ...(!b.gstin && { onAccount: true }),
        });
      }
    }
    const supplierIds = ids('supplier', 'creditors');
    if (supplierIds.length) {
      const suppliers = await this.prisma.supplier.findMany({
        where: { businessId, id: { in: supplierIds } },
        select: { id: true, name: true, taxId: true, stateCode: true },
      });
      for (const s of suppliers) {
        const check = checkGstin(s.taxId);
        const gstin = check.valid ? check.gstin : null;
        out.set(`supplier:${s.id}`, {
          kind: 'supplier',
          id: s.id,
          name: s.name,
          gstin,
          stateCode: gstin ? gstin.slice(0, 2) : (s.stateCode ?? null),
        });
      }
    }
    return out;
  }

  /** Voucher numbers, the bill a line settles, counterparty GSTIN, place of supply. */
  private async docs(
    businessId: string,
    entries: readonly JournalEntryIn[],
  ): Promise<Map<string, DocRef>> {
    const idsOf = (...types: string[]) => [
      ...new Set(
        entries
          .filter((e) => types.includes(e.sourceType))
          .map((e) => e.sourceId),
      ),
    ];
    const out = new Map<string, DocRef>();
    const put = (types: string[], id: string, ref: DocRef) => {
      for (const t of types) out.set(docKey(t, id), ref);
    };

    const orderIds = idsOf('sales_invoice');
    if (orderIds.length) {
      const orders = await this.prisma.order.findMany({
        where: { businessId, id: { in: orderIds } },
        select: { id: true, invoiceNumber: true, orderNumber: true },
      });
      for (const o of orders)
        put(['sales_invoice'], o.id, {
          number: o.invoiceNumber ?? o.orderNumber,
        });
    }
    const paymentIds = idsOf('sales_payment');
    if (paymentIds.length) {
      const payments = await this.prisma.payment.findMany({
        where: { businessId, id: { in: paymentIds } },
        select: {
          id: true,
          paymentNumber: true,
          order: { select: { invoiceNumber: true, businessId: true } },
        },
      });
      for (const p of payments)
        put(['sales_payment'], p.id, {
          number: p.paymentNumber,
          againstRef:
            p.order?.businessId === businessId ? p.order.invoiceNumber : null,
        });
    }
    const refundIds = idsOf('refund', 'return_credit', 'credit_note');
    if (refundIds.length) {
      const refunds = await this.prisma.refund.findMany({
        where: { businessId, id: { in: refundIds } },
        select: {
          id: true,
          creditNoteNumber: true,
          payment: {
            select: {
              businessId: true,
              order: { select: { invoiceNumber: true, businessId: true } },
            },
          },
        },
      });
      for (const r of refunds)
        put(['refund', 'return_credit', 'credit_note'], r.id, {
          number: r.creditNoteNumber ?? `RFD-${shortId(r.id)}`,
          againstRef:
            r.payment?.businessId === businessId &&
            r.payment.order?.businessId === businessId
              ? r.payment.order.invoiceNumber
              : null,
        });
    }
    // RX-48: a gift voucher's sale, void and expiry are numbered by the
    // voucher (`GV-0001`, `GV-0001/X` for its close; the close entry's
    // source id is `<voucherId>:<status>`).
    const voucherSources = idsOf('gift_voucher');
    if (voucherSources.length) {
      const vouchers = await this.prisma.giftVoucher.findMany({
        where: {
          businessId,
          id: { in: [...new Set(voucherSources.map((s) => s.split(':')[0]))] },
        },
        select: { id: true, number: true },
      });
      const numberOf = new Map(vouchers.map((v) => [v.id, v.number]));
      for (const sourceId of voucherSources) {
        const [id, closed] = sourceId.split(':');
        const n = numberOf.get(id);
        if (n === undefined) continue;
        put(['gift_voucher'], sourceId, {
          number: `${formatVoucherNumber(n)}${closed ? '/X' : ''}`,
        });
      }
    }
    const billIds = idsOf('purchase_bill');
    if (billIds.length) {
      const bills = await this.prisma.purchaseBill.findMany({
        where: { businessId, id: { in: billIds } },
        select: {
          id: true,
          supplierInvoiceNo: true,
          supplierGstin: true,
          placeOfSupply: true,
        },
      });
      for (const b of bills)
        put(['purchase_bill'], b.id, {
          number: b.supplierInvoiceNo,
          partyGstin: b.supplierGstin,
          placeOfSupply: b.placeOfSupply,
        });
    }
    const noteIds = idsOf('debit_note');
    if (noteIds.length) {
      const notes = await this.prisma.purchaseReturn.findMany({
        where: { businessId, id: { in: noteIds } },
        select: {
          id: true,
          debitNoteNumber: true,
          againstInvoiceNo: true,
          supplierGstin: true,
          placeOfSupply: true,
        },
      });
      for (const n of notes)
        put(['debit_note'], n.id, {
          number: n.debitNoteNumber,
          againstRef: n.againstInvoiceNo,
          partyGstin: n.supplierGstin,
          placeOfSupply: n.placeOfSupply,
        });
    }
    const vendorPaymentIds = idsOf('vendor_payment');
    if (vendorPaymentIds.length) {
      const vps = await this.prisma.vendorPayment.findMany({
        where: { businessId, id: { in: vendorPaymentIds } },
        select: { id: true, number: true },
      });
      for (const v of vps)
        put(['vendor_payment'], v.id, {
          number: formatVendorPaymentNumber(v.number),
        });
    }
    const receiptIds = idsOf('goods_receipt');
    if (receiptIds.length) {
      const grns = await this.prisma.purchaseReceipt.findMany({
        where: { businessId, id: { in: receiptIds } },
        select: { id: true, number: true },
      });
      for (const g of grns)
        put(['goods_receipt'], g.id, {
          number: formatGoodsReceiptNumber(g.number),
        });
    }
    const transferIds = idsOf('transfer_challan', 'transfer_invoice');
    if (transferIds.length) {
      // A two-party document: this business is its source or its destination.
      const transfers = await this.prisma.stockTransfer.findMany({
        where: {
          id: { in: transferIds },
          OR: [{ businessId }, { toBusinessId: businessId }],
        },
        select: {
          id: true,
          businessId: true,
          invoiceNumber: true,
          challanNumber: true,
          toGstin: true,
          placeOfSupply: true,
        },
      });
      for (const t of transfers)
        put(['transfer_challan', 'transfer_invoice'], t.id, {
          number: t.invoiceNumber ?? t.challanNumber,
          partyGstin: t.businessId === businessId ? t.toGstin : null,
          placeOfSupply: t.placeOfSupply,
        });
    }
    return out;
  }
}

/**
 * RX-31: which of these customers ever bought on account or paid a receipt
 * (a fact that never goes away, so a customer's ledger never moves back to
 * "Walk-in customers" in a later export). Ids only.
 */
async function onAccountCustomers(
  prisma: Pick<PrismaService, '$queryRaw'>,
  businessId: string,
  customerIds: readonly string[],
): Promise<Set<string>> {
  if (customerIds.length === 0) return new Set();
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT DISTINCT o.customer_id AS id
      FROM payments p
      JOIN orders o ON o.id = p.order_id AND o.business_id = p.business_id
     WHERE p.business_id = ${businessId} AND p.method = 'on_account'
       AND o.customer_id IN (${Prisma.join([...customerIds])})
    UNION
    SELECT DISTINCT r.customer_id AS id
      FROM customer_receipts r
     WHERE r.business_id = ${businessId}
       AND r.customer_id IN (${Prisma.join([...customerIds])})`);
  return new Set(rows.map((r) => r.id));
}
