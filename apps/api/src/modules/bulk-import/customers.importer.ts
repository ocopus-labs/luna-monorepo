import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomerService } from 'src/modules/customer';
import { LedgerOpeningService } from 'src/modules/ledger';
import {
  customerPhoneOf,
  planCustomerRows,
  prepareCustomerRows,
  type CustomerLookups,
  type CustomerPlan,
} from './import-parties';
import type { RowOutcome } from './import-items';
import type { ImportRecord, RowIssue } from './import-records';
import type {
  EntityImporter,
  ImportContext,
  ImportNotice,
  ImportResult,
} from './importer';

interface Debtor {
  line: number;
  customerId: string;
  amount: number;
}

/** A balance whose customer was merged or erased meanwhile. */
const BALANCE_LOST: RowIssue = {
  code: 'write_failed',
  field: 'openingBalance',
};

/**
 * The balances with their customer ids; a customer that can't be found
 * reports its row (never silently drops off the draft).
 */
function debtorsOf(
  balances: CustomerPlan['balances'],
  idOf: (phone: string) => string | undefined,
): { debtors: Debtor[]; lost: number[] } {
  const debtors: Debtor[] = [];
  const lost: number[] = [];
  for (const b of balances) {
    const customerId = idOf(b.phoneE164);
    if (customerId)
      debtors.push({ line: b.line, customerId, amount: b.amount });
    else lost.push(b.line);
  }
  return { debtors, lost };
}

function withRefusal(o: RowOutcome, issue: RowIssue | undefined): RowOutcome {
  return issue
    ? { ...o, action: 'error', issues: [issue], changes: undefined }
    : o;
}

/** Phones looked up per query (each expands to its blind-index candidates). */
const CHUNK = 2_000;

/**
 * RX-16 customers and their opening receivables. Customers are written only
 * by `CustomerService.importBatch` (AES-256-GCM fields, blind index, counts
 * audit); a phone is matched only by `CustomerService.findIdsByPhone` (the
 * blind index), so the same file again creates nobody. Balances go onto the
 * RX-45 opening balances draft (`LedgerOpeningService.importDebtors`, the
 * wizard's own lock and checks) for the owner to post; they need Books
 * (`accounting-ledgers`) and an opening not posted yet.
 *
 * Nothing here logs, and nothing a row reports carries its phone: outcomes
 * name the customer by name only.
 */
@Injectable()
export class CustomersImporter implements EntityImporter {
  readonly entity = 'customers' as const;

  constructor(
    private readonly customers: CustomerService,
    private readonly opening: LedgerOpeningService,
  ) {}

  prepare(records: ImportRecord[]): void {
    prepareCustomerRows(records);
  }

  private async existing(businessId: string, records: readonly ImportRecord[]) {
    const phones = [
      ...new Set(records.map(customerPhoneOf).filter((p): p is string => !!p)),
    ];
    const out = new Map<string, string>();
    for (let i = 0; i < phones.length; i += CHUNK) {
      const found = await this.customers.findIdsByPhone(
        businessId,
        phones.slice(i, i + CHUNK),
      );
      for (const [k, v] of found) out.set(k, v);
    }
    return out;
  }

  private async lookups(ctx: ImportContext, records: readonly ImportRecord[]) {
    const target = await this.opening.importTarget(ctx.businessId);
    const blocked: CustomerLookups['balancesBlocked'] = !ctx.featureOn(
      'accounting-ledgers',
    )
      ? 'books_off'
      : target.status === 'posted'
        ? 'opening_posted'
        : null;
    const lookups: CustomerLookups = {
      existing: await this.existing(ctx.businessId, records),
      draftOpenings: target.debtors,
      balancesBlocked: blocked,
    };
    return { lookups, goLiveDate: target.goLiveDate ?? ctx.asOf };
  }

  private notices(balances: number, goLiveDate: string): ImportNotice[] {
    return balances ? [{ code: 'balances_to_draft', goLiveDate }] : [];
  }

  async dryRun(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const { lookups, goLiveDate } = await this.lookups(ctx, records);
    const plan = planCustomerRows(records, lookups);
    return {
      outcomes: plan.outcomes,
      totals: { balance: plan.balance },
      notices: this.notices(plan.balances.length, goLiveDate),
    };
  }

  async apply(
    ctx: ImportContext,
    records: readonly ImportRecord[],
  ): Promise<ImportResult> {
    const { lookups, goLiveDate } = await this.lookups(ctx, records);
    const plan = planCustomerRows(records, lookups);
    const ids = await this.createNew(ctx, plan.creates);
    const { debtors, lost } = debtorsOf(
      plan.balances,
      (phone) => ids.get(phone) ?? lookups.existing.get(phone),
    );
    const failed = await this.putOnDraft(ctx, { debtors, goLiveDate });
    const refused = new Map<number, RowIssue>();
    for (const line of lost) refused.set(line, BALANCE_LOST);
    if (failed) for (const d of debtors) refused.set(d.line, failed);
    const balance = failed
      ? new Prisma.Decimal(0)
      : debtors.reduce((sum, d) => sum.add(d.amount), new Prisma.Decimal(0));
    return {
      // The customer is created either way; only the balance row reports a refused draft.
      outcomes: plan.outcomes.map((o) => withRefusal(o, refused.get(o.line))),
      totals: { balance: balance.toFixed(2) },
      notices: this.notices(failed ? 0 : debtors.length, goLiveDate),
    };
  }

  /** The batch's new customers, on the encrypted path; E.164 → id. */
  private async createNew(
    ctx: ImportContext,
    creates: CustomerPlan['creates'],
  ): Promise<Map<string, string>> {
    if (!creates.length) return new Map();
    const { ids } = await this.customers.importBatch(
      ctx.businessId,
      creates,
      ctx.actor,
    );
    return ids;
  }

  /** The balances onto the opening draft; the refusal as a row problem, if any. */
  private async putOnDraft(
    ctx: ImportContext,
    w: { debtors: Debtor[]; goLiveDate: string },
  ): Promise<RowIssue | null> {
    try {
      await this.opening.importDebtors(
        ctx.businessId,
        w.debtors,
        w.goLiveDate,
        ctx.actor,
      );
      return null;
    } catch (e) {
      if (!(e instanceof HttpException) || e.getStatus() >= 500) throw e;
      const body = e.getResponse() as { details?: { reason?: string } };
      const posted = body?.details?.reason === 'posted';
      return {
        code: posted ? 'opening_posted' : 'write_failed',
        field: 'openingBalance',
      };
    }
  }
}
