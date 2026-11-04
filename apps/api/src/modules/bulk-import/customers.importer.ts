import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomerService } from 'src/modules/customer';
import { LedgerOpeningService } from 'src/modules/ledger';
import {
  customerPhoneOf,
  planCustomerRows,
  prepareCustomerRows,
  type CustomerLookups,
} from './import-parties';
import type { ImportRecord, RowIssue } from './import-records';
import type {
  EntityImporter,
  ImportContext,
  ImportNotice,
  ImportResult,
} from './importer';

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
    const { ids } = plan.creates.length
      ? await this.customers.importBatch(
          ctx.businessId,
          plan.creates,
          ctx.actor,
        )
      : { ids: new Map<string, string>() };
    const idOf = (phone: string) =>
      ids.get(phone) ?? lookups.existing.get(phone);
    const all = plan.balances.map((b) => ({
      line: b.line,
      customerId: idOf(b.phoneE164),
      amount: b.amount,
    }));
    // A customer merged or erased meanwhile: its balance reports the row,
    // never silently drops off.
    const lost = new Set(all.filter((d) => !d.customerId).map((d) => d.line));
    const debtors = all.filter(
      (d): d is { line: number; customerId: string; amount: number } =>
        !!d.customerId,
    );
    let failed: RowIssue | null = null;
    try {
      await this.opening.importDebtors(
        ctx.businessId,
        debtors,
        goLiveDate,
        ctx.actor,
      );
    } catch (e) {
      if (!(e instanceof HttpException) || e.getStatus() >= 500) throw e;
      const body = e.getResponse() as { details?: { reason?: string } };
      failed = {
        code:
          body?.details?.reason === 'posted'
            ? 'opening_posted'
            : 'write_failed',
        field: 'openingBalance',
      };
    }
    const failedLines = new Set(failed ? debtors.map((d) => d.line) : []);
    const balance = failed
      ? new Prisma.Decimal(0)
      : debtors.reduce((s, d) => s.add(d.amount), new Prisma.Decimal(0));
    const lostIssue: RowIssue = { code: 'write_failed', field: 'openingBalance' };
    return {
      // The customer is created either way; only the balance row reports a refused draft.
      outcomes: plan.outcomes.map((o) =>
        failedLines.has(o.line)
          ? { ...o, action: 'error', issues: [failed], changes: undefined }
          : lost.has(o.line)
            ? { ...o, action: 'error', issues: [lostIssue], changes: undefined }
            : o,
      ),
      totals: { balance: balance.toFixed(2) },
      notices: this.notices(failed ? 0 : debtors.length, goLiveDate),
    };
  }
}
