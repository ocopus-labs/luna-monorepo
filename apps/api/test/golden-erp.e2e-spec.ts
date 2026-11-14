/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely here */
// golden-erp (RX-04 creates it; RX-05..07 extend it to bill → debit note →
// vendor payment → trial balance): the purchasing happy path over real
// services and the real pos_test database.
//
// 1. A retail outlet orders kurtas by size from an in-state supplier; the
//    PO is above the approval threshold, so the manager's send waits and
//    the owner approves it.
// 2. The delivery is received by scanning each variant's EAN-13: the code
//    registry (CAT-9) → variant → its stock link → the open PO line.
// 3. A price above the approved one is refused (receipt-cost guard).
// 4. The GRN carries the supplier invoice, freight and other charges spread
//    by value before the weighted average; one size arrives part damaged
//    and short, so the PO is partly received. A retry posts nothing twice.
// 5. The rest arrives on GRN-0002; the PO is received.
// 6. A direct GRN without a PO, by variant, with freight.
// 7. Stock value = Σ landed value of the receipts, to the paisa; each GRN
//    enqueues one `goods_receipt` accounting row (RX-29: stock in against
//    Goods received, not invoiced); the SQL CHECKs hold.
// 8. RX-05: the supplier's invoice for GRN-0001 + GRN-0002 (and GRN-0001's
//    charges) is billed: the 3-way match is within tolerance, so it posts
//    PB-0001 at once: CGST + SGST per line, ITC claimable, due after the
//    supplier's 30 credit days, the ₹10/piece price rise on kurta M (all
//    still on hand) revalues stock (WAC 922 → 930), one accounting_outbox
//    `purchase_bill` row.
// 9. The same supplier invoice number again (any case/spacing) is refused.
// 10. The direct GRN-0003 is billed above its price: held (no revaluation,
//     no outbox row) until the owner releases it, which posts it (WAC 944).
// 11. Stock value = Σ ledger value (receipts + revaluations); every received
//     piece is billed; only GRN-0003's freight is left to bill; bill CHECKs.
// 12. RX-06: 3 kurta M go back on PB-0001: debit note INV2627/D000001 at
//     the bill price (CGST + SGST reversed in proportion, ITC reversed),
//     stock leaves at landed cost + the bill's revaluation share (2,820), the
//     freight on them to the variance account (−90), WAC of what stays
//     944.545455, one `debit_note` outbox row, a retry posts once, the PDF.
// 13. More than is left (17) is refused without taking a number; all of
//     PB-0002 goes back exactly (D000002: the whole ₹350 revaluation).
// 14. Kurta L (billed) can't go back without a bill; hangers taken in as
//     opening stock go back without one: at the moving average, no GST, a
//     note required (D000003).
// 15. Stock value = Σ ledger (receive + revalue + purchase_return); payable
//     = posted bills − debit notes; the series is gap-free; return CHECKs.
// 16. Books (RX-28): a counter sale of one kurta and the carrier's freight
//     bill (an expense) project into the journal with everything before them
//     (RX-29: GRNs, bills, debit notes, the hangers' manual add, the sale's
//     COGS); every outbox row is projected; the trial balance balances and
//     re-projection is a no-op.
// 17. RX-07: the supplier's opening payable is locked now that bills exist.
//     A part payment by bank transfer is named on PB-0001 (outstanding
//     = total − D000001 − paid); more than it still owes is refused; a
//     same-key retry records one payment; one `vendor_payment` outbox row.
// 18. A UPI advance kept unallocated; ageing as of today (business time
//     zone): PB-0001's rest in its bucket by due date, credits = the advance
//     + D000003 (no bill), so buckets − credits = the payable exactly.
// 19. The advance is applied oldest-first (PB-0001 paid in full, PB-0002 has
//     nothing left after its full return); a retry applies once; the rest
//     stays an advance; the CHECKs refuse paying past a total.
// 20. The supplier statement runs bills, notes and payments to a closing
//     balance equal to the payable (opening + bills − notes − payments);
//     brought forward with a start date; the PDF renders.
// 21. RX-29 books after bill → debit note → payment: the trial balance
//     balances; Stock in hand = Σ stock ledger value (and the valuation);
//     the supplier's Creditors sub-ledger = the statement's closing payable;
//     GRNI holds only GRN-0003's unbilled freight; the supplier's ledger
//     statement (party filter) closes at the same figure; re-projection is a
//     no-op.
// 22. RX-27: GSTR-3B for this month on the outlet's GSTIN: outward (3.1)
//     = GSTR-1's net to the paisa (the counter sale); 4A(5) = the posted
//     bills' claimable ITC; 4B(2) = the debit notes' ITC reversal (D000001
//     68.25 + 68.25 included); 4C nets them; 6.1 sets CGST/SGST off against
//     their own credit; the ITC register lists each bill and debit note.
// 23. RX-32 Tally export of the whole flow from the journal: one voucher per
//     entry (Sales, Purchase, Debit Note, Payment, Journal for GRNs/COGS),
//     every voucher balances, the supplier is a Sundry Creditors party with
//     its GSTIN and state, the counter sale goes to Walk-in customers, Σ
//     voucher amounts per account = the journal for the period, a second
//     file is identical (same REMOTEIDs: re-import alters), the export and
//     its download are audited.
// 24. RX-07b: VP-0001 (10,000 on PB-0001) is voided with a reason: PB-0001
//     owes 10,000 again (paid_amount back), the payable rises by 10,000, the
//     advance VP-0002 is untouched, the statement drops VP-0001; voiding
//     twice is a 409; the projector reverses its entry beside the posting
//     (period open), the trial balance balances with the supplier's
//     Creditors = the payable and the bank back by 10,000; re-projection is
//     a no-op; the Tally file shows VP-0001 cancelled (same REMOTEID).
// 25. RX-31 receivables on account: a customer with no credit can't take
//     the on-account tender; a ₹2,000 limit refuses a ₹2,520 bill (the sale
//     rolls back whole); at ₹5,000 the counter sale goes on account: invoiced
//     and settled, due in the customer's 15 credit days, nothing in any
//     drawer, a receivable (not money) in the payments summary, and the
//     rollup's day = the live sales figures (on-account sales are sales). A
//     UPI receipt CR-0001 is allocated to the bill (receivable zero, one
//     `customer_receipt` outbox row). Before it, at a non-zero balance, the
//     customer's Debtors party = the receivable, and again after a ₹120
//     refund back onto the account (a credit note, no money out). The
//     books project: the trial balance
//     balances and the customer's Sundry debtors sub-ledger is zero; the
//     statement closes at zero; Tally gives the unregistered on-account
//     customer a ledger of their own (name only, never their phone).
// 26. RX-50: a GSTR-2B JSON for the outlet's GSTIN and month with PB-0001's
//     supplier invoice (number written the supplier's way) and the
//     supplier's credit note for D000001 imports; PB-0001 matches by
//     number, D000001 by amount; every other bill and debit note counted
//     this month is listed as not in the statement.
// 27. RX-48: a UPI store credit top-up and a card gift voucher sale post as
//     liabilities with no output tax (Circular 243/37/2024-GST); the voucher
//     expires unused and its balance becomes unclaimed income; the trial
//     balance balances; Tally gets the liability and income heads and the
//     GV-numbered vouchers.
// 28. RX-45: the balance sheet as of today balances (assets = liabilities +
//     equity, with this year's profit = the P&L from the year start; RX-48's
//     wallet a liability) and its checks hold (Stock in hand = the stock
//     ledger, Debtors = Receivables, Creditors = Payables). The opening
//     balances (cash, an overdraft, a customer's debt, capital) are drafted
//     by a manager and posted by the owner as one entry (a stock value off
//     on-hand needs confirming); the opening stock's suspense and the
//     supplier adjustment end at zero; a receipt pays the customer's opening
//     first and the opening can't drop below it. Last month is closed (GST
//     confirmed when not generated): an expense dated in it is refused, the
//     lock can't move back (service and trigger), the journal refuses an
//     entry there; the owner reopens with a reason, audited.
// 29. RX-31b receivables follow-ups: a backdated receipt (last month, open)
//     kept as an advance, applied to a new bill on account; a closed-month
//     or future date is refused. Last month is then locked and the receipt
//     voided (manager only, reason required): the bill owes again, the
//     advance and receivable come back, the receipt's posting is reversed
//     on the first open day (Tally: a REV- journal); a same-day receipt
//     voided at once shows as a cancelled voucher; a second void is a 409;
//     the trial balance balances and the customer's Debtors party = the
//     receivable.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-erp.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');
process.env.MAIL_DELIVERY = 'off';

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AuditLogService } from 'src/lib/common';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import { postMovements, StockAvailabilityService } from 'src/modules/inventory';
import {
  GoodsReceiptService,
  PayablesService,
  PurchaseBillService,
  PurchaseOrderService,
  PurchaseReturnService,
  SupplierService,
  VendorPaymentService,
} from 'src/modules/purchase-order';
import { CashDrawerService, drawerTotals } from 'src/modules/cash-drawer';
import { gstinCheckCharacter, payableAgeingBucket } from '@ocopus/domain';
import {
  Gstr1Service,
  Gstr2bService,
  Gstr3bService,
  TaxService,
} from 'src/modules/tax';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { purgeBusinesses } from './helpers/golden-cleanup';
import { goldenServices } from './helpers/golden-services';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { ExpenseService } from 'src/modules/expense';
import {
  BalanceSheetService,
  LedgerOpeningService,
  LedgerProjector,
  LedgerService,
  PeriodCloseService,
  PROJECTED_DOC_TYPES,
  shiftDateKey as shiftKey,
} from 'src/modules/ledger';
import { AccountingService } from 'src/modules/accounting';
import { ReceivablesService } from 'src/modules/receivables';
import { StoredValueService } from 'src/modules/stored-value';
import { buildEncryptedCustomerPii } from 'src/lib/crypto/customer-pii';
import {
  recomputeSalesDay,
  salesFigures,
  businessDayWindow,
} from 'src/lib/reporting';
import {
  all,
  childText,
  parseXml,
} from 'src/modules/accounting/tally/tally-xml.testing';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

/** A valid EAN-13 from 12 digits (internal prefix 2). */
function ean13(twelve: string): string {
  const sum = [...twelve].reduce(
    (s, c, i) => s + Number(c) * (i % 2 === 0 ? 1 : 3),
    0,
  );
  return `${twelve}${(10 - (sum % 10)) % 10}`;
}

const MENU = {
  categories: [
    { id: 'c-men', name: 'Menswear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-kurta',
      categoryId: 'c-men',
      name: 'Linen kurta',
      price: 2400,
      taxCode: '6205',
      customTaxRate: 5,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

d(
  'golden-erp on pos_test (RX-04..07: PO → approve → GRN by scan with landed cost → bill → debit note → payment → ageing → statement)',
  () => {
    let prisma: PrismaService;
    let pos: PurchaseOrderService;
    let grn: GoodsReceiptService;
    let bills: PurchaseBillService;
    let returns: PurchaseReturnService;
    let payments: VendorPaymentService;
    let payables: PayablesService;
    const paymentIds: string[] = [];
    const billIds: string[] = [];
    const returnIds: string[] = [];
    let mBillLineId = '';
    let hangerId = '';
    const run = randomUUID().slice(0, 8);
    // Dates follow the calendar (business time): the supplier invoices are
    // dated last month and entered today, so 28/29 close a month holding
    // bills posted after their invoice date, and nothing here goes stale.
    const TODAY = formatDateOnlyInTz(new Date(), 'Asia/Kolkata');
    const LAST_MONTH = shiftKey(`${TODAY.slice(0, 7)}-01`, -1).slice(0, 7);
    const INV1 = `${LAST_MONTH}-20`;
    const INV2 = `${LAST_MONTH}-21`;
    const DUE1 = shiftKey(INV1, 30); // credit days 30
    const fyOf = (key: string) => {
      const y = Number(key.slice(0, 4));
      const start = Number(key.slice(5, 7)) >= 4 ? y : y - 1;
      return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
    };
    const BILL_FY = fyOf(INV1);
    const TODAY_FY = fyOf(TODAY);
    // The debit notes are numbered in today's year: INV2627/D000001.
    const DN = `INV${TODAY_FY.replace('-', '').slice(2)}`;
    const ownerId = randomUUID();
    const businessId = randomUUID();
    const MGR = { userId: ownerId, name: 'Meera', role: USER_ROLES.MANAGER };
    const OWNER = {
      userId: ownerId,
      name: 'Omkar',
      role: USER_ROLES.RESTAURANT_OWNER,
    };
    const stock: Record<string, string> = {};
    const variantIds: Record<string, string> = {};
    const barcodes: Record<string, string> = {
      M: ean13('200000000101'),
      L: ean13('200000000102'),
    };
    let supplierId = '';
    let poId = '';
    const lineOf: Record<string, string> = {};
    const receiptIds: string[] = [];

    const item = (size: string) =>
      prisma.inventoryItem.findFirstOrThrow({
        where: { id: stock[size], businessId },
        select: { stockBase: true, avgCostBase: true },
      });

    beforeAll(async () => {
      Logger.overrideLogger(['error']);
      prisma = new PrismaService();
      await prisma.$connect();
      await prisma.user.create({
        data: {
          id: ownerId,
          email: `golden-erp-${run}@example.test`,
          name: 'ERP Owner',
        },
      });
      await prisma.business.create({
        data: {
          id: businessId,
          name: `Golden ERP ${run}`,
          slug: `golden-erp-${run}`,
          type: 'retail',
          timezone: 'Asia/Kolkata',
          currency: 'INR',
          ownerId,
          address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
          contact: {},
          businessInfo: {},
          enabledFeatures: ['pos', 'menu', 'inventory'],
          settings: {
            // CQ-3: this flow takes cash without running a drawer.
            cashDrawerRequired: false,
            tax: {
              enabled: true,
              regime: 'gst_india',
              regionCode: '27',
              defaultTaxRate: 5,
            },
            inventory: {
              poApprovalThreshold: 20000,
              receiptCostTolerancePct: 2,
            },
          },
        } as never,
      });
      const seeded = await seedCatalogFromBlob(prisma, businessId, MENU);
      await recordMenuRevision(prisma, businessId, seeded.revision, MENU);
      const variants = new MenuVariantService(
        new CatalogRepository(prisma),
        new CatalogReader(prisma),
        new AuditLogService(prisma),
        { emit: () => true } as never,
      );
      const kurta = await variants.setItemVariants(
        businessId,
        'm-kurta',
        {
          axes: [{ key: 'size', label: 'Size' }],
          variants: ['M', 'L'].map((size) => ({
            values: { size },
            sku: `GK-${size}-${run}`,
            barcode: barcodes[size],
            barcodeFormat: 'EAN13',
          })),
        } as never,
        ownerId,
      );
      for (const v of kurta.variants) {
        const size = v.values.size;
        variantIds[size] = v.id;
        const id = randomUUID();
        stock[size] = id;
        await prisma.inventoryItem.create({
          data: {
            id,
            businessId,
            name: `Kurta ${size}`,
            sku: `GK-STOCK-${size}-${run}`,
            category: 'retail',
            kind: 'retail',
            currentStock: 0,
            minimumStock: 0,
            unit: 'piece',
            costPerUnit: 0,
            totalValue: 0,
            baseUnit: 'pc',
            displayUnit: 'piece',
          },
        });
        const r = await prisma.recipe.create({
          data: {
            businessId,
            ownerType: 'catalog_option',
            menuItemId: 'm-kurta',
            optionId: v.id,
            mode: 'replace',
          },
        });
        await prisma.recipeLine.create({
          data: {
            businessId,
            recipeId: r.id,
            inventoryItemId: id,
            qty: 1,
            unit: 'pc',
            qtyBase: 1,
          },
        });
      }
      const suppliers = new SupplierService(prisma);
      supplierId = (
        await suppliers.create(
          businessId,
          {
            name: `Pune Textiles ${run}`,
            taxId: '27AAPFU0939F1ZV',
            creditDays: 30,
          } as never,
          MGR,
        )
      ).id;
      const availability = new StockAvailabilityService(prisma as never);
      const events = { emit: () => true } as never;
      pos = new PurchaseOrderService(prisma, availability, events, suppliers);
      grn = new GoodsReceiptService(prisma, availability, events, suppliers);
      bills = new PurchaseBillService(prisma);
      returns = new PurchaseReturnService(
        prisma,
        availability,
        events,
        new PdfService(),
      );
      payments = new VendorPaymentService(
        prisma,
        new CashDrawerService(prisma),
      );
      payables = new PayablesService(prisma, new PdfService(), {
        send: async () => undefined,
      } as never);
    });

    afterAll(async () => {
      if (!prisma) return;
      await purgeBusinesses(prisma, [businessId]);
      await prisma.user.deleteMany({ where: { id: ownerId } });
      await prisma.$disconnect();
    });

    it('1. PO by size above the threshold: the manager’s send waits, the owner approves', async () => {
      const { purchaseOrder: po } = await pos.create(
        businessId,
        {
          supplierId,
          items: [
            {
              catalogItemId: 'm-kurta',
              variantId: variantIds.M,
              quantity: 20,
              unitPrice: 900,
            },
            {
              catalogItemId: 'm-kurta',
              variantId: variantIds.L,
              quantity: 10,
              unitPrice: 900,
            },
          ],
        },
        MGR,
      );
      poId = po.id;
      expect(po).toMatchObject({
        taxableAmount: '27000.00',
        cgstAmount: '675.00',
        sgstAmount: '675.00',
        totalAmount: '28350.00',
      });
      expect((await pos.markSent(businessId, poId, MGR)).status).toBe(
        'pending_approval',
      );
      const approved = await pos.approve(businessId, poId, OWNER);
      expect(approved.status).toBe('sent');
      expect(approved.approval.approvedAt).not.toBeNull();
    });

    it('2. scanning each variant’s EAN-13 finds its stock item and the PO line', async () => {
      for (const size of ['M', 'L']) {
        const hit = await grn.lookup(businessId, barcodes[size], poId, true);
        expect(hit).toMatchObject({
          inventoryItemId: stock[size],
          variantId: variantIds[size],
          catalogItemId: 'm-kurta',
          unit: 'piece',
        });
        expect(hit.purchaseOrderItemId).toBeTruthy();
        lineOf[size] = hit.purchaseOrderItemId!;
      }
      await expect(
        grn.lookup(businessId, '2999999999990', poId, true),
      ).rejects.toMatchObject({ response: { code: 'GRN_CODE_NOT_FOUND' } });
    });

    it('3. billing above the approved price (+2 %) is refused for a manager', async () => {
      await expect(
        pos.receiveItems(
          businessId,
          poId,
          {
            items: [
              {
                purchaseOrderItemId: lineOf.M,
                receivedQuantity: 20,
                unitCost: 950,
              },
            ],
          },
          MGR,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'GRN_COST_ABOVE_PO',
          details: { maxPrice: '918.0000' },
        },
      });
    });

    it('4. GRN-0001 by scan: invoice, ₹780 charges by value into WAC, damaged + partial, retry posts once', async () => {
      // What the scans added up to: 20 × M, 6 good + 1 damaged × L.
      const body = {
        items: [
          { purchaseOrderItemId: lineOf.M, receivedQuantity: 20 },
          {
            purchaseOrderItemId: lineOf.L,
            receivedQuantity: 6,
            damagedQuantity: 1,
          },
        ],
        supplierInvoiceNo: `PT/${run}/118`,
        supplierInvoiceDate: INV1,
        freightAmount: 600,
        otherCharges: 180,
        landedBasis: 'value' as const,
        idempotencyKey: `golden-erp-${run}-1`,
      };
      const res = await pos.receiveItems(businessId, poId, body, MGR);
      expect(res.purchaseOrder.status).toBe('partially_received');
      const r = res.receipt!;
      receiptIds.push(r.id);
      expect(r).toMatchObject({
        grnNumber: 'GRN-0001',
        kind: 'po',
        supplier: { id: supplierId },
        supplierInvoiceNo: `PT/${run}/118`,
        supplierInvoiceDate: INV1,
        value: '23400.00',
        freightAmount: '600.00',
        otherCharges: '180.00',
        landedValue: '24180.00',
        damagedValue: '900.00',
      });
      // 780 × 18,000 / 23,400 = 600.00; 780 × 5,400 / 23,400 = 180.00.
      const byItem = Object.fromEntries(
        r.lines.map((l: any) => [l.inventoryItemId, l]),
      );
      expect(byItem[stock.M]).toMatchObject({
        landedCost: '600.00',
        landedUnitCost: '930.0000',
      });
      expect(byItem[stock.L]).toMatchObject({
        landedCost: '180.00',
        damagedQty: '1.000',
        damagedValue: '900.00',
        verdict: 'short_open',
      });
      const m = await item('M');
      const l = await item('L');
      expect([m.stockBase.toFixed(3), m.avgCostBase.toFixed(6)]).toEqual([
        '20.000',
        '930.000000',
      ]);
      expect([l.stockBase.toFixed(3), l.avgCostBase.toFixed(6)]).toEqual([
        '6.000',
        '930.000000',
      ]);

      const again = await pos.receiveItems(businessId, poId, body, MGR);
      expect(again.idempotentReplay).toBe(true);
      const ledger = await prisma.stockTransaction.count({
        where: { businessId, kind: 'receive' },
      });
      expect(ledger).toBe(2);
    });

    it('5. GRN-0002 brings the rest of L at the PO price; the PO is received', async () => {
      const res = await pos.receiveItems(
        businessId,
        poId,
        {
          items: [{ purchaseOrderItemId: lineOf.L, receivedQuantity: 4 }],
          idempotencyKey: `golden-erp-${run}-2`,
        },
        MGR,
      );
      receiptIds.push(res.receipt!.id);
      expect(res.receipt?.grnNumber).toBe('GRN-0002');
      expect(res.purchaseOrder.status).toBe('received');
      // (6 × 930 + 4 × 900) / 10.
      expect((await item('L')).avgCostBase.toFixed(6)).toBe('918.000000');
    });

    it('6. a direct GRN without a PO, by variant, with freight', async () => {
      const { receipt } = await grn.createDirect(
        businessId,
        {
          supplierId,
          supplierInvoiceNo: `PT/${run}/131`,
          lines: [
            {
              catalogItemId: 'm-kurta',
              variantId: variantIds.M,
              quantity: 5,
              unitCost: 880,
            },
          ],
          freightAmount: 50,
          idempotencyKey: `golden-erp-${run}-3`,
        },
        MGR,
      );
      receiptIds.push(receipt.id);
      expect(receipt).toMatchObject({
        grnNumber: 'GRN-0003',
        kind: 'direct',
        purchaseOrderId: null,
        landedValue: '4450.00',
      });
      // (20 × 930 + 5 × 890) / 25.
      const m = await item('M');
      expect([m.stockBase.toFixed(3), m.avgCostBase.toFixed(6)]).toEqual([
        '25.000',
        '922.000000',
      ]);
      const list = await grn.list(businessId, { limit: 50, offset: 0 }, true);
      expect(list.receipts.map((x) => x.grnNumber)).toEqual([
        'GRN-0003',
        'GRN-0002',
        'GRN-0001',
      ]);
    });

    it('7. stock value = Σ landed value; one goods_receipt accounting row per GRN; the CHECKs hold', async () => {
      const [{ ledger }] = await prisma.$queryRaw<{ ledger: string }[]>`
      SELECT coalesce(sum("value"), 0)::text AS ledger FROM "stock_transactions"
       WHERE "business_id" = ${businessId} AND "kind" = 'receive'`;
      const [{ landed }] = await prisma.$queryRaw<{ landed: string }[]>`
      SELECT coalesce(sum("landed_value"), 0)::text AS landed FROM "purchase_receipts"
       WHERE "business_id" = ${businessId}`;
      // 24,180 + 3,600 + 4,450.
      expect(landed).toBe('32230.00');
      expect(ledger).toBe(landed);
      const grnRows = await prisma.accountingOutbox.findMany({
        where: { businessId },
        select: { docType: true, docId: true, version: true },
      });
      expect(grnRows.map((o) => o.docType)).toEqual([
        'goods_receipt',
        'goods_receipt',
        'goods_receipt',
      ]);
      expect(new Set(grnRows.map((o) => o.docId))).toEqual(new Set(receiptIds));
      await expect(
        prisma.$executeRaw`UPDATE "purchase_receipts" SET "landed_value" = "landed_value" + 1 WHERE "id" = ${receiptIds[0]}`,
      ).rejects.toThrow(/purchase_receipts_landed_value_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_receipts" SET "kind" = 'direct' WHERE "id" = ${receiptIds[0]}`,
      ).rejects.toThrow(/purchase_receipts_kind_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_receipt_lines" SET "landed_cost" = -1 WHERE "receipt_id" = ${receiptIds[0]}`,
      ).rejects.toThrow(/purchase_receipt_lines_landed_check/);
    });

    it('8. PB-0001 bills GRN-0001 + GRN-0002 and the charges: matched, posted, M revalued, one outbox row', async () => {
      const billable = await bills.billable(businessId, supplierId);
      const g1 = billable.receipts.find((r) => r.grnNumber === 'GRN-0001')!;
      const g2 = billable.receipts.find((r) => r.grnNumber === 'GRN-0002')!;
      expect(g1.charges).toBe('780.00');
      expect(g1.chargesBilled).toBe(false);
      const line = (r: typeof g1, itemId: string) =>
        r.lines.find((l) => l.inventoryItemId === itemId)!;
      expect(line(g1, stock.L)).toMatchObject({
        qty: '6.000',
        unbilledQty: '6.000',
        refUnitPrice: '900.0000',
      });
      const res = await bills.create(
        businessId,
        {
          supplierId,
          supplierInvoiceNo: `PT/${run}/118`,
          supplierInvoiceDate: INV1,
          lines: [
            {
              kind: 'goods',
              receiptLineId: line(g1, stock.M).receiptLineId,
              quantity: 20,
              unitPrice: 910,
            },
            {
              kind: 'goods',
              receiptLineId: line(g1, stock.L).receiptLineId,
              quantity: 6,
              unitPrice: 900,
            },
            {
              kind: 'goods',
              receiptLineId: line(g2, stock.L).receiptLineId,
              quantity: 4,
              unitPrice: 900,
            },
            { kind: 'charges', receiptId: g1.receiptId, unitPrice: 780 },
          ],
          idempotencyKey: `golden-erp-${run}-bill-1`,
        },
        MGR,
      );
      const b = res.bill;
      billIds.push(b.id);
      expect(b).toMatchObject({
        billNumber: 'PB-0001',
        status: 'posted',
        matchStatus: 'matched',
        supplyType: 'intra',
        financialYear: BILL_FY,
        dueDate: DUE1,
        taxableAmount: '27980.00',
        cgstAmount: '699.50',
        sgstAmount: '699.50',
        igstAmount: '0.00',
        totalAmount: '29379.00',
        itcCgst: '699.50',
        itcSgst: '699.50',
        itcBlocked: '0.00',
        grnValue: '27780.00',
        varianceAmount: '200.00',
        revaluedAmount: '200.00',
        varianceAccountAmount: '0.00',
        grnNumbers: ['GRN-0001', 'GRN-0002'],
      });
      // (25 × 922 + 200) / 25.
      expect((await item('M')).avgCostBase.toFixed(6)).toBe('930.000000');
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId, docType: 'purchase_bill' },
      });
      expect(outbox.map((o) => [o.docType, o.docId, o.version])).toEqual([
        ['purchase_bill', b.id, 1],
      ]);
      // A retry posts nothing twice.
      const again = await bills.create(
        businessId,
        {
          supplierId,
          supplierInvoiceNo: `PT/${run}/118`,
          supplierInvoiceDate: INV1,
          lines: [
            {
              kind: 'goods',
              receiptLineId: line(g1, stock.M).receiptLineId,
              quantity: 20,
              unitPrice: 910,
            },
            {
              kind: 'goods',
              receiptLineId: line(g1, stock.L).receiptLineId,
              quantity: 6,
              unitPrice: 900,
            },
            {
              kind: 'goods',
              receiptLineId: line(g2, stock.L).receiptLineId,
              quantity: 4,
              unitPrice: 900,
            },
            { kind: 'charges', receiptId: g1.receiptId, unitPrice: 780 },
          ],
          idempotencyKey: `golden-erp-${run}-bill-1`,
        },
        MGR,
      );
      expect(again.idempotentReplay).toBe(true);
      expect(
        await prisma.stockTransaction.count({
          where: { businessId, kind: 'revalue' },
        }),
      ).toBe(1);
    });

    it('9. the same supplier invoice number in the same year is refused', async () => {
      const g3 = (await bills.billable(businessId, supplierId)).receipts.find(
        (r) => r.grnNumber === 'GRN-0003',
      )!;
      await expect(
        bills.create(
          businessId,
          {
            supplierId,
            supplierInvoiceNo: ` pt/${run}/118 `,
            supplierInvoiceDate: INV2,
            lines: [
              {
                kind: 'goods',
                receiptLineId: g3.lines[0].receiptLineId,
                quantity: 5,
                unitPrice: 880,
              },
            ],
          },
          MGR,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'PURCHASE_BILL_DUPLICATE_INVOICE',
          details: { billNumber: 'PB-0001' },
        },
      });
    });

    it('10. a bill above the direct GRN’s price is held; the owner’s release posts it', async () => {
      const g3 = (await bills.billable(businessId, supplierId)).receipts.find(
        (r) => r.grnNumber === 'GRN-0003',
      )!;
      const { bill: held } = await bills.create(
        businessId,
        {
          supplierId,
          supplierInvoiceNo: `PT/${run}/131`,
          supplierInvoiceDate: INV2,
          lines: [
            {
              kind: 'goods',
              receiptLineId: g3.lines[0].receiptLineId,
              quantity: 5,
              unitPrice: 950,
            },
          ],
        },
        MGR,
      );
      billIds.push(held.id);
      expect(held).toMatchObject({
        billNumber: 'PB-0002',
        status: 'held',
        matchStatus: 'mismatch',
        revaluedAmount: '0.00',
      });
      expect(held.lines[0]).toMatchObject({
        matchStatus: 'price_over',
        refUnitPrice: '880.0000',
      });
      expect((await item('M')).avgCostBase.toFixed(6)).toBe('930.000000');
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, docType: 'purchase_bill' },
        }),
      ).toBe(1);
      await expect(
        bills.release(businessId, held.id, 'agreed', MGR),
      ).rejects.toMatchObject({
        response: { code: 'ROLE_REQUIRED' },
      });
      const { bill: posted } = await bills.release(
        businessId,
        held.id,
        'Supplier’s new price list, agreed',
        OWNER,
      );
      expect(posted).toMatchObject({
        status: 'posted',
        totalAmount: '4987.50',
        varianceAmount: '350.00',
        revaluedAmount: '350.00',
        release: { by: ownerId, note: 'Supplier’s new price list, agreed' },
      });
      // (25 × 930 + 350) / 25.
      expect((await item('M')).avgCostBase.toFixed(6)).toBe('944.000000');
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, docType: 'purchase_bill' },
        }),
      ).toBe(2);
    });

    it('11. stock value = Σ ledger value; everything received is billed; the bill CHECKs hold', async () => {
      const [{ ledger }] = await prisma.$queryRaw<{ ledger: string }[]>`
      SELECT coalesce(sum("value"), 0)::text AS ledger FROM "stock_transactions"
       WHERE "business_id" = ${businessId} AND "kind" IN ('receive', 'revalue')`;
      const [{ held }] = await prisma.$queryRaw<{ held: string }[]>`
      SELECT round(sum("stock_base" * "avg_cost_base"), 2)::text AS held FROM "inventory_items"
       WHERE "business_id" = ${businessId}`;
      // 32,230 received + 200 + 350 revalued = M 25 × 944 + L 10 × 918.
      expect(ledger).toBe('32780.00');
      expect(held).toBe(ledger);
      const [{ open }] = await prisma.$queryRaw<{ open: number }[]>`
      SELECT count(*)::int AS open FROM "purchase_receipt_lines"
       WHERE "business_id" = ${businessId} AND "billed_qty" <> "qty"`;
      expect(open).toBe(0);
      const left = await bills.billable(businessId, supplierId);
      expect(
        left.receipts.map((r) => [r.grnNumber, r.charges, r.lines.length]),
      ).toEqual([['GRN-0003', '50.00', 0]]);
      const [{ owed }] = await prisma.$queryRaw<{ owed: string }[]>`
      SELECT sum("total_amount")::text AS owed FROM "purchase_bills"
       WHERE "business_id" = ${businessId} AND "status" = 'posted'`;
      expect(owed).toBe('34366.50');
      await expect(
        prisma.$executeRaw`UPDATE "purchase_bills" SET "total_amount" = "total_amount" + 1 WHERE "id" = ${billIds[0]}`,
      ).rejects.toThrow(/purchase_bills_total_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_bills" SET "itc_cgst" = 0 WHERE "id" = ${billIds[0]}`,
      ).rejects.toThrow(/purchase_bills_itc_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_bills" SET "revalued_amount" = 0 WHERE "id" = ${billIds[0]}`,
      ).rejects.toThrow(/purchase_bills_variance_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_bill_lines" SET "itc_eligible" = false WHERE "bill_id" = ${billIds[0]}`,
      ).rejects.toThrow(/purchase_bill_lines_itc_check/);
    });

    it('12. RX-06: 3 kurta M back on PB-0001: debit note D000001, heads + ITC reversed, stock at landed + revaluation share', async () => {
      const returnable = await returns.returnable(businessId, {
        billId: billIds[0],
      });
      const mLine = returnable.bills[0].lines.find(
        (l) => l.inventoryItemId === stock.M,
      )!;
      expect(mLine).toMatchObject({
        returnableStock: '20.000',
        returnableDamaged: '0.000',
        unitPrice: '910.0000',
      });
      mBillLineId = mLine.billLineId;
      const body = {
        supplierId,
        billId: billIds[0],
        reasonCode: 'defective' as const,
        note: 'Torn seams on three pieces',
        lines: [{ billLineId: mBillLineId, quantity: 3 }],
        idempotencyKey: `golden-erp-${run}-dn-1`,
      };
      const { purchaseReturn: r } = await returns.create(businessId, body, MGR);
      returnIds.push(r.id);
      expect(r.debitNoteNumber).toBe(`${DN}/D000001`);
      expect(r).toMatchObject({
        kind: 'bill',
        debitNoteFinancialYear: TODAY_FY,
        bill: { id: billIds[0], billNumber: 'PB-0001' },
        againstInvoiceNo: `PT/${run}/118`,
        againstInvoiceDate: INV1,
        supplyType: 'intra',
        taxableAmount: '2730.00',
        cgstAmount: '68.25',
        sgstAmount: '68.25',
        igstAmount: '0.00',
        totalAmount: '2866.50',
        itcReversalCgst: '68.25',
        itcReversalSgst: '68.25',
        // 3 × 930 landed + 3 × ₹10 of PB-0001's revaluation.
        stockValue: '2820.00',
        revaluationReversed: '30.00',
        // The freight on the returned pieces isn't recovered.
        varianceAccountAmount: '-90.00',
      });
      // (25 × 944 − 2,820) / 22.
      const m = await item('M');
      expect([m.stockBase.toFixed(3), m.avgCostBase.toFixed(6)]).toEqual([
        '22.000',
        '944.545455',
      ]);
      const ledger = await prisma.stockTransaction.findMany({
        where: { businessId, kind: 'purchase_return' },
        select: { value: true, qtyBase: true, sourceType: true },
      });
      expect(
        ledger.map((l) => [
          l.value.toFixed(2),
          l.qtyBase.toFixed(3),
          l.sourceType,
        ]),
      ).toEqual([['-2820.00', '-3.000', 'purchase_return_line']]);
      const outbox = await prisma.accountingOutbox.findMany({
        where: { businessId, docType: 'debit_note' },
      });
      expect(outbox.map((o) => [o.docId, o.version])).toEqual([[r.id, 1]]);
      // A retry posts nothing twice.
      const again = await returns.create(businessId, body, MGR);
      expect(again.idempotentReplay).toBe(true);
      expect(
        await prisma.stockTransaction.count({
          where: { businessId, kind: 'purchase_return' },
        }),
      ).toBe(1);
      const pdf = await returns.pdfFor(businessId, r.id);
      expect(pdf.filename).toBe(`${DN}-D000001.pdf`);
      expect(pdf.buffer.subarray(0, 4).toString()).toBe('%PDF');
    });

    it('13. more than is left is refused (no number taken); all of PB-0002 goes back exactly', async () => {
      await expect(
        returns.create(
          businessId,
          {
            supplierId,
            billId: billIds[0],
            reasonCode: 'excess',
            lines: [{ billLineId: mBillLineId, quantity: 18 }],
          },
          MGR,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'PURCHASE_RETURN_QTY_EXCEEDED',
          details: { returnable: '17.000' },
        },
      });
      const pb2 = (await returns.returnable(businessId, { billId: billIds[1] }))
        .bills[0];
      const { purchaseReturn: r } = await returns.create(
        businessId,
        {
          supplierId,
          billId: billIds[1],
          reasonCode: 'quality',
          lines: [{ billLineId: pb2.lines[0].billLineId, quantity: 5 }],
        },
        MGR,
      );
      returnIds.push(r.id);
      // The refused return used no number: the series has no gap.
      expect(r.debitNoteNumber).toBe(`${DN}/D000002`);
      expect(r).toMatchObject({
        taxableAmount: '4750.00',
        cgstAmount: '118.75',
        sgstAmount: '118.75',
        totalAmount: '4987.50',
        // 5 × 890 landed + PB-0002's whole ₹350 revaluation.
        stockValue: '4800.00',
        revaluationReversed: '350.00',
        varianceAccountAmount: '-50.00',
      });
      const line = await prisma.purchaseBillLine.findFirstOrThrow({
        where: { businessId, id: pb2.lines[0].billLineId },
      });
      // Returned in full: the counters equal the line.
      expect([
        line.returnedStockQty.toFixed(3),
        line.returnedTaxable.toFixed(2),
        line.returnedCgst.toFixed(2),
        line.returnedRevalued.toFixed(2),
      ]).toEqual(['5.000', '4750.00', '118.75', '350.00']);
      expect((await item('M')).stockBase.toFixed(3)).toBe('17.000');
    });

    it('14. billed goods go back on their bill; unbilled stock goes back without one at the moving average, no GST', async () => {
      // Kurta L is on PB-0001: a return without a bill is refused (else the
      // same pieces could go back twice, once with GST reversed).
      await expect(
        returns.create(
          businessId,
          {
            supplierId,
            reasonCode: 'defective',
            note: 'Dye run',
            lines: [{ inventoryItemId: stock.L, quantity: 1 }],
          },
          MGR,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'PURCHASE_RETURN_LINE_INVALID',
          details: { reason: 'billed', billNumber: 'PB-0001' },
        },
      });
      // Hangers came in as opening stock (no bill): 50 at ₹12.
      hangerId = randomUUID();
      await prisma.inventoryItem.create({
        data: {
          id: hangerId,
          businessId,
          name: 'Hanger',
          sku: `GK-HANGER-${run}`,
          category: 'retail',
          kind: 'retail',
          currentStock: 0,
          minimumStock: 0,
          unit: 'piece',
          costPerUnit: 0,
          totalValue: 0,
          baseUnit: 'pc',
          displayUnit: 'piece',
        },
      });
      await prisma.$transaction((tx) =>
        postMovements(tx, businessId, [
          {
            inventoryItemId: hangerId,
            kind: 'add',
            qtyBase: new Prisma.Decimal(50),
            unitCostBase: new Prisma.Decimal(12),
            sourceType: 'manual',
            performedBy: 'Meera',
          },
        ]),
      );
      const body = {
        supplierId,
        reasonCode: 'defective' as const,
        lines: [{ inventoryItemId: hangerId, quantity: 5 }],
      };
      await expect(returns.create(businessId, body, MGR)).rejects.toMatchObject(
        { response: { code: 'PURCHASE_RETURN_REASON_REQUIRED' } },
      );
      const { purchaseReturn: r } = await returns.create(
        businessId,
        { ...body, note: 'Bent hooks, supplier agreed by phone' },
        MGR,
      );
      returnIds.push(r.id);
      expect(r).toMatchObject({
        debitNoteNumber: `${DN}/D000003`,
        kind: 'stock',
        bill: null,
        supplyType: null,
        taxableAmount: '60.00',
        cgstAmount: '0.00',
        totalAmount: '60.00',
        stockValue: '60.00',
        varianceAccountAmount: '0.00',
      });
      const h = await prisma.inventoryItem.findFirstOrThrow({
        where: { id: hangerId, businessId },
        select: { stockBase: true, avgCostBase: true },
      });
      expect([h.stockBase.toFixed(3), h.avgCostBase.toFixed(6)]).toEqual([
        '45.000',
        '12.000000',
      ]);
    });

    it('15. stock value = Σ ledger; payable down by the debit notes; the CHECKs hold', async () => {
      const [{ ledger }] = await prisma.$queryRaw<{ ledger: string }[]>`
      SELECT coalesce(sum("value"), 0)::text AS ledger FROM "stock_transactions"
       WHERE "business_id" = ${businessId}
         AND "kind" IN ('receive', 'revalue', 'add', 'purchase_return')`;
      const [{ held }] = await prisma.$queryRaw<{ held: string }[]>`
      SELECT round(sum("stock_base" * "avg_cost_base"), 2)::text AS held FROM "inventory_items"
       WHERE "business_id" = ${businessId}`;
      // 32,780 − 2,820 − 4,800 + 600 hangers − 60.
      expect(ledger).toBe('25700.00');
      expect(held).toBe(ledger);
      const [{ owed }] = await prisma.$queryRaw<{ owed: string }[]>`
      SELECT ((SELECT sum("total_amount") FROM "purchase_bills"
                WHERE "business_id" = ${businessId} AND "status" = 'posted')
            - (SELECT sum("total_amount") FROM "purchase_returns"
                WHERE "business_id" = ${businessId}))::text AS owed`;
      // 34,366.50 − 2,866.50 − 4,987.50 − 60.00.
      expect(owed).toBe('26452.50');
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, docType: 'debit_note' },
        }),
      ).toBe(3);
      const notes = await prisma.purchaseReturn.findMany({
        where: { businessId },
        orderBy: { debitNoteNumber: 'asc' },
        select: { debitNoteNumber: true },
      });
      expect(notes.map((n) => n.debitNoteNumber)).toEqual([
        `${DN}/D000001`,
        `${DN}/D000002`,
        `${DN}/D000003`,
      ]);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_returns" SET "total_amount" = "total_amount" + 1 WHERE "id" = ${returnIds[0]}`,
      ).rejects.toThrow(/purchase_returns_total_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_returns" SET "stock_value" = "stock_value" + 1 WHERE "id" = ${returnIds[0]}`,
      ).rejects.toThrow(/purchase_returns_value_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_bill_lines" SET "returned_stock_qty" = "matched_qty" + 1 WHERE "id" = ${mBillLineId}`,
      ).rejects.toThrow(/purchase_bill_lines_returned_check/);
      await expect(
        prisma.$executeRaw`UPDATE "purchase_returns" SET "note" = NULL WHERE "id" = ${returnIds[2]}`,
      ).rejects.toThrow(/purchase_returns_reason_check/);
    });

    it('16. books: a sale and the freight bill project; the trial balance balances (RX-28)', async () => {
      await prisma.businessUser.upsert({
        where: { businessId_userId: { businessId, userId: ownerId } },
        create: { businessId, userId: ownerId, role: 'restaurant_owner' },
        update: {},
      });
      const s = goldenServices(prisma);
      const now = new Date();
      const quota = orderQuotaHintOf(
        await resolveEntitlement(prisma, businessId, now),
        now,
      );
      // One kurta M at 2,400 + 5 % GST, paid in cash.
      const sale = (await s.orders.createOrder(
        businessId,
        ownerId,
        'Omkar',
        {
          orderType: 'counter',
          idempotencyKey: `golden-erp-${run}-sale`,
          items: [
            {
              menuItemId: 'm-kurta',
              variantId: variantIds.M,
              name: 'Linen kurta',
              quantity: 1,
              basePrice: 2400,
            },
          ],
          settle: { payments: [{ method: 'cash', amount: 2520 }] },
        } as never,
        { actorRole: 'restaurant_owner', quota },
      )) as any;
      expect(sale.order.paymentStatus).toBe('paid');
      const category = await prisma.expenseCategory.create({
        data: { businessId, name: 'Freight', color: '#000000' },
      });
      const expenses = new ExpenseService(prisma);
      const freight = await expenses.create(
        businessId,
        {
          categoryId: category.id,
          title: 'Carrier freight',
          amount: 590,
          taxAmount: 90,
          expenseDate: formatDateOnlyInTz(now, 'Asia/Kolkata'),
          paymentMethod: 'cash',
        } as never,
        ownerId,
        undefined,
        'restaurant_owner',
      );
      await expenses.markAsPaid(businessId, freight.id, ownerId);
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, {
          businessId,
          onError: (k, e) => {
            throw new Error(
              `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
            );
          },
        });
        if (t.units === 0) break;
      }
      const left = await prisma.accountingOutbox.findMany({
        where: { businessId, projectedAt: null },
        select: { docType: true },
      });
      expect(
        left.filter((r) =>
          (PROJECTED_DOC_TYPES as readonly string[]).includes(r.docType),
        ),
      ).toEqual([]);
      const tb = await new LedgerService(prisma).trialBalance(businessId, {
        asOf: formatDateOnlyInTz(
          new Date(now.getTime() + 86_400_000),
          'Asia/Kolkata',
        ),
      });
      expect(tb.balanced).toBe(true);
      const bal = (code: string) => {
        const r = tb.rows.find((x) => x.account.code === code);
        return r ? Number((r.debit - r.credit).toFixed(2)) + 0 : 0;
      };
      expect(bal('cash')).toBe(2520 - 590);
      expect(bal('sales.gst.5')).toBe(-2400);
      expect(bal('tax.output.cgst.2.5') + bal('tax.output.sgst.2.5')).toBe(
        -120,
      );
      expect(bal('debtors')).toBe(0);
      expect(bal('tax.input')).toBe(90);
      const again = await projector.rebuildBusiness(businessId, {
        apply: true,
      });
      expect(again).toMatchObject({ posted: 0, reversed: 0 });
    });

    it('17. RX-07: opening locked; a part payment on PB-0001; over-allocation refused; a retry pays once', async () => {
      const suppliers = new SupplierService(prisma);
      await expect(
        suppliers.update(businessId, supplierId, { openingBalance: 500 }, MGR),
      ).rejects.toMatchObject({ response: { code: 'PAYABLE_OPENING_LOCKED' } });
      // PB-0001: 29,379.00 − D000001 2,866.50 = 26,512.50 still owed.
      await expect(
        payments.create(
          businessId,
          {
            supplierId,
            amount: 30000,
            method: 'bank_transfer',
            allocations: [
              { target: 'bill', billId: billIds[0], amount: 26512.51 },
            ],
          },
          MGR,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'VENDOR_PAYMENT_OVER_ALLOCATED',
          details: { outstanding: '26512.50' },
        },
      });
      const body = {
        supplierId,
        amount: 10000,
        method: 'bank_transfer' as const,
        reference: `UTR${run}`,
        allocations: [
          { target: 'bill' as const, billId: billIds[0], amount: 10000 },
        ],
        idempotencyKey: `golden-erp-${run}-vp-1`,
      };
      const { payment } = await payments.create(businessId, body, MGR);
      paymentIds.push(payment.id);
      expect(payment).toMatchObject({
        paymentNumber: 'VP-0001',
        method: 'bank_transfer',
        paidFrom: 'bank',
        amount: '10000.00',
        allocatedAmount: '10000.00',
        unallocatedAmount: '0.00',
        currency: 'INR',
        allocations: [
          { target: 'bill', billNumber: 'PB-0001', amount: '10000.00' },
        ],
      });
      const again = await payments.create(businessId, body, MGR);
      expect(again).toMatchObject({
        idempotentReplay: true,
        payment: { id: payment.id },
      });
      expect(await prisma.vendorPayment.count({ where: { businessId } })).toBe(
        1,
      );
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, docType: 'vendor_payment', docId: payment.id },
        }),
      ).toBe(1);
      const pb1 = await prisma.purchaseBill.findFirstOrThrow({
        where: { id: billIds[0], businessId },
        select: { paidAmount: true },
      });
      expect(pb1.paidAmount.toFixed(2)).toBe('10000.00');
    });

    it('18. an advance kept unallocated; ageing as of today: buckets − credits = the payable', async () => {
      const { payment } = await payments.create(
        businessId,
        {
          supplierId,
          amount: 20000,
          method: 'upi',
          reference: `UPI${run}`,
          allocations: [],
          idempotencyKey: `golden-erp-${run}-vp-2`,
        },
        MGR,
      );
      paymentIds.push(payment.id);
      expect(payment).toMatchObject({
        paymentNumber: 'VP-0002',
        allocatedAmount: '0.00',
        unallocatedAmount: '20000.00',
      });
      const today = formatDateOnlyInTz(new Date(), 'Asia/Kolkata');
      const list = await payables.list(businessId, { limit: 50, offset: 0 });
      expect(list.asOf).toBe(today);
      const row = list.suppliers.find((r) => r.supplier.id === supplierId)!;
      // 26,452.50 owed − 30,000 paid.
      expect(row).toMatchObject({
        opening: '0.00',
        billed: '34366.50',
        returned: '7914.00',
        paid: '30000.00',
        balance: '-3547.50',
        open: '16512.50',
        // the advance 20,000 + D000003 60 (no bill)
        credit: '20060.00',
      });
      const days = Math.round(
        (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${DUE1}T00:00:00Z`)) /
          86_400_000,
      );
      const bucket = payableAgeingBucket(days);
      expect(row.ageing[bucket]).toBe('16512.50');
      expect(row.oldestDue).toBe(DUE1);
      expect(list.totals[0]).toMatchObject({
        currency: 'INR',
        suppliers: 1,
        balance: '-3547.50',
      });
      const detail = await payables.supplierDetail(businessId, supplierId);
      expect(
        detail.openItems.map((i) => [i.billNumber, i.outstanding, i.bucket]),
      ).toEqual([['PB-0001', '16512.50', bucket]]);
      expect(detail.advances).toEqual([
        expect.objectContaining({
          paymentNumber: 'VP-0002',
          unallocated: '20000.00',
        }),
      ]);
      const credit = await payables.list(businessId, {
        filter: 'credit',
        limit: 50,
        offset: 0,
      });
      expect(credit.total).toBe(1);
      const owing = await payables.list(businessId, {
        filter: 'owing',
        limit: 50,
        offset: 0,
      });
      expect(owing.total).toBe(0);
    });

    it('19. the advance applied oldest-first pays PB-0001 in full; a retry applies once; the CHECKs hold', async () => {
      const apply = { idempotencyKey: `golden-erp-${run}-apply-1` };
      const { payment } = await payments.apply(
        businessId,
        paymentIds[1],
        apply,
        MGR,
      );
      expect(payment).toMatchObject({
        allocatedAmount: '16512.50',
        unallocatedAmount: '3487.50',
        allocations: [{ billNumber: 'PB-0001', amount: '16512.50' }],
      });
      const again = await payments.apply(businessId, paymentIds[1], apply, MGR);
      expect(again.idempotentReplay).toBe(true);
      expect(again.payment.allocatedAmount).toBe('16512.50');
      // Nothing is left to apply it to (PB-0002 was returned in full).
      await expect(
        payments.apply(businessId, paymentIds[1], {}, MGR),
      ).rejects.toMatchObject({
        response: { details: { reason: 'nothing' } },
      });
      const pb1 = await prisma.purchaseBill.findFirstOrThrow({
        where: { id: billIds[0], businessId },
        select: { paidAmount: true },
      });
      expect(pb1.paidAmount.toFixed(2)).toBe('26512.50');
      await expect(
        prisma.$executeRaw`UPDATE "purchase_bills" SET "paid_amount" = "total_amount" + 1 WHERE "id" = ${billIds[0]}`,
      ).rejects.toThrow(/purchase_bills_paid_check/);
      await expect(
        prisma.$executeRaw`UPDATE "vendor_payments" SET "allocated_amount" = "amount" + 1 WHERE "id" = ${paymentIds[1]}`,
      ).rejects.toThrow(/vendor_payments_amount_check/);
      const row = (await payables.list(businessId, { limit: 50, offset: 0 }))
        .suppliers[0];
      expect(row).toMatchObject({
        balance: '-3547.50',
        open: '0.00',
        credit: '3547.50',
        overdue: '0.00',
      });
    });

    it('20. the statement closes at the payable; brought forward with a start; the PDF renders', async () => {
      const st = await payables.statement(businessId, supplierId, {});
      expect(st.rows.map((r) => [r.kind, r.credit, r.debit])).toEqual([
        ['bill', '29379.00', '0.00'],
        ['bill', '4987.50', '0.00'],
        ['debit_note', '0.00', '2866.50'],
        ['debit_note', '0.00', '4987.50'],
        ['debit_note', '0.00', '60.00'],
        ['payment', '0.00', '10000.00'],
        ['payment', '0.00', '20000.00'],
      ]);
      expect(st.rows.map((r) => r.balance)).toEqual([
        '29379.00',
        '34366.50',
        '31500.00',
        '26512.50',
        '26452.50',
        '16452.50',
        '-3547.50',
      ]);
      expect(st).toMatchObject({
        broughtForward: '0.00',
        totalCredit: '34366.50',
        totalDebit: '37914.00',
        closing: '-3547.50',
      });
      const today = formatDateOnlyInTz(new Date(), 'Asia/Kolkata');
      const later = await payables.statement(businessId, supplierId, {
        from: INV2,
        to: today,
      });
      expect(later.broughtForward).toBe('29379.00');
      expect(later.closing).toBe('-3547.50');
      await expect(
        payables.statement(businessId, supplierId, {
          from: INV2,
          to: INV1,
        }),
      ).rejects.toMatchObject({ response: { code: 'PAYABLE_RANGE_INVALID' } });
      const pdf = await payables.statementPdf(businessId, supplierId, {});
      expect(pdf.buffer.subarray(0, 4).toString()).toBe('%PDF');
      expect(pdf.filename).toMatch(/^Statement-Pune-Textiles-/);
    });

    it('21. RX-29 books after bill → debit note → payment: balanced; stock in hand = stock value; the supplier sub-ledger = the payable; GRNI = the unbilled freight', async () => {
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, {
          businessId,
          onError: (k, e) => {
            throw new Error(
              `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
            );
          },
        });
        if (t.units === 0) break;
      }
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, projectedAt: null },
        }),
      ).toBe(0);
      const books = new LedgerService(prisma);
      const asOf = formatDateOnlyInTz(
        new Date(Date.now() + 86_400_000),
        'Asia/Kolkata',
      );
      const tb = await books.trialBalance(businessId, { asOf });
      expect(tb.balanced).toBe(true);
      const bal = (code: string) => {
        const r = tb.rows.find((x) => x.account.code === code);
        return r ? Number((r.debit - r.credit).toFixed(2)) + 0 : 0;
      };
      // Stock in hand = Σ stock ledger value, and the valuation report.
      const [{ ledger, valuation }] = await prisma.$queryRaw<
        { ledger: string; valuation: string }[]
      >`
        SELECT
          (SELECT coalesce(sum("value"), 0) FROM "stock_transactions" WHERE "business_id" = ${businessId})::text AS ledger,
          (SELECT coalesce(sum(round(greatest("stock_base", 0) * "avg_cost_base", 2)), 0)
             FROM "inventory_items" WHERE "business_id" = ${businessId})::text AS valuation`;
      expect(bal('inventory').toFixed(2)).toBe(Number(ledger).toFixed(2));
      expect(Math.abs(Number(ledger) - Number(valuation))).toBeLessThan(0.05);
      // The sale's cost at WAC is in COGS.
      expect(bal('cogs')).toBeGreaterThan(0);
      // Creditors by supplier = the statement's closing payable (an advance:
      // the supplier is in debit).
      const sub = await prisma.$queryRaw<{ net: string }[]>`
        SELECT coalesce(sum(l."debit" - l."credit"), 0)::text AS net
        FROM "journal_lines" l
        JOIN "ledger_accounts" a ON a."id" = l."account_id" AND a."business_id" = l."business_id"
        WHERE l."business_id" = ${businessId} AND a."code" = 'creditors'
          AND l."party_type" = 'supplier' AND l."party_id" = ${supplierId}`;
      expect(Number(sub[0].net).toFixed(2)).toBe('3547.50');
      expect(bal('creditors')).toBe(3547.5);
      // GRNI: everything received is billed except GRN-0003's freight.
      const grn3 = await prisma.purchaseReceipt.findFirstOrThrow({
        where: { id: receiptIds[2], businessId },
        select: { freightAmount: true, otherCharges: true },
      });
      expect(bal('grni')).toBe(
        -Number(grn3.freightAmount.plus(grn3.otherCharges).toFixed(2)),
      );
      // Paid by bank (10,000) and UPI from the bank (20,000).
      expect(bal('bank')).toBe(-30000);
      // The ledger statement for the supplier closes at the same figure.
      const accounts = await books.accounts(businessId);
      const creditors = accounts.accounts.find((a) => a.code === 'creditors')!;
      const st = await books.statement(businessId, creditors.id, {
        from: '2026-01-01',
        to: asOf,
        partyType: 'supplier',
        partyId: supplierId,
      });
      expect(st.closing).toBe(3547.5);
      expect(
        await projector.rebuildBusiness(businessId, { apply: true }),
      ).toMatchObject({ posted: 0, reversed: 0 });
    });

    it('22. RX-27: GSTR-3B outward = GSTR-1; ITC from the bills, reversal from the debit notes; the register', async () => {
      // The outlet registers its GSTIN now (GSTR-1/3B need a valid one).
      const own = `27AAPFG1234K1Z`;
      const ownGstin = own + gstinCheckCharacter(own);
      const biz = await prisma.business.findUniqueOrThrow({
        where: { id: businessId },
        select: { settings: true },
      });
      const settings = biz.settings as { tax: Record<string, unknown> };
      await prisma.business.update({
        where: { id: businessId },
        data: {
          settings: {
            ...settings,
            tax: { ...settings.tax, registrationNumber: ownGstin },
          } as never,
        },
      });
      const month = formatDateOnlyInTz(new Date(), 'Asia/Kolkata').slice(0, 7);
      const tax = new TaxService(prisma);
      const gstr1 = new Gstr1Service(prisma, tax);
      const gstr3b = new Gstr3bService(prisma, gstr1);
      const g1 = (await gstr1.build(businessId, ownerId, month)).summary;
      const s = await gstr3b.summary(businessId, ownerId, month);

      // 3B = 1: the counter sale (2,400 at 5 %), to the paisa.
      expect(s.reconciliation.matches).toBe(true);
      expect(s.table31.a).toMatchObject({
        taxableValue: g1.net.taxableValue,
        igst: g1.net.igst,
        cgst: g1.net.cgst,
        sgst: g1.net.sgst,
      });
      expect(g1.net.cgst).toBe(60);
      expect(s.table31.c.taxableValue).toBe(0);

      // ITC from the bills (all posted today), reversals from the notes.
      const bills = await prisma.purchaseBill.findMany({
        where: { businessId, status: 'posted' },
        select: { itcCgst: true, itcSgst: true, itcIgst: true },
      });
      const notes = await prisma.purchaseReturn.findMany({
        where: { businessId },
        select: {
          debitNoteNumber: true,
          itcReversalCgst: true,
          itcReversalSgst: true,
        },
      });
      const sum = (xs: Prisma.Decimal[]) =>
        xs.reduce((a, b) => a.plus(b), new Prisma.Decimal(0)).toNumber();
      expect(bills.length).toBeGreaterThanOrEqual(2);
      expect(s.table4.available.allOther.cgst).toBe(
        sum(bills.map((b) => b.itcCgst)),
      );
      expect(s.table4.available.allOther.sgst).toBe(
        sum(bills.map((b) => b.itcSgst)),
      );
      expect(s.table4.reversed.rules.cgst).toBe(0);
      expect(
        notes
          .find((n) => n.debitNoteNumber.endsWith('/D000001'))
          ?.itcReversalCgst.toFixed(2),
      ).toBe('68.25');
      expect(s.table4.reversed.others.cgst).toBe(
        sum(notes.map((n) => n.itcReversalCgst)),
      );
      expect(s.table4.net.cgst).toBe(
        new Prisma.Decimal(s.table4.available.allOther.cgst)
          .minus(s.table4.reversed.others.cgst)
          .toNumber(),
      );
      expect(s.outlets[0]).toMatchObject({
        bills: bills.length,
        debitNotes: notes.length,
        transfersIn: 0,
      });

      // 6.1: CGST 60 paid from CGST credit, nothing in cash.
      const cg = s.table61.rows.find((r) => r.head === 'cgst')!;
      expect(cg).toMatchObject({ payable: 60, paidInCash: 0 });
      expect(cg.paidByItc.cgst).toBe(60);

      const reg = await gstr3b.registerCsv(businessId, ownerId, month);
      expect(reg.csv).toContain('PB-0001');
      expect(reg.csv).toMatch(/D000001/);
      expect(reg.csv).toContain('27AAPFU0939F1ZV');
      expect(reg.csv.split(/\n/)).toHaveLength(1 + bills.length + notes.length);
      expect(JSON.stringify(s)).not.toContain('27AAPFU0939F1ZV');
    });

    it('23. RX-32 Tally export of the flow: vouchers balance, parties correct, Σ vouchers = journal, re-export identical, audited', async () => {
      const accounting = new AccountingService(prisma);
      const to = formatDateOnlyInTz(
        new Date(Date.now() + 86_400_000),
        'Asia/Kolkata',
      );
      const from = '2026-01-01';
      const actor = { userId: ownerId };
      const made = await accounting.createExport(
        businessId,
        'tally',
        from,
        to,
        actor,
        {
          planChecked: true,
        },
      );
      expect(made).toMatchObject({
        provider: 'tally',
        format: 'xml',
        status: 'ready',
      });
      const file = await accounting.downloadExport(businessId, made.id, actor, {
        provider: 'tally',
      });
      expect(file.mimeType).toBe('application/xml');
      const xml = file.buffer.toString('utf-8');
      const root = parseXml(xml);
      const vouchers = all(root, 'VOUCHER');
      const entries = await prisma.journalEntry.count({
        where: { businessId },
      });
      // One voucher per entry, less the same-day reversals shown as cancellations.
      const sameDayReversals = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM "journal_entries" r
        JOIN "journal_entries" p ON p."id" = r."reverses_entry_id" AND p."business_id" = r."business_id"
        WHERE r."business_id" = ${businessId} AND r."entry_date" = p."entry_date"`;
      expect(vouchers).toHaveLength(entries - sameDayReversals[0].n);
      expect(made.recordCount).toBe(vouchers.length);
      const types = new Set(vouchers.map((v) => v.attrs.VCHTYPE));
      for (const t of ['Sales', 'Purchase', 'Debit Note', 'Payment', 'Journal'])
        expect([t, types.has(t)]).toEqual([t, true]);

      // Every voucher balances; Σ per ledger = the trial balance per head.
      const perLedger = new Map<string, Prisma.Decimal>();
      for (const v of vouchers) {
        let sum = new Prisma.Decimal(0);
        for (const e of v.children.filter(
          (c) => c.tag === 'ALLLEDGERENTRIES.LIST',
        )) {
          const amount = new Prisma.Decimal(childText(e, 'AMOUNT'));
          sum = sum.plus(amount);
          const name = childText(e, 'LEDGERNAME');
          perLedger.set(
            name,
            (perLedger.get(name) ?? new Prisma.Decimal(0)).minus(amount),
          );
        }
        expect([childText(v, 'VOUCHERNUMBER'), sum.toFixed(2)]).toEqual([
          childText(v, 'VOUCHERNUMBER'),
          '0.00',
        ]);
      }
      const tb = await new LedgerService(prisma).trialBalance(businessId, {
        asOf: to,
      });
      const supplierName = `Pune Textiles ${run}`;
      for (const r of tb.rows) {
        const net = (r.debit - r.credit).toFixed(2);
        if (r.account.code === 'creditors') {
          // Creditors are the supplier's own ledger in Tally.
          expect(
            (perLedger.get(supplierName) ?? new Prisma.Decimal(0)).toFixed(2),
          ).toBe(net);
        } else if (r.account.code === 'debtors') {
          expect(
            (
              perLedger.get('Walk-in customers') ?? new Prisma.Decimal(0)
            ).toFixed(2),
          ).toBe(net);
        } else {
          expect([
            r.account.code,
            (perLedger.get(r.account.name) ?? new Prisma.Decimal(0)).toFixed(2),
          ]).toEqual([r.account.code, net]);
        }
      }

      // Parties: the supplier with GSTIN and state; walk-in for the counter sale.
      const ledgers = new Map(
        all(root, 'LEDGER').map((l) => [l.attrs.NAME, l] as const),
      );
      const sup = ledgers.get(supplierName);
      expect(childText(sup, 'PARENT')).toBe('Sundry Creditors');
      expect(childText(sup, 'PARTYGSTIN')).toBe('27AAPFU0939F1ZV');
      expect(childText(sup, 'LEDSTATENAME')).toBe('Maharashtra');
      expect(childText(sup, 'ISBILLWISEON')).toBe('Yes');
      expect(childText(ledgers.get('Walk-in customers'), 'PARENT')).toBe(
        'Sundry Debtors',
      );
      const bill = vouchers.find((v) => v.attrs.VCHTYPE === 'Purchase');
      expect(childText(bill, 'PARTYLEDGERNAME')).toBe(supplierName);
      expect(xml).not.toMatch(/PHONE|EMAIL|ADDRESS/);

      // Idempotent: a second file has the same vouchers (REMOTEID = entry id).
      const again = await accounting.createExport(
        businessId,
        'tally',
        from,
        to,
        actor,
        {
          planChecked: true,
        },
      );
      const second = (
        await accounting.downloadExport(businessId, again.id, actor, {
          provider: 'tally',
        })
      ).buffer.toString('utf-8');
      expect(second).toBe(xml);
      const ids = vouchers.map((v) => v.attrs.REMOTEID);
      expect(new Set(ids).size).toBe(ids.length);
      const journalIds = new Set(
        (
          await prisma.journalEntry.findMany({
            where: { businessId },
            select: { id: true },
          })
        ).map((e) => e.id),
      );
      for (const id of ids) expect(journalIds.has(id)).toBe(true);

      // History and audit.
      const list = await accounting.getExports(businessId, 10, 0, 'tally');
      expect(list.total).toBe(2);
      const audits = await prisma.auditLog.findMany({
        where: { businessId, action: { startsWith: 'finance.accounting' } },
        select: { action: true, details: true },
      });
      expect(audits.length).toBeGreaterThanOrEqual(4);
      expect(JSON.stringify(audits)).toContain('tally');
    });

    it('24. RX-07b: void VP-0001: PB-0001 owes again, payable up, books reversed and balanced, Tally cancels it', async () => {
      const vp1 = paymentIds[0];
      await expect(
        payments.voidPayment(businessId, vp1, '   ', MGR),
      ).rejects.toMatchObject({
        response: { code: 'VENDOR_PAYMENT_VOID_REASON_REQUIRED' },
      });
      const { payment } = await payments.voidPayment(
        businessId,
        vp1,
        'Entered against the wrong bill',
        MGR,
      );
      expect(payment).toMatchObject({
        paymentNumber: 'VP-0001',
        status: 'voided',
        voidReason: 'Entered against the wrong bill',
        unallocatedAmount: '0.00',
        // what it had settled stays visible as history
        allocations: [{ billNumber: 'PB-0001', amount: '10000.00' }],
      });
      expect(payment.voidedAt).toEqual(expect.any(String));
      await expect(
        payments.voidPayment(businessId, vp1, 'again', MGR),
      ).rejects.toMatchObject({
        response: { code: 'VENDOR_PAYMENT_ALREADY_VOIDED' },
      });
      await expect(
        payments.apply(businessId, vp1, {}, MGR),
      ).rejects.toMatchObject({
        response: { code: 'VENDOR_PAYMENT_ALREADY_VOIDED' },
      });
      const pb1 = await prisma.purchaseBill.findFirstOrThrow({
        where: { id: billIds[0], businessId },
        select: { paidAmount: true },
      });
      expect(pb1.paidAmount.toFixed(2)).toBe('16512.50');
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, docType: 'vendor_payment', docId: vp1 },
        }),
      ).toBe(2);
      await expect(
        prisma.$executeRaw`UPDATE "vendor_payments" SET "void_reason" = NULL WHERE "id" = ${vp1}`,
      ).rejects.toThrow(/vendor_payments_void_check/);

      // Payables: −3,547.50 + 10,000; PB-0001 owes 10,000; the advance stays.
      const row = (await payables.list(businessId, { limit: 50, offset: 0 }))
        .suppliers[0];
      expect(row).toMatchObject({
        paid: '20000.00',
        balance: '6452.50',
        open: '10000.00',
        credit: '3547.50',
      });
      const detail = await payables.supplierDetail(businessId, supplierId);
      expect(
        detail.openItems.map((i) => [i.billNumber, i.outstanding]),
      ).toEqual([['PB-0001', '10000.00']]);
      expect(detail.advances.map((a) => a.paymentNumber)).toEqual(['VP-0002']);
      const st = await payables.statement(businessId, supplierId, {});
      expect(
        st.rows.filter((r) => r.kind === 'payment').map((r) => r.debit),
      ).toEqual(['20000.00']);
      expect(st.closing).toBe('6452.50');
      const listed = await payments.list(businessId, {
        status: 'voided',
        limit: 10,
        offset: 0,
      });
      expect(listed.payments.map((p) => p.paymentNumber)).toEqual(['VP-0001']);

      // Books: the reversal sits beside the posting; everything balances.
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, {
          businessId,
          onError: (k, e) => {
            throw new Error(
              `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
            );
          },
        });
        if (t.units === 0) break;
      }
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, projectedAt: null },
        }),
      ).toBe(0);
      const entries = await prisma.journalEntry.findMany({
        where: { businessId, sourceType: 'vendor_payment', sourceId: vp1 },
        select: {
          id: true,
          kind: true,
          entryDate: true,
          reversesEntryId: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      expect(entries.map((e) => e.kind)).toEqual(['posting', 'reversal']);
      expect(entries[1].reversesEntryId).toBe(entries[0].id);
      expect(entries[1].entryDate.toISOString()).toBe(
        entries[0].entryDate.toISOString(),
      );
      const books = new LedgerService(prisma);
      const asOf = formatDateOnlyInTz(
        new Date(Date.now() + 86_400_000),
        'Asia/Kolkata',
      );
      const tb = await books.trialBalance(businessId, { asOf });
      expect(tb.balanced).toBe(true);
      const bal = (code: string) => {
        const r = tb.rows.find((x) => x.account.code === code);
        return r ? Number((r.debit - r.credit).toFixed(2)) + 0 : 0;
      };
      // The supplier is in credit by the payable now; only VP-0002 left the bank.
      expect(bal('creditors')).toBe(-6452.5);
      expect(bal('bank')).toBe(-20000);
      const sub = await prisma.$queryRaw<{ net: string }[]>`
        SELECT coalesce(sum(l."debit" - l."credit"), 0)::text AS net
        FROM "journal_lines" l
        JOIN "ledger_accounts" a ON a."id" = l."account_id" AND a."business_id" = l."business_id"
        WHERE l."business_id" = ${businessId} AND a."code" = 'creditors'
          AND l."party_type" = 'supplier' AND l."party_id" = ${supplierId}`;
      expect(Number(sub[0].net).toFixed(2)).toBe('-6452.50');
      expect(
        await projector.rebuildBusiness(businessId, { apply: true }),
      ).toMatchObject({ posted: 0, reversed: 0 });

      // Tally: VP-0001's Payment voucher is cancelled in place.
      const accounting = new AccountingService(prisma);
      const actor = { userId: ownerId };
      const made = await accounting.createExport(
        businessId,
        'tally',
        '2026-01-01',
        asOf,
        actor,
        { planChecked: true },
      );
      const xml = (
        await accounting.downloadExport(businessId, made.id, actor, {
          provider: 'tally',
        })
      ).buffer.toString('utf-8');
      const vouchers = all(parseXml(xml), 'VOUCHER');
      const vp1Vouchers = vouchers.filter(
        (v) => childText(v, 'VOUCHERNUMBER') === 'VP-0001',
      );
      expect(vp1Vouchers).toHaveLength(1);
      expect(vp1Vouchers[0].attrs.REMOTEID).toBe(entries[0].id);
      expect(childText(vp1Vouchers[0], 'ISCANCELLED')).toBe('Yes');
      expect(vouchers.some((v) => v.attrs.REMOTEID === entries[1].id)).toBe(
        false,
      );
      expect(
        vouchers.some((v) => childText(v, 'VOUCHERNUMBER') === 'REV-VP-0001'),
      ).toBe(false);
    });

    it('25. RX-31 on account: limit under lock, sale on account, receipt, receivable zero, books balance, Tally party', async () => {
      const s = goldenServices(prisma);
      const tz = 'Asia/Kolkata';
      const today = formatDateOnlyInTz(new Date(), tz);
      const receivables = new ReceivablesService(
        prisma,
        new CashDrawerService(prisma),
        new PdfService(),
        { send: async () => undefined } as never,
      );
      const customer = await prisma.customer.create({
        data: {
          businessId,
          name: `Kavya Stores ${run}`,
          createdBy: ownerId,
          ...buildEncryptedCustomerPii({
            phone: '+919876543210',
            email: null,
            address: null,
            taxId: null,
          }),
        } as never,
      });
      const now = new Date();
      const quota = orderQuotaHintOf(
        await resolveEntitlement(prisma, businessId, now),
        now,
      );
      const sell = (key: string) =>
        s.orders.createOrder(
          businessId,
          ownerId,
          'Omkar',
          {
            orderType: 'counter',
            customerId: customer.id,
            idempotencyKey: `golden-erp-${run}-${key}`,
            items: [
              {
                menuItemId: 'm-kurta',
                variantId: variantIds.M,
                name: 'Linen kurta',
                quantity: 1,
                basePrice: 2400,
              },
            ],
            settle: { payments: [{ method: 'on_account', amount: 2520 }] },
          } as never,
          { actorRole: 'staff', quota },
        );
      const codeOf = async (p: Promise<unknown>) => {
        try {
          await p;
          return 'ok';
        } catch (e) {
          return (e as { response?: { code?: string } }).response?.code;
        }
      };
      const ordersBefore = await prisma.order.count({ where: { businessId } });
      // No credit yet: refused, nothing written.
      expect(await codeOf(sell('oa-none'))).toBe('ON_ACCOUNT_NOT_ENABLED');
      // A limit below the bill: refused under the customer's lock.
      await receivables.updateCredit(
        businessId,
        customer.id,
        { creditLimit: 2000, creditDays: 15 },
        { userId: ownerId, role: USER_ROLES.MANAGER },
      );
      expect(await codeOf(sell('oa-over'))).toBe('ON_ACCOUNT_LIMIT_EXCEEDED');
      expect(await prisma.order.count({ where: { businessId } })).toBe(
        ordersBefore,
      );
      await receivables.updateCredit(
        businessId,
        customer.id,
        { creditLimit: 5000 },
        { userId: ownerId, role: USER_ROLES.MANAGER },
      );
      const sale = (await sell('oa-sale')) as any;
      expect(sale.order.paymentStatus).toBe('paid');
      const order = await prisma.order.findFirstOrThrow({
        where: { id: sale.order.id, businessId },
        select: { invoiceNumber: true, dueDate: true, customerId: true },
      });
      expect(order.invoiceNumber).toBeTruthy();
      const due = new Date(`${today}T00:00:00.000Z`);
      due.setUTCDate(due.getUTCDate() + 15);
      expect(order.dueDate?.toISOString().slice(0, 10)).toBe(
        due.toISOString().slice(0, 10),
      );
      const pay = await prisma.payment.findFirstOrThrow({
        where: { businessId, orderId: sale.order.id },
        select: { id: true, method: true },
      });
      expect(pay.method).toBe('on_account');
      // Drawer variance unaffected: no drawer holds it.
      const sessions = await prisma.cashDrawerSession.findMany({
        where: { businessId },
        select: { cashIn: true },
      });
      expect(JSON.stringify(sessions)).not.toContain(pay.id);
      // Money figures: a receivable, never money received.
      const { summary } = await s.payments.getPaymentSummary(businessId, {
        from: today,
        to: today,
      });
      expect(summary.receivable.onAccount).toBe(2520);
      expect(
        (summary.byMethod as Record<string, { gross: number }>).on_account
          .gross,
      ).toBe(0);
      // sales_daily parity: the rollup's day = the live figures (on-account
      // sales are sales).
      await prisma.$transaction((tx) =>
        recomputeSalesDay(tx as never, businessId, today, tz),
      );
      const rolled = await prisma.salesDaily.aggregate({
        where: { businessId, businessDay: new Date(`${today}T00:00:00.000Z`) },
        _sum: { invoiceCount: true, invoiceValue: true },
      });
      const live = await salesFigures(prisma as never, {
        scope: businessId,
        currency: 'INR',
        window: businessDayWindow(today, tz),
      });
      expect(rolled._sum.invoiceCount).toBe(live.bills);
      expect(Number(rolled._sum.invoiceValue)).toBeCloseTo(live.grossSales, 2);
      // The account: owes the bill, room left = limit − balance.
      const before = await receivables.customerDetail(businessId, customer.id);
      expect(before.receivable).toMatchObject({
        balance: '2520.00',
        available: '2480.00',
        creditLimit: '5000.00',
        creditDays: 15,
      });
      expect(before.openInvoices.map((i) => i.outstanding)).toEqual([
        '2520.00',
      ]);
      // The books at a non-zero balance: the customer's Debtors party = the
      // receivable (then again after a refund back onto the account).
      const projector = new LedgerProjector(prisma);
      const drain = async () => {
        for (let i = 0; i < 10; i++) {
          const t = await projector.drain(500, {
            businessId,
            onError: (k, e) => {
              throw new Error(
                `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
              );
            },
          });
          if (t.units === 0) break;
        }
      };
      const partyBalance = async () => {
        const r = await prisma.$queryRaw<{ net: Prisma.Decimal | null }[]>`
          SELECT sum(l."debit" - l."credit") AS net FROM "journal_lines" l
          JOIN "ledger_accounts" a ON a."id" = l."account_id" AND a."business_id" = l."business_id"
          WHERE l."business_id" = ${businessId} AND a."code" = 'debtors'
            AND l."party_type" = 'customer' AND l."party_id" = ${customer.id}`;
        return Number(r[0].net ?? 0);
      };
      await drain();
      expect(await partyBalance()).toBe(2520);
      // A refund back onto the account (a credit note, no money out).
      await s.payments.processRefund(businessId, pay.id, ownerId, {
        amount: 120,
        refundMethod: 'on_account',
        reason: 'Price adjusted',
        idempotencyKey: `golden-erp-${run}-oa-refund`,
      } as never);
      const mid = await receivables.customerDetail(businessId, customer.id);
      expect(mid.receivable.balance).toBe('2400.00');
      await drain();
      expect(await partyBalance()).toBe(2400);
      // A UPI receipt, allocated oldest-first; a retry replays it.
      const body = {
        customerId: customer.id,
        amount: 2400,
        method: 'upi' as const,
        reference: '123456789012',
        idempotencyKey: `golden-erp-${run}-cr1`,
      };
      const { receipt } = await receivables.createReceipt(businessId, body, {
        userId: ownerId,
        role: USER_ROLES.MANAGER,
      });
      expect(receipt.receiptNumber).toBe('CR-0001');
      expect(receipt.allocations.map((a) => a.orderId)).toEqual([
        sale.order.id,
      ]);
      const again = await receivables.createReceipt(businessId, body, {
        userId: ownerId,
        role: USER_ROLES.MANAGER,
      });
      expect(again.idempotentReplay).toBe(true);
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, docType: 'customer_receipt' },
        }),
      ).toBe(1);
      const after = await receivables.customerDetail(businessId, customer.id);
      expect(after.receivable.balance).toBe('0.00');
      expect(after.openInvoices).toEqual([]);
      // The books: everything projects; TB balances; the customer's
      // Sundry debtors sub-ledger is zero.
      await drain();
      const tb = await new LedgerService(prisma).trialBalance(businessId, {
        asOf: formatDateOnlyInTz(new Date(Date.now() + 86_400_000), tz),
      });
      expect(tb.balanced).toBe(true);
      expect(await partyBalance()).toBe(0);
      const upi = tb.rows.find((r) => r.account.code === 'upi_clearing');
      expect(upi && upi.debit - upi.credit).toBeGreaterThanOrEqual(2400);
      // The statement closes at the receivable (zero).
      const st = await receivables.statement(businessId, customer.id, {});
      expect(st.closing).toBe('0.00');
      expect(st.rows.map((r) => r.kind)).toEqual([
        'invoice',
        'credit_note',
        'receipt',
      ]);
      expect(st.customer.gstin).toBeNull();
      // Tally: the on-account customer's own ledger, name only.
      const accounting = new AccountingService(prisma);
      const made = await accounting.createExport(
        businessId,
        'tally',
        '2026-01-01',
        formatDateOnlyInTz(new Date(Date.now() + 86_400_000), tz),
        { userId: ownerId },
        { planChecked: true },
      );
      const xml = (
        await accounting.downloadExport(
          businessId,
          made.id,
          { userId: ownerId },
          { provider: 'tally' },
        )
      ).buffer.toString('utf-8');
      const ledgerName = `Kavya Stores ${run} (${customer.id.replace(/-/g, '').slice(0, 8).toUpperCase()})`;
      const ledger = all(parseXml(xml), 'LEDGER').find(
        (l) => l.attrs.NAME === ledgerName,
      );
      expect(childText(ledger, 'PARENT')).toBe('Sundry Debtors');
      expect(xml).not.toContain('9876543210');
      expect(xml).not.toMatch(/PHONE|EMAIL|ADDRESS/);
    });

    it('26. RX-50: the GSTR-2B with PB-0001 and the supplier’s credit note imports and matches; the bills it lacks are listed', async () => {
      const month = formatDateOnlyInTz(new Date(), 'Asia/Kolkata').slice(0, 7);
      const biz = await prisma.business.findUniqueOrThrow({
        where: { id: businessId },
        select: { settings: true },
      });
      const ownGstin = (biz.settings as { tax: { registrationNumber: string } })
        .tax.registrationNumber;
      const pb1 = await prisma.purchaseBill.findFirstOrThrow({
        where: { businessId, number: 1 },
      });
      const d1 = await prisma.purchaseReturn.findFirstOrThrow({
        where: { businessId, debitNoteNumber: { endsWith: '/D000001' } },
      });
      const gstnDate = (d: Date) => {
        const iso = d.toISOString().slice(0, 10);
        return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
      };
      const n = (v: Prisma.Decimal) => v.toNumber();
      // The portal's JSON (API 4.1 shape) as the supplier reported them:
      // the invoice number written its own way.
      const statement = {
        data: {
          gstin: ownGstin,
          rtnprd: `${month.slice(5, 7)}${month.slice(0, 4)}`,
          version: '4.1',
          gendt: gstnDate(new Date()),
          docdata: {
            b2b: [
              {
                ctin: '27AAPFU0939F1ZV',
                trdnm: 'PUNE TEXTILES',
                supprd: `${month.slice(5, 7)}${month.slice(0, 4)}`,
                inv: [
                  {
                    inum: pb1.supplierInvoiceNo
                      .toLowerCase()
                      .replace(/\//g, '-'),
                    typ: 'R',
                    dt: gstnDate(pb1.supplierInvoiceDate),
                    pos: '27',
                    rev: 'N',
                    itcavl: 'Y',
                    txval: n(pb1.taxableAmount),
                    igst: n(pb1.igstAmount),
                    cgst: n(pb1.cgstAmount),
                    sgst: n(pb1.sgstAmount),
                    cess: 0,
                  },
                ],
              },
            ],
            cdnr: [
              {
                ctin: '27AAPFU0939F1ZV',
                trdnm: 'PUNE TEXTILES',
                nt: [
                  {
                    ntnum: 'PT-CN-1',
                    typ: 'C',
                    suptyp: 'R',
                    dt: gstnDate(d1.debitNoteDate),
                    pos: '27',
                    rev: 'N',
                    itcavl: 'Y',
                    txval: n(d1.taxableAmount),
                    igst: n(d1.igstAmount),
                    cgst: n(d1.cgstAmount),
                    sgst: n(d1.sgstAmount),
                    cess: 0,
                  },
                ],
              },
            ],
          },
        },
      };
      const gstr2b = new Gstr2bService(
        prisma,
        new Gstr1Service(prisma, new TaxService(prisma)),
      );
      const res = await gstr2b.importFiles(
        businessId,
        ownerId,
        [{ buffer: Buffer.from(JSON.stringify(statement)) }],
        month,
      );
      expect(res).toMatchObject({ rowCount: 2, skippedCount: 0 });

      const s = await gstr2b.summary(businessId, ownerId, month, undefined);
      const inv = s.rows.find(
        (r) => r.source === 'gstr2b' && r.docType === 'INV',
      )!;
      expect(inv).toMatchObject({
        status: 'matched',
        matchedBy: 'number',
        document: { kind: 'bill', id: pb1.id, reference: 'PB-0001' },
      });
      const cn = s.rows.find(
        (r) => r.source === 'gstr2b' && r.docType === 'CN',
      )!;
      expect(cn).toMatchObject({
        status: 'matched',
        matchedBy: 'amount',
        document: { kind: 'debit_note', id: d1.id },
      });
      // Every other posted bill and debit note GSTR-3B counts this month is
      // listed as not in the statement.
      const posted = await prisma.purchaseBill.count({
        where: { businessId, status: 'posted' },
      });
      const notes = await prisma.purchaseReturn.count({
        where: { businessId, supplierGstin: { not: null } },
      });
      expect(s.rows.filter((r) => r.status === 'missing_in_2b')).toHaveLength(
        posted - 1 + notes - 1,
      );
      expect(s.totals.find((t) => t.status === 'matched')!.count).toBe(2);
    });

    it('27. RX-48 stored value in the books: a UPI top-up and a card voucher sale are liabilities (no GST), the voucher expires to unclaimed income, TB balances, Tally maps the heads', async () => {
      const tz = 'Asia/Kolkata';
      const sv = new StoredValueService(prisma, new CashDrawerService(prisma));
      const STAFF = { userId: ownerId, role: USER_ROLES.STAFF };
      const buyer = await prisma.customer.create({
        data: {
          businessId,
          name: `Rohan ${run}`,
          createdBy: ownerId,
          ...buildEncryptedCustomerPii({
            phone: '+919811122233',
            email: null,
            address: null,
            taxId: null,
          }),
        } as never,
      });
      await sv.topUp(
        businessId,
        buyer.id,
        {
          amount: 1500,
          method: 'upi',
          reference: '667788990011',
          idempotencyKey: `golden-erp-${run}-sv-top`,
        },
        STAFF,
      );
      const gv = await sv.issueVoucher(
        businessId,
        {
          amount: 800,
          method: 'card',
          expiresOn: formatDateOnlyInTz(new Date(), tz),
          idempotencyKey: `golden-erp-${run}-sv-gv`,
        },
        STAFF,
      );
      // It runs out unused: the sweep closes it at its expiry.
      await prisma.giftVoucher.updateMany({
        where: { id: gv.voucher.id, businessId },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      expect(await sv.expireOne(businessId, gv.voucher.id)).toBe(true);
      const projector = new LedgerProjector(prisma);
      for (let i = 0; i < 10; i++) {
        const t = await projector.drain(500, {
          businessId,
          onError: (k, e) => {
            throw new Error(
              `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
            );
          },
        });
        if (t.units === 0) break;
      }
      const asOf = formatDateOnlyInTz(new Date(Date.now() + 86_400_000), tz);
      const tb = await new LedgerService(prisma).trialBalance(businessId, {
        asOf,
      });
      expect(tb.balanced).toBe(true);
      const credit = (code: string) => {
        const r = tb.rows.find((x) => x.account.code === code);
        return r ? Math.round((r.credit - r.debit) * 100) / 100 : 0;
      };
      expect(credit('wallet_liability')).toBe(1500);
      expect(credit('gift_voucher_liability')).toBe(0);
      expect(credit('voucher_breakage')).toBe(800);
      const taxed = await prisma.journalLine.count({
        where: {
          businessId,
          account: { code: { startsWith: 'tax.' } },
          entry: { sourceType: { in: ['wallet_entry', 'gift_voucher'] } },
        },
      });
      expect(taxed).toBe(0);
      const sum = await sv.summary(businessId);
      expect(sum).toMatchObject({
        walletLiability: '1500.00',
        voucherLiability: '0.00',
        totalLiability: '1500.00',
      });
      // Tally: the heads under their groups; the top-up is a Receipt, the
      // sale a Receipt, the expiry a Journal numbered after the voucher.
      const accounting = new AccountingService(prisma);
      const made = await accounting.createExport(
        businessId,
        'tally',
        '2026-01-01',
        asOf,
        { userId: ownerId },
        { planChecked: true },
      );
      const xml = (
        await accounting.downloadExport(
          businessId,
          made.id,
          { userId: ownerId },
          { provider: 'tally' },
        )
      ).buffer.toString('utf-8');
      const doc = parseXml(xml);
      const parentOf = (name: string) =>
        childText(
          all(doc, 'LEDGER').find((l) => l.attrs.NAME === name)!,
          'PARENT',
        );
      expect(parentOf('Customer wallets (store credit)')).toBe(
        'Current Liabilities',
      );
      expect(parentOf('Unclaimed gift vouchers')).toBe('Indirect Incomes');
      const vouchers = all(doc, 'VOUCHER');
      const byNumber = (n: string) =>
        vouchers.find((v) => childText(v, 'VOUCHERNUMBER') === n);
      expect(byNumber('GV-0001')?.attrs.VCHTYPE).toBe('Receipt');
      expect(byNumber('GV-0001/X')?.attrs.VCHTYPE).toBe('Journal');
      expect(
        vouchers.some(
          (v) =>
            v.attrs.VCHTYPE === 'Receipt' &&
            (childText(v, 'VOUCHERNUMBER') ?? '').startsWith('SC-'),
        ),
      ).toBe(true);
      expect(xml).not.toContain('9811122233');
    });

    it('28. RX-45: balance sheet A = L + E with stock/debtors/creditors parity; opening balances post as one entry; month close is a hard lock; reopen is the owner’s, audited', async () => {
      const tz = 'Asia/Kolkata';
      const today = formatDateOnlyInTz(new Date(), tz);
      const lastMonthEnd = (() => {
        const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
        d.setUTCDate(0);
        return d.toISOString().slice(0, 10);
      })();
      const projector = new LedgerProjector(prisma);
      const drain = async () => {
        for (let i = 0; i < 10; i++) {
          const t = await projector.drain(500, {
            businessId,
            onError: (k, e) => {
              throw new Error(
                `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
              );
            },
          });
          if (t.units === 0) break;
        }
      };
      await drain();
      const ledger = new LedgerService(prisma);
      const receivables = new ReceivablesService(
        prisma,
        new CashDrawerService(prisma),
        new PdfService(),
        { send: async () => undefined } as never,
      );
      const sheets = new BalanceSheetService(
        prisma,
        ledger,
        receivables,
        payables,
      );

      // ── Balance sheet: the identity and the parity checks ──
      const bs = await sheets.balanceSheet(businessId, { asOf: today });
      expect(bs.totals.balanced).toBe(true);
      expect(bs.totals.assets).toBe(bs.totals.liabilitiesAndEquity);
      const check = (k: string) => bs.checks.find((c) => c.key === k)!;
      expect(check('stock')).toMatchObject({ matches: true });
      expect(check('debtors')).toMatchObject({ matches: true });
      expect(check('creditors')).toMatchObject({ matches: true });
      const line = (code: string) =>
        bs.sections
          .flatMap((s) => s.groups.flatMap((g) => g.lines))
          .find((l) => l.account?.code === code);
      // RX-48's wallet is a liability on the sheet.
      expect(line('wallet_liability')?.amount).toBe(1500);
      // Current-year profit = the P&L from the year's first day.
      const pl = await ledger.profitAndLoss(businessId, {
        from: bs.yearStart,
        to: today,
      });
      const profit = bs.sections
        .find((s) => s.section === 'equity')!
        .groups.flatMap((g) => g.lines)
        .find((l) => l.kind === 'current_year_profit')!;
      expect(profit.amount).toBe(pl.netProfit);
      const cmp = await sheets.balanceSheet(businessId, {
        asOf: today,
        compareAsOf: lastMonthEnd,
      });
      expect(cmp.comparisonTotals?.balanced).toBe(true);

      // ── Opening balances (the business moved from another system) ──
      const openings = new LedgerOpeningService(prisma);
      const owed = await prisma.customer.create({
        data: {
          businessId,
          name: `Old Account ${run}`,
          createdBy: ownerId,
          ...buildEncryptedCustomerPii({
            phone: '+919811100045',
            email: null,
            address: null,
            taxId: null,
          }),
        } as never,
      });
      const before = await openings.get(businessId);
      const stockOnHand = (await openings.get(businessId)).stockOnHand;
      const draft = {
        goLiveDate: today,
        cash: 5000,
        bank: -2000,
        stockDeclared: (stockOnHand ?? 0) + 50,
        capital: 1000,
        balancingTo: 'retained_earnings' as const,
        debtors: [{ customerId: owed.id, amount: 3000 }],
      };
      expect(before.status).toBe('none');
      // A manager drafts; only the owner posts.
      await openings.saveDraft(businessId, draft, {
        userId: ownerId,
        role: USER_ROLES.MANAGER,
      });
      await expect(
        openings.post(businessId, draft, {
          userId: ownerId,
          role: USER_ROLES.MANAGER,
        }),
      ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
      await expect(
        openings.post(businessId, draft, {
          userId: ownerId,
          role: USER_ROLES.RESTAURANT_OWNER,
        }),
      ).rejects.toMatchObject({
        response: { code: 'LEDGER_OPENING_STOCK_MISMATCH' },
      });
      const posted = await openings.post(
        businessId,
        { ...draft, acceptStockDifference: true },
        { userId: ownerId, role: USER_ROLES.RESTAURANT_OWNER },
      );
      expect(posted.status).toBe('posted');
      expect(posted.totalDebit).toBe(posted.totalCredit);
      await drain();
      const entries = await prisma.journalEntry.findMany({
        where: { businessId, sourceType: 'opening_balance' },
        select: {
          kind: true,
          entryDate: true,
          lines: { select: { debit: true, credit: true } },
        },
      });
      expect(entries.filter((e) => e.kind === 'posting')).toHaveLength(1);
      const tb = await ledger.trialBalance(businessId, { asOf: today });
      expect(tb.balanced).toBe(true);
      const net = (code: string) => {
        const r = tb.rows.find((x) => x.account.code === code);
        return r ? Math.round((r.debit - r.credit) * 100) / 100 : 0;
      };
      // The opening stock's suspense and the suppliers' adjustment are cleared.
      expect(net('stock_adj.unsourced')).toBe(0);
      expect(net('opening_balance')).toBe(0);
      const after = await sheets.balanceSheet(businessId, { asOf: today });
      expect(after.totals.balanced).toBe(true);
      expect(after.checks.find((c) => c.key === 'debtors')).toMatchObject({
        matches: true,
      });
      // The customer's opening is on their account: a receipt pays it first.
      await receivables.createReceipt(
        businessId,
        {
          customerId: owed.id,
          amount: 1000,
          method: 'upi',
          idempotencyKey: `golden-erp-${run}-rx45-cr`,
        } as never,
        { userId: ownerId, role: USER_ROLES.RESTAURANT_OWNER },
      );
      const acct = await receivables.customerDetail(businessId, owed.id);
      expect(acct.receivable.balance).toBe('2000.00');
      expect(acct.openInvoices[0]).toMatchObject({
        kind: 'opening',
        outstanding: '2000.00',
      });
      await expect(
        openings.post(
          businessId,
          {
            ...draft,
            stockDeclared: null,
            debtors: [{ customerId: owed.id, amount: 500 }],
          },
          { userId: ownerId, role: USER_ROLES.RESTAURANT_OWNER },
        ),
      ).rejects.toMatchObject({
        response: { code: 'LEDGER_OPENING_BELOW_PAID' },
      });
      await drain();
      expect(
        (await sheets.balanceSheet(businessId, { asOf: today })).checks.find(
          (c) => c.key === 'debtors',
        ),
      ).toMatchObject({ matches: true });

      // ── Month close with the hard lock ──
      const closes = new PeriodCloseService(prisma);
      const month = lastMonthEnd.slice(0, 7);
      const list = await closes.checklist(businessId, month);
      expect(list.checks.find((c) => c.key === 'outbox')?.status).toBe('ok');
      expect(list.checks.find((c) => c.key === 'rebuild')?.status).toBe('ok');
      const gst = list.checks.find((c) => c.key === 'gst_returns')!;
      await closes.close(
        businessId,
        { month, confirmGstMissing: gst.status === 'warning' },
        { userId: ownerId },
      );
      expect((await ledger.periodLock(businessId)).lockedThrough).toBe(
        lastMonthEnd,
      );
      // A back-office document dated in the closed month is refused …
      const category = await prisma.expenseCategory.create({
        data: { businessId, name: `Rent ${run}`, color: '#000000' },
      });
      await expect(
        new ExpenseService(prisma).create(
          businessId,
          {
            categoryId: category.id,
            title: 'Late rent',
            amount: 100,
            expenseDate: lastMonthEnd,
            paymentMethod: 'cash',
          } as never,
          ownerId,
          undefined,
          'restaurant_owner',
        ),
      ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
      // … the lock can't move back except through the owner's reopen …
      await expect(
        ledger.setPeriodLock(businessId, shiftKey(lastMonthEnd, -31), {
          userId: ownerId,
        }),
      ).rejects.toMatchObject({ response: { code: 'PERIOD_REOPEN_REQUIRED' } });
      await expect(
        prisma.ledgerPeriodLock.update({
          where: { businessId },
          data: {
            lockedThrough: new Date(`${shiftKey(lastMonthEnd, -31)}T00:00:00Z`),
          },
        }),
      ).rejects.toThrow(/PERIOD_REOPEN_REQUIRED/);
      // … and the journal itself refuses an entry dated there.
      await expect(
        prisma.$executeRawUnsafe(
          `INSERT INTO journal_entries (id, business_id, currency, entry_date, document_date, kind, source_type, source_id, unit_key, narration)
           VALUES (gen_random_uuid()::text, $1, 'INR', $2::date, $2::date, 'posting', 'expense', 'x', 'expense:x', 'x')`,
          businessId,
          lastMonthEnd,
        ),
      ).rejects.toThrow(/PERIOD_LOCKED/);
      await closes.reopen(
        businessId,
        { month, reason: 'Late supplier bill arrived' },
        { userId: ownerId },
      );
      expect((await ledger.periodLock(businessId)).lockedThrough).toBe(
        shiftKey(`${month}-01`, -1),
      );
      const audit = await prisma.auditLog.findFirst({
        where: { businessId, action: 'ledger.period_reopened' },
        select: { details: true },
      });
      expect(audit?.details).toMatchObject({
        month,
        reason: 'Late supplier bill arrived',
      });
      const history = await closes.list(businessId);
      expect(history.closes[0]).toMatchObject({ month, status: 'reopened' });
    });

    it('29. RX-31b: backdated advance applied; last month locked; void → bill owes again, reversal on the first open day, Tally REV- and cancelled; TB balances', async () => {
      const tz = 'Asia/Kolkata';
      const today = formatDateOnlyInTz(new Date(), tz);
      const lastMonthEnd = (() => {
        const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
        d.setUTCDate(0);
        return d.toISOString().slice(0, 10);
      })();
      const firstOpenDay = shiftKey(lastMonthEnd, 1);
      const s = goldenServices(prisma);
      const ledger = new LedgerService(prisma);
      const receivables = new ReceivablesService(
        prisma,
        new CashDrawerService(prisma),
        new PdfService(),
        { send: async () => undefined } as never,
      );
      const ACT = { userId: ownerId, role: USER_ROLES.MANAGER };
      const customer = await prisma.customer.findFirstOrThrow({
        where: { businessId, name: `Kavya Stores ${run}` },
        select: { id: true },
      });
      const projector = new LedgerProjector(prisma);
      const drain = async () => {
        for (let i = 0; i < 10; i++) {
          const t = await projector.drain(500, {
            businessId,
            onError: (k, e) => {
              throw new Error(
                `${k}: ${e instanceof Error ? e.message : 'unknown'}`,
              );
            },
          });
          if (t.units === 0) break;
        }
      };
      const partyBalance = async () => {
        const r = await prisma.$queryRaw<{ net: Prisma.Decimal | null }[]>`
          SELECT sum(l."debit" - l."credit") AS net FROM "journal_lines" l
          JOIN "ledger_accounts" a ON a."id" = l."account_id" AND a."business_id" = l."business_id"
          WHERE l."business_id" = ${businessId} AND a."code" = 'debtors'
            AND l."party_type" = 'customer' AND l."party_id" = ${customer.id}`;
        return Number(r[0].net ?? 0);
      };
      const balanced = async () =>
        (
          await ledger.trialBalance(businessId, {
            asOf: formatDateOnlyInTz(new Date(Date.now() + 86_400_000), tz),
          })
        ).balanced;

      // A new bill on account (the customer had paid everything off in 25).
      const now = new Date();
      const quota = orderQuotaHintOf(
        await resolveEntitlement(prisma, businessId, now),
        now,
      );
      const sale = (await s.orders.createOrder(
        businessId,
        ownerId,
        'Omkar',
        {
          orderType: 'counter',
          customerId: customer.id,
          idempotencyKey: `golden-erp-${run}-oa-sale-29`,
          items: [
            {
              menuItemId: 'm-kurta',
              variantId: variantIds.M,
              name: 'Linen kurta',
              quantity: 1,
              basePrice: 2400,
            },
          ],
          settle: { payments: [{ method: 'on_account', amount: 2520 }] },
        } as never,
        { actorRole: 'staff', quota },
      )) as any;
      expect(sale.order.paymentStatus).toBe('paid');

      // Backdating: a closed month and a future date are refused.
      const base = {
        customerId: customer.id,
        amount: 1000,
        method: 'upi' as const,
        reference: '998877665544',
      };
      await expect(
        receivables.createReceipt(
          businessId,
          {
            ...base,
            receivedOn: shiftKey(`${lastMonthEnd.slice(0, 7)}-01`, -1),
            idempotencyKey: `golden-erp-${run}-cr-closed`,
          },
          ACT,
        ),
      ).rejects.toMatchObject({ response: { code: 'PERIOD_CLOSED' } });
      await expect(
        receivables.createReceipt(
          businessId,
          {
            ...base,
            receivedOn: shiftKey(today, 1),
            idempotencyKey: `golden-erp-${run}-cr-future`,
          },
          ACT,
        ),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOMER_RECEIPT_INVALID' },
      });

      // A receipt dated last month (still open), kept as an advance.
      const { receipt: adv } = await receivables.createReceipt(
        businessId,
        {
          ...base,
          receivedOn: lastMonthEnd,
          allocations: [],
          idempotencyKey: `golden-erp-${run}-cr-advance`,
        },
        ACT,
      );
      expect(adv).toMatchObject({
        receivedOn: lastMonthEnd,
        allocations: [],
        unallocatedAmount: '1000.00',
        status: 'active',
      });
      let acct = await receivables.customerDetail(businessId, customer.id);
      expect(acct.receivable.balance).toBe('1520.00');
      expect(acct.advances.map((a) => a.receiptNumber)).toEqual([
        adv.receiptNumber,
      ]);
      expect(acct.openInvoices.map((i) => i.outstanding)).toEqual(['2520.00']);

      // The advance applied later: oldest bill first; a retry applies once.
      const applied = await receivables.applyReceipt(
        businessId,
        adv.id,
        { idempotencyKey: `golden-erp-${run}-cr-apply` },
        ACT,
      );
      expect(applied.receipt).toMatchObject({
        unallocatedAmount: '0.00',
        allocations: [{ orderId: sale.order.id, amount: '1000.00' }],
      });
      const again = await receivables.applyReceipt(
        businessId,
        adv.id,
        { idempotencyKey: `golden-erp-${run}-cr-apply` },
        ACT,
      );
      expect(again.idempotentReplay).toBe(true);
      acct = await receivables.customerDetail(businessId, customer.id);
      expect(acct.openInvoices.map((i) => i.outstanding)).toEqual(['1520.00']);
      expect(acct.advances).toEqual([]);
      await drain();
      expect(await balanced()).toBe(true);
      expect(await partyBalance()).toBe(1520);

      // Last month closes (the receipt is posted in it), then the void.
      await ledger.setPeriodLock(businessId, lastMonthEnd, { userId: ownerId });
      await expect(
        receivables.voidReceipt(businessId, adv.id, 'Wrong customer', {
          userId: ownerId,
          role: USER_ROLES.ACCOUNTANT,
        }),
      ).rejects.toMatchObject({ response: { code: 'ROLE_REQUIRED' } });
      await expect(
        receivables.voidReceipt(businessId, adv.id, '  ', ACT),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOMER_RECEIPT_VOID_REASON_REQUIRED' },
      });
      const { receipt: voided } = await receivables.voidReceipt(
        businessId,
        adv.id,
        'Paid by another customer',
        ACT,
      );
      expect(voided).toMatchObject({
        status: 'voided',
        voidReason: 'Paid by another customer',
        unallocatedAmount: '0.00',
        // what it had paid stays visible as history
        allocations: [{ orderId: sale.order.id, amount: '1000.00' }],
      });
      expect(voided.voidedAt).toEqual(expect.any(String));
      await expect(
        receivables.voidReceipt(businessId, adv.id, 'again', ACT),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED' },
      });
      await expect(
        receivables.applyReceipt(
          businessId,
          adv.id,
          { idempotencyKey: `golden-erp-${run}-cr-apply-2` },
          ACT,
        ),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOMER_RECEIPT_ALREADY_VOIDED' },
      });
      await expect(
        prisma.$executeRaw`UPDATE "customer_receipts" SET "void_reason" = NULL WHERE "id" = ${adv.id}`,
      ).rejects.toThrow(/customer_receipts_void_check/);
      // The bill owes again; the receivable is back; the statement skips it.
      acct = await receivables.customerDetail(businessId, customer.id);
      expect(acct.receivable.balance).toBe('2520.00');
      expect(acct.openInvoices.map((i) => i.outstanding)).toEqual(['2520.00']);
      expect(acct.advances).toEqual([]);
      const st = await receivables.statement(businessId, customer.id, {});
      expect(st.closing).toBe('2520.00');
      expect(st.rows.some((r) => r.id === adv.id)).toBe(false);
      const listed = await receivables.listReceipts(businessId, {
        status: 'voided',
        limit: 10,
        offset: 0,
      });
      expect(listed.receipts.map((r) => r.receiptNumber)).toEqual([
        adv.receiptNumber,
      ]);
      // Lane E: the void re-arms the receipt's one outbox row.
      expect(
        await prisma.accountingOutbox.findMany({
          where: { businessId, docType: 'customer_receipt', docId: adv.id },
          select: { projectedAt: true },
        }),
      ).toEqual([{ projectedAt: null }]);

      // Drawer cash: the void takes it back out of the same open session;
      // once that session has closed, a void is refused.
      const drawerId = randomUUID();
      await prisma.cashDrawerSession.updateMany({
        where: { businessId, status: 'open' },
        data: { status: 'closed', closedAt: new Date() },
      });
      await prisma.cashDrawerSession.create({
        data: {
          id: drawerId,
          businessId,
          openedById: ownerId,
          status: 'open',
          openingAmount: 500,
          openedAt: new Date(Date.now() - 60_000),
        },
      });
      const cash = (key: string, amount: number) =>
        receivables.createReceipt(
          businessId,
          {
            customerId: customer.id,
            amount,
            method: 'cash',
            receivedInto: 'cash_drawer',
            allocations: [],
            idempotencyKey: `golden-erp-${run}-${key}`,
          },
          ACT,
        );
      const expected = async () => {
        const row = await prisma.cashDrawerSession.findFirstOrThrow({
          where: { id: drawerId, businessId },
          select: { openingAmount: true, cashIn: true, cashOut: true },
        });
        return drawerTotals(row).expectedAmount;
      };
      const { receipt: inDrawer } = await cash('cr-drawer', 300);
      expect(await expected()).toBe(800);
      await receivables.voidReceipt(
        businessId,
        inDrawer.id,
        'Wrong amount',
        ACT,
      );
      expect(await expected()).toBe(500);
      const { receipt: lateDrawer } = await cash('cr-drawer-2', 200);
      await prisma.cashDrawerSession.update({
        where: { id: drawerId, businessId },
        data: { status: 'closed', closedAt: new Date() },
      });
      await expect(
        receivables.voidReceipt(businessId, lateDrawer.id, 'Too late', ACT),
      ).rejects.toMatchObject({
        response: { code: 'CUSTOMER_RECEIPT_VOID_DRAWER_CLOSED' },
      });
      // Keep the account at the bill alone for the checks below: the
      // closed-session receipt stays an advance of 200.
      acct = await receivables.customerDetail(businessId, customer.id);
      expect(acct.receivable.balance).toBe('2320.00');

      // RX-45's opening receipt (step 28): its share of the opening balance
      // goes back exactly, and the opening owes again.
      const openingReceipt = await prisma.customerReceipt.findFirstOrThrow({
        where: { businessId, idempotencyKey: `golden-erp-${run}-rx45-cr` },
        select: { id: true, customerId: true },
      });
      const openingShare = await prisma.customerReceiptAllocation.aggregate({
        where: { businessId, receiptId: openingReceipt.id, target: 'opening' },
        _sum: { amount: true },
      });
      const paidBefore = await prisma.customerOpeningBalance.findFirstOrThrow({
        where: { businessId, customerId: openingReceipt.customerId },
        select: { paid: true },
      });
      await receivables.voidReceipt(
        businessId,
        openingReceipt.id,
        'Recorded twice',
        ACT,
      );
      const paidAfter = await prisma.customerOpeningBalance.findFirstOrThrow({
        where: { businessId, customerId: openingReceipt.customerId },
        select: { paid: true },
      });
      expect(Number(openingShare._sum.amount)).toBeGreaterThan(0);
      expect(paidAfter.paid.toFixed(2)).toBe(
        paidBefore.paid.sub(openingShare._sum.amount!).toFixed(2),
      );
      const owed = await receivables.customerDetail(
        businessId,
        openingReceipt.customerId,
      );
      expect(owed.openInvoices.some((i) => i.kind === 'opening')).toBe(true);

      // A same-day receipt voided at once (an open period): its posting and
      // reversal share a day, so Tally cancels the voucher in place.
      const { receipt: sameDay } = await receivables.createReceipt(
        businessId,
        {
          ...base,
          amount: 500,
          idempotencyKey: `golden-erp-${run}-cr-sameday`,
        },
        ACT,
      );
      await drain();
      await receivables.voidReceipt(
        businessId,
        sameDay.id,
        'Duplicate entry',
        ACT,
      );

      // Books: the closed-month receipt reverses on the first open day; all
      // balances; the customer's party = the receivable; nothing to rebuild.
      await drain();
      expect(
        await prisma.accountingOutbox.count({
          where: { businessId, projectedAt: null },
        }),
      ).toBe(0);
      const entriesOf = (id: string) =>
        prisma.journalEntry.findMany({
          where: { businessId, sourceType: 'customer_receipt', sourceId: id },
          select: {
            id: true,
            kind: true,
            entryDate: true,
            reversesEntryId: true,
          },
          orderBy: { createdAt: 'asc' },
        });
      const advEntries = await entriesOf(adv.id);
      expect(advEntries.map((e) => e.kind)).toEqual(['posting', 'reversal']);
      expect(advEntries[0].entryDate.toISOString().slice(0, 10)).toBe(
        lastMonthEnd,
      );
      expect(advEntries[1].reversesEntryId).toBe(advEntries[0].id);
      expect(advEntries[1].entryDate.toISOString().slice(0, 10)).toBe(
        firstOpenDay,
      );
      const sameEntries = await entriesOf(sameDay.id);
      expect(sameEntries.map((e) => e.kind)).toEqual(['posting', 'reversal']);
      expect(sameEntries[1].entryDate.toISOString()).toBe(
        sameEntries[0].entryDate.toISOString(),
      );
      expect(await balanced()).toBe(true);
      // the bill less the 200 drawer receipt kept as an advance
      expect(await partyBalance()).toBe(2320);
      expect(
        await projector.rebuildBusiness(businessId, { apply: true }),
      ).toMatchObject({ posted: 0, reversed: 0 });

      // Tally: the closed-month receipt stays, with a REV- journal on the
      // first open day; the same-day one is cancelled in place.
      const accounting = new AccountingService(prisma);
      const made = await accounting.createExport(
        businessId,
        'tally',
        '2026-01-01',
        formatDateOnlyInTz(new Date(Date.now() + 86_400_000), tz),
        { userId: ownerId },
        { planChecked: true },
      );
      const xml = (
        await accounting.downloadExport(
          businessId,
          made.id,
          { userId: ownerId },
          { provider: 'tally' },
        )
      ).buffer.toString('utf-8');
      const vouchers = all(parseXml(xml), 'VOUCHER');
      const byRemote = (id: string) =>
        vouchers.filter((v) => v.attrs.REMOTEID === id);
      const advPosting = byRemote(advEntries[0].id);
      expect(advPosting).toHaveLength(1);
      expect(childText(advPosting[0], 'ISCANCELLED')).toBe('No');
      const advReversal = byRemote(advEntries[1].id);
      expect(advReversal).toHaveLength(1);
      expect(childText(advReversal[0], 'VOUCHERNUMBER')).toMatch(/^REV-/);
      const samePosting = byRemote(sameEntries[0].id);
      expect(samePosting).toHaveLength(1);
      expect(childText(samePosting[0], 'ISCANCELLED')).toBe('Yes');
      expect(byRemote(sameEntries[1].id)).toHaveLength(0);
      expect(xml).not.toContain('9876543210');
    });
  },
);
