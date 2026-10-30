/**
 * The services the brand seed's ERP extras run through, wired by hand over
 * the seed's PrismaService (as the real-DB goldens do). Mail and the
 * alteration "ready" notice are stubbed: a seed never messages anyone.
 */
import { AuditLogService } from 'src/lib/common';
import { PdfService } from 'src/lib/common/services/pdf.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { ExpenseService } from 'src/modules/expense/expense.service';
import { LoyaltyService } from 'src/modules/loyalty/loyalty.service';
import { PeriodCloseService } from 'src/modules/ledger/period-close.service';
import { PromotionService } from 'src/modules/promotion/promotion.service';
import {
  CentralPoService,
  PurchaseBillService,
  PurchaseReturnService,
  VendorPaymentService,
} from 'src/modules/purchase-order';
import { ReceivablesService } from 'src/modules/receivables/receivables.service';
import { StoredValueService } from 'src/modules/stored-value/stored-value.service';
import { AlterationService } from 'src/modules/alteration/alteration.service';
import { brandWiring } from './brand-catalog';
import { quietEmitter, type Ctx } from './context';

export function extrasWiring(ctx: Ctx) {
  const { prisma } = ctx;
  const drawers = new CashDrawerService(prisma);
  const pdf = new PdfService();
  const audit = new AuditLogService(prisma);
  const noMail = { send: () => Promise.resolve(undefined) } as never;
  const noNotice = { notifyReady: () => Promise.resolve(undefined) } as never;
  return {
    bills: new PurchaseBillService(prisma),
    debitNotes: new PurchaseReturnService(
      prisma,
      ctx.svc.stock,
      quietEmitter,
      pdf,
    ),
    vendorPayments: new VendorPaymentService(prisma, drawers),
    central: new CentralPoService(prisma, ctx.svc.transfers),
    receivables: new ReceivablesService(prisma, drawers, pdf, noMail),
    storedValue: new StoredValueService(prisma, drawers),
    loyalty: new LoyaltyService(prisma),
    expenses: new ExpenseService(prisma),
    promotions: new PromotionService(
      prisma,
      audit,
      brandWiring(prisma).franchises,
    ),
    alterations: new AlterationService(
      prisma,
      {} as never,
      ctx.svc.orders,
      audit,
      noNotice,
    ),
    closes: new PeriodCloseService(prisma),
  };
}

export type Wired = ReturnType<typeof extrasWiring>;
