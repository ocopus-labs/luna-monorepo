import { HttpException, Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateSupplierDto,
  SupplierService,
  UpdateSupplierDto,
} from 'src/modules/purchase-order';
import { Prisma } from '@prisma/client';
import { LedgerOpeningService } from 'src/modules/ledger';
import { PrismaService } from 'src/modules/prisma';
import {
  planSupplierRows,
  prepareSupplierRows,
  type ExistingSupplier,
  type SupplierPlan,
  type SupplierStep,
} from './import-parties';
import type { ImportRecord, RowIssue, RowIssueCode } from './import-records';
import type { RowOutcome } from './import-items';
import type { EntityImporter, ImportContext, ImportResult } from './importer';

/** DTO property → the file's field key. */
const FIELD_OF: Record<string, string> = {
  taxId: 'gstin',
  openingBalanceOn: 'openingBalance',
};
const fieldOf = (f: string | undefined) => (f ? (FIELD_OF[f] ?? f) : undefined);

const ISSUE_OF: Record<string, RowIssueCode> = {
  phone: 'phone_invalid',
  email: 'email_invalid',
  taxId: 'gstin_invalid',
  pincode: 'pincode_invalid',
};

/** API error code → row issue, for a write the service refused. */
const REFUSAL_OF: Record<string, RowIssueCode> = {
  PAYABLE_OPENING_LOCKED: 'opening_locked',
  SUPPLIER_NAME_TAKEN: 'name_taken',
  SUPPLIER_CODE_TAKEN: 'code_conflict',
  SUPPLIER_BRAND_MANAGED: 'brand_managed',
  TAX_REGISTRATION_INVALID: 'gstin_invalid',
};

interface RefusalBody {
  code?: string;
  details?: { field?: string };
}

const isClientError = (e: unknown): e is HttpException =>
  e instanceof HttpException && e.getStatus() < 500;

/** A refused supplier write as the row's problem (the field the file names). */
function refusalIssue(body: RefusalBody): RowIssue {
  const code = REFUSAL_OF[body.code ?? ''] ?? 'write_failed';
  const field = fieldOf(body.details?.field);
  return field ? { code, field } : { code };
}

/**
 * RX-16 suppliers and their opening payables. Every write is
 * `SupplierService.create` / `update` (validated here with the same DTOs
 * the routes use, since a direct call skips the pipe), so an opening
 * payable reaches the books exactly as one typed in Suppliers does
 * (`touchAccounting('supplier_opening')`) and RX-07's opening lock holds.
 * Matched by supplier code, then by name, so the same file again is skips.
 */
@Injectable()
export class SuppliersImporter implements EntityImporter {
  readonly entity = 'suppliers' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly suppliers: SupplierService,
    private readonly opening: LedgerOpeningService,
  ) {}

  prepare(records: ImportRecord[]): void {
    prepareSupplierRows(records);
  }

  private async existing(businessId: string): Promise<ExistingSupplier[]> {
    const rows = await this.prisma.supplier.findMany({
      where: { businessId },
      select: {
        id: true,
        name: true,
        nameKey: true,
        code: true,
        contactPerson: true,
        phone: true,
        email: true,
        taxId: true,
        address: true,
        city: true,
        pincode: true,
        creditDays: true,
        openingBalance: true,
        openingBalanceOn: true,
      },
    });
    const [bills, returns, payments] = await Promise.all([
      this.prisma.purchaseBill.findMany({
        where: { businessId, status: { not: 'cancelled' } },
        select: { supplierId: true },
        distinct: ['supplierId'],
      }),
      this.prisma.purchaseReturn.findMany({
        where: { businessId },
        select: { supplierId: true },
        distinct: ['supplierId'],
      }),
      this.prisma.vendorPayment.findMany({
        where: { businessId, voidedAt: null },
        select: { supplierId: true },
        distinct: ['supplierId'],
      }),
    ]);
    const locked = new Set(
      [...bills, ...returns, ...payments].map((r) => r.supplierId),
    );
    return rows.map((s) => ({
      ...s,
      openingBalance: (s.openingBalance ?? 0).toString(),
      openingBalanceOn: s.openingBalanceOn
        ? s.openingBalanceOn.toISOString().slice(0, 10)
        : null,
      openingLocked: locked.has(s.id),
    }));
  }

  /** The DTO checks of each step (create or update), as row issues. */
  private async checked(plan: SupplierPlan): Promise<Map<number, RowIssue[]>> {
    const out = new Map<number, RowIssue[]>();
    for (const step of plan.steps) {
      const dto = plainToInstance(
        step.supplierId ? UpdateSupplierDto : CreateSupplierDto,
        step.fields,
      );
      const errors = await validate(dto, {
        whitelist: true,
        forbidUnknownValues: false,
      });
      if (errors.length) {
        out.set(
          step.line,
          errors.map((e) => ({
            code: ISSUE_OF[e.property] ?? 'invalid',
            field: FIELD_OF[e.property] ?? e.property,
          })),
        );
      }
    }
    return out;
  }

  /**
   * Supplier openings are as on the opening balances' go-live day when
   * there is one (debtors and creditors then open on the same day), else
   * on the day picked in the wizard.
   */
  private async openingDay(ctx: ImportContext): Promise<string> {
    const target = await this.opening.importTarget(ctx.businessId);
    return target.goLiveDate ?? ctx.asOf;
  }

  private async plan(ctx: ImportContext, records: readonly ImportRecord[]) {
    const asOf = await this.openingDay(ctx);
    const plan = planSupplierRows(
      records,
      await this.existing(ctx.businessId),
      ctx.asOf,
    );
    const bad = await this.checked(plan);
    const outcomes = plan.outcomes.map((o): RowOutcome =>
      bad.has(o.line)
        ? {
            ...o,
            action: 'error',
            issues: bad.get(o.line),
            changes: undefined,
          }
        : o,
    );
    const steps = plan.steps.filter((s) => !bad.has(s.line));
    return { plan, outcomes, steps };
  }

  async dryRun(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const { plan, outcomes } = await this.plan(ctx, records);
    return { outcomes, totals: { balance: plan.balance }, notices: [] };
  }

  async apply(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const { outcomes, steps } = await this.plan(ctx, records);
    const actor = {
      userId: ctx.actor.userId,
      role: ctx.actor.role,
      context: {
        ipAddress: ctx.actor.ipAddress,
        userAgent: ctx.actor.userAgent,
      },
    };
    const refused = new Map<number, RowIssue>();
    let balance = new Prisma.Decimal(0);
    for (const step of steps) {
      try {
        await this.write(ctx.businessId, step, actor);
        balance = balance.add(step.fields.openingBalance ?? 0);
      } catch (e) {
        refused.set(step.line, this.refusal(e));
      }
    }
    return {
      outcomes: outcomes.map((o) =>
        refused.has(o.line)
          ? {
              ...o,
              action: 'error',
              issues: [refused.get(o.line)],
              changes: undefined,
            }
          : o,
      ),
      totals: { balance: balance.toFixed(2) },
      notices: [],
    };
  }

  private write(
    businessId: string,
    step: SupplierStep,
    actor: Parameters<SupplierService['create']>[2],
  ) {
    return step.supplierId
      ? this.suppliers.update(businessId, step.supplierId, step.fields, actor)
      : this.suppliers.create(
          businessId,
          step.fields as CreateSupplierDto,
          actor,
        );
  }

  private refusal(e: unknown): RowIssue {
    if (!isClientError(e)) throw e;
    const body = e.getResponse() as RefusalBody;
    return refusalIssue(body ?? {});
  }
}
