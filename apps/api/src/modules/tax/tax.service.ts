import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { settingsVersionOf } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { TaxSettings, TaxRegime, TaxBreakdown } from './interfaces';
import { DEFAULT_TAX_SETTINGS } from './interfaces';
import { REGIME_CONFIGS } from './utils/regime-config';
import { validateRegistrationNumber } from './utils/tax-validators';
import { assignInvoiceNumberInTx } from './utils/invoice-number';
import {
  loadCreditNotes,
  netTaxLiabilityLabel,
  type CreditNoteSummary,
} from './utils/credit-notes';
import { INVOICED_PAYMENT_STATUSES } from 'src/lib/payments';

export interface GstHsnSummaryEntry {
  hsnCode: string;
  description: string;
  quantity: number;
  taxableValue: number;
  rate: number;
  cgst: number;
  sgst: number;
  igst: number;
  totalTax: number;
}

export interface GstSummary {
  period: { startDate: string; endDate: string };
  orderCount: number;
  totalTaxableValue: number;
  cgstCollected: number;
  sgstCollected: number;
  igstCollected: number;
  totalTaxCollected: number;
  rateSummary: Array<{
    rate: number;
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    totalTax: number;
    orderCount: number;
  }>;
  hsnSummary: GstHsnSummaryEntry[];
  /** Completed refunds in the period, reported as credit notes. */
  creditNotes: CreditNoteSummary;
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

    const fy = this.getCurrentFinancialYear(taxSettings.financialYearStart);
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

  getCurrentFinancialYear(startMonth: number): string {
    const now = new Date();
    const currentMonth = now.getMonth() + 1; // 1-based
    const currentYear = now.getFullYear();

    if (startMonth === 1) {
      return String(currentYear);
    }

    // For non-January starts (e.g., April for India)
    if (currentMonth >= startMonth) {
      return `${currentYear}-${String(currentYear + 1).slice(2)}`;
    }
    return `${currentYear - 1}-${String(currentYear).slice(2)}`;
  }

  private formatInvoiceNumber(prefix: string, fy: string, seq: number): string {
    const paddedSeq = String(seq).padStart(4, '0');
    return `${prefix}/${fy}/${paddedSeq}`;
  }

  async getGstSummary(
    businessId: string,
    startDate: string,
    endDate: string,
  ): Promise<GstSummary> {
    if (!startDate || !endDate) {
      throw new BadRequestException('startDate and endDate are required');
    }

    const from = new Date(startDate);
    const to = new Date(endDate);
    to.setHours(23, 59, 59, 999);

    if (isNaN(from.getTime()) || isNaN(to.getTime())) {
      throw new BadRequestException('Invalid date range');
    }

    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { id: true },
    });
    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    // Invoices: every settled order, refunded or not, at invoice value.
    // Refunds are reported separately as credit notes (below).
    const orders = await this.prisma.order.findMany({
      where: {
        restaurantId: businessId,
        paymentStatus: { in: [...INVOICED_PAYMENT_STATUSES] },
        createdAt: { gte: from, lte: to },
        deletedAt: null,
      },
      select: {
        id: true,
        pricing: true,
      },
    });

    let totalTaxableValue = 0;
    let cgstCollected = 0;
    let sgstCollected = 0;
    let igstCollected = 0;
    let totalTaxCollected = 0;

    const rateMap = new Map<
      number,
      {
        taxableValue: number;
        cgst: number;
        sgst: number;
        igst: number;
        totalTax: number;
        orderCount: number;
      }
    >();

    const hsnMap = new Map<string, GstHsnSummaryEntry>();

    for (const order of orders) {
      const pricing = order.pricing as unknown as {
        subtotal: number;
        taxRate: number;
        taxAmount: number;
        total: number;
        taxBreakdown?: TaxBreakdown;
      };

      if (!pricing) continue;

      const subtotal = pricing.subtotal || 0;
      const taxAmount = pricing.taxAmount || 0;
      const breakdown = pricing.taxBreakdown;

      totalTaxableValue += subtotal;
      totalTaxCollected += taxAmount;

      const componentTotals = breakdown?.componentTotals || {};
      const cgst = componentTotals['CGST'] || 0;
      const sgst = componentTotals['SGST'] || 0;
      const igst = componentTotals['IGST'] || 0;

      cgstCollected += cgst;
      sgstCollected += sgst;
      igstCollected += igst;

      const rate = pricing.taxRate || 0;
      const existing = rateMap.get(rate);
      if (existing) {
        existing.taxableValue += subtotal;
        existing.cgst += cgst;
        existing.sgst += sgst;
        existing.igst += igst;
        existing.totalTax += taxAmount;
        existing.orderCount += 1;
      } else {
        rateMap.set(rate, {
          taxableValue: subtotal,
          cgst,
          sgst,
          igst,
          totalTax: taxAmount,
          orderCount: 1,
        });
      }

      // HSN breakdown from tax breakdown items
      if (breakdown?.items) {
        for (const item of breakdown.items) {
          const hsnCode = item.taxCode || 'NA';
          let hsnEntry = hsnMap.get(hsnCode);
          if (!hsnEntry) {
            hsnEntry = {
              hsnCode,
              description: item.itemName,
              quantity: 0,
              taxableValue: 0,
              rate: item.taxRate,
              cgst: 0,
              sgst: 0,
              igst: 0,
              totalTax: 0,
            };
            hsnMap.set(hsnCode, hsnEntry);
          }
          hsnEntry.quantity += 1;
          hsnEntry.taxableValue += item.taxableValue;
          for (const comp of item.components) {
            if (comp.name === 'CGST') hsnEntry.cgst += comp.amount;
            else if (comp.name === 'SGST') hsnEntry.sgst += comp.amount;
            else if (comp.name === 'IGST') hsnEntry.igst += comp.amount;
          }
          hsnEntry.totalTax += item.totalTax;
        }
      }
    }

    const round = (v: number) => Math.round(v * 100) / 100;
    const creditNotes = await loadCreditNotes(
      this.prisma,
      businessId,
      from,
      to,
    );

    return {
      period: { startDate, endDate },
      creditNotes,
      netTaxLiability: round(totalTaxCollected - creditNotes.totalTax),
      netTaxLiabilityLabel: netTaxLiabilityLabel(
        round(totalTaxCollected - creditNotes.totalTax),
      ),
      orderCount: orders.length,
      totalTaxableValue: round(totalTaxableValue),
      cgstCollected: round(cgstCollected),
      sgstCollected: round(sgstCollected),
      igstCollected: round(igstCollected),
      totalTaxCollected: round(totalTaxCollected),
      rateSummary: Array.from(rateMap.entries())
        .map(([rate, data]) => ({
          rate,
          taxableValue: round(data.taxableValue),
          cgst: round(data.cgst),
          sgst: round(data.sgst),
          igst: round(data.igst),
          totalTax: round(data.totalTax),
          orderCount: data.orderCount,
        }))
        .sort((a, b) => a.rate - b.rate),
      hsnSummary: Array.from(hsnMap.values()).map((h) => ({
        ...h,
        taxableValue: round(h.taxableValue),
        cgst: round(h.cgst),
        sgst: round(h.sgst),
        igst: round(h.igst),
        totalTax: round(h.totalTax),
      })),
    };
  }
}
