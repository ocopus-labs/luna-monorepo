import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { settingsVersionOf } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { TaxSettings, TaxRegime } from './interfaces';
import { DEFAULT_TAX_SETTINGS } from './interfaces';
import { REGIME_CONFIGS } from './utils/regime-config';
import { validateRegistrationNumber } from './utils/tax-validators';
import { assignInvoiceNumberInTx } from './utils/invoice-number';
import { loadCreditNotes, type CreditNoteSummary } from './utils/credit-notes';
import {
  buildGstReturn,
  type GstFigures,
  type GstHsnRow,
  type GstRateSlab,
  type GstReturn,
} from './utils/gst-return';
import { loadBuyers, loadReturnInvoices } from './utils/return-data';
import {
  businessFinanceContext,
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import { financialYearFor } from './utils/invoice-number';

export type GstHsnSummaryEntry = GstHsnRow;

/** The GST summary for a period (finance-brief §5.4, FIN-FR-47..50). */
export interface GstSummary {
  period: {
    /** Legacy names of `from` / `to`. */
    startDate: string;
    endDate: string;
    /** First and last day, inclusive, `YYYY-MM-DD` in `timeZone`. */
    from: string;
    to: string;
    timeZone: string;
  };
  currency: string;
  /** When these figures were computed. */
  asOf: string;
  /** Invoices: settled orders dated by `invoicedAt` (D10). */
  orderCount: number;
  invoiceValue: number;
  /** After discount, service charge included (BE-FIN-06). */
  totalTaxableValue: number;
  cgstCollected: number;
  sgstCollected: number;
  igstCollected: number;
  /** Components other than CGST/SGST/IGST (cess). */
  otherTaxCollected: number;
  totalTaxCollected: number;
  /** Per line rate (BE-FIN-27). */
  rateSummary: Array<GstRateSlab & { orderCount: number }>;
  hsnSummary: GstHsnSummaryEntry[];
  /** GSTR-1 split: registered buyers, B2C large, B2C small. */
  supplies: GstReturn['supplies'];
  /** Completed refunds in the period, reported as credit notes. */
  creditNotes: CreditNoteSummary;
  /** Invoices minus credit notes. */
  net: GstFigures;
  /** Tax on invoices minus tax on credit notes (may be negative). */
  netTaxLiability: number;
  /** 'adjustment carried forward' when netTaxLiability is negative. */
  netTaxLiabilityLabel: 'payable' | 'adjustment carried forward';
}

@Injectable()
export class TaxService {
  private readonly logger = new Logger(TaxService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getSettings(
    businessId: string,
  ): Promise<TaxSettings & { version: number }> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      ...DEFAULT_TAX_SETTINGS,
      ...(settings?.tax as Partial<TaxSettings>),
      version: settingsVersionOf(settings, 'tax'),
    };
  }

  async updateSettings(
    businessId: string,
    input: Partial<TaxSettings> & { expectedVersion?: number },
    userId: string,
  ): Promise<TaxSettings & { version: number }> {
    const { expectedVersion, ...updates } = input;
    // GSTINs are upper case; a pasted one often isn't (BE-SET-06).
    if (typeof updates.registrationNumber === 'string') {
      updates.registrationNumber = updates.registrationNumber
        .trim()
        .toUpperCase();
    }
    // Read-modify-write under the business row lock (business-settings.util).
    return this.prisma.$transaction(async (tx) => {
      const existingSettings = await readSettingsForUpdate(tx, businessId);
      assertSettingsVersion(existingSettings, 'tax', expectedVersion);
      const currentTax = {
        ...DEFAULT_TAX_SETTINGS,
        ...(existingSettings?.tax as Partial<TaxSettings>),
      };

      const newTax: TaxSettings = {
        ...currentTax,
        ...updates,
        // Merge nested configs rather than replacing
        ...(updates.gstConfig && {
          gstConfig: { ...currentTax.gstConfig, ...updates.gstConfig },
        }),
        ...(updates.vatConfig && {
          vatConfig: { ...currentTax.vatConfig, ...updates.vatConfig },
        }),
        ...(updates.salesTaxConfig && {
          salesTaxConfig: {
            ...currentTax.salesTaxConfig,
            ...updates.salesTaxConfig,
          },
        }),
      };

      // A registration number is checked on save, not only by Validate:
      // an invalid GSTIN would print on every invoice (BE-SET-06).
      if (
        newTax.registrationNumber &&
        (updates.registrationNumber !== undefined ||
          updates.regime !== undefined)
      ) {
        const check = validateRegistrationNumber(
          newTax.regime,
          newTax.registrationNumber,
        );
        if (!check.valid) {
          throw new BadRequestException({
            code: 'TAX_REGISTRATION_INVALID',
            message: check.error || 'Not a valid registration number.',
            details: { error: check.error ?? null },
          });
        }
      }

      const nextSettings = bumpSettingsVersions(
        { ...existingSettings, tax: newTax },
        ['tax'],
      );
      await tx.restaurant.update({
        where: { id: businessId },
        data: { settings: nextSettings as object },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'tax.settings_updated',
          resource: 'tax',
          details: { changes: updates } as object,
        },
      });
      return { ...newTax, version: settingsVersionOf(nextSettings, 'tax') };
    });
  }

  async validateRegistration(regime: TaxRegime, registrationNumber: string) {
    return validateRegistrationNumber(regime, registrationNumber);
  }

  getRegimes() {
    return Object.entries(REGIME_CONFIGS).map(([key, config]) => ({
      id: key as TaxRegime,
      name: config.name,
      registrationLabel: config.registrationLabel,
      componentNames: config.componentNames,
      standardRates: config.standardRates,
      taxCodeLabel: config.taxCodeLabel,
      regions: config.regions,
      categories: config.categories,
    }));
  }

  getRegimeConfig(regime: TaxRegime) {
    const config = REGIME_CONFIGS[regime];
    if (!config) {
      throw new BadRequestException(`Unknown tax regime: ${regime}`);
    }
    return config;
  }

  async generateInvoiceNumber(businessId: string): Promise<string> {
    const taxSettings = await this.getSettings(businessId);

    if (!taxSettings.enabled) {
      throw new BadRequestException('Tax is not enabled for this business');
    }

    const { timeZone } = await businessFinanceContext(this.prisma, businessId);
    const fy = this.getCurrentFinancialYear(
      taxSettings.financialYearStart,
      timeZone,
    );
    const prefix = taxSettings.invoicePrefix || 'INV';

    const result = await this.prisma.$transaction(async (tx) => {
      // Upsert the counter — create if not exists, increment if exists
      const counter = await tx.invoiceCounter.upsert({
        where: {
          restaurantId_financialYear: {
            restaurantId: businessId,
            financialYear: fy,
          },
        },
        update: {
          lastNumber: { increment: 1 },
        },
        create: {
          restaurantId: businessId,
          financialYear: fy,
          lastNumber: 1,
        },
      });

      return this.formatInvoiceNumber(prefix, fy, counter.lastNumber);
    });

    return result;
  }

  /**
   * Assign the next invoice number using the caller's transaction, so the
   * counter increment commits or rolls back with the payment that made the
   * order fully paid (no burnt numbers when that payment fails). Returns null
   * when tax/invoicing is not enabled for the business.
   */
  generateInvoiceNumberInTx(
    tx: Pick<Prisma.TransactionClient, 'invoiceCounter' | 'restaurant'>,
    businessId: string,
  ): Promise<string | null> {
    return assignInvoiceNumberInTx(tx, businessId);
  }

  /** The current financial year, in the business timezone when given (D10). */
  getCurrentFinancialYear(startMonth: number, timeZone?: string): string {
    return financialYearFor(startMonth, new Date(), timeZone);
  }

  private formatInvoiceNumber(prefix: string, fy: string, seq: number): string {
    const paddedSeq = String(seq).padStart(4, '0');
    return `${prefix}/${fy}/${paddedSeq}`;
  }

  async getGstSummary(
    businessId: string,
    from: string | undefined,
    to: string | undefined,
  ): Promise<GstSummary> {
    const { timeZone, currency } = await businessFinanceContext(
      this.prisma,
      businessId,
    );
    const range = parseFinanceRange(from, to, timeZone);
    const settings = await this.getSettings(businessId);
    if (!settings.enabled || settings.regime !== 'gst_india') {
      throw new ConflictException({
        code: 'GST_NOT_ENABLED',
        message:
          'GST is for GST-registered businesses. Turn on GST in Settings → Tax.',
        details: { regime: settings.enabled ? settings.regime : null },
      });
    }

    const ret = await this.loadGstReturn(businessId, range, settings, currency);
    return {
      period: {
        startDate: range.from,
        endDate: range.to,
        from: range.from,
        to: range.to,
        timeZone,
      },
      currency,
      asOf: new Date().toISOString(),
      orderCount: ret.invoices.invoiceCount,
      invoiceValue: ret.invoices.invoiceValue,
      totalTaxableValue: ret.invoices.taxableValue,
      cgstCollected: ret.invoices.cgst,
      sgstCollected: ret.invoices.sgst,
      igstCollected: ret.invoices.igst,
      otherTaxCollected: ret.invoices.otherTax,
      totalTaxCollected: ret.invoices.totalTax,
      rateSummary: ret.rateSummary.map((r) => ({
        ...r,
        orderCount: r.invoiceCount,
      })),
      hsnSummary: ret.hsnSummary,
      supplies: ret.supplies,
      creditNotes: ret.creditNotes,
      net: ret.net,
      netTaxLiability: ret.netTaxLiability,
      netTaxLiabilityLabel: ret.netTaxLiabilityLabel,
    };
  }

  /**
   * The GST return for `range` (BE-FIN-21): the one aggregation the summary
   * and the tax export both serialise, so they agree to the paisa. Invoices
   * are settled orders in the business currency dated by `invoicedAt` (D10;
   * an order not yet stamped falls back to its creation); buyers' GSTINs are
   * decrypted only to split B2B from B2C.
   */
  async loadGstReturn(
    businessId: string,
    range: FinanceRange,
    settings: TaxSettings,
    currency: string,
  ): Promise<GstReturn> {
    const invoices = await loadReturnInvoices(
      this.prisma,
      businessId,
      range,
      currency,
    );
    const buyers = await loadBuyers(
      this.prisma,
      businessId,
      invoices.map((o) => o.customerId),
    );
    const creditNotes = await loadCreditNotes(this.prisma, businessId, {
      start: range.start,
      end: range.end,
      timeZone: range.timeZone,
      currency,
    });
    return buildGstReturn({
      invoices,
      creditNotes,
      buyers,
      timeZone: range.timeZone,
      placeOfSupply:
        settings.gstConfig?.placeOfSupply || settings.regionCode || '',
    });
  }
}
