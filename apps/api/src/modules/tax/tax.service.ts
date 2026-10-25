import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import {
  aggregatorSettingsOf,
  defaultHsnFor,
  INVOICE_PREFIX_MAX_LENGTH,
  INVOICE_PREFIX_PATTERN,
  isValidGstin,
  isValidInvoicePrefix,
  normalizeGstin,
  settingsVersionOf,
} from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import type { TaxSettings, TaxRegime } from './interfaces';
import {
  resolveTaxSettings,
  TAX_SETTINGS_ROW_SELECT,
} from './utils/tax-settings';
import { REGIME_CONFIGS } from './utils/regime-config';
import { validateRegistrationNumber } from './utils/tax-validators';
import { assertSeriesPrefixFree } from './utils/gstin-registry';
import { isItemPriceInclusion } from './dto/update-tax-settings.dto';
import {
  assignInvoiceNumberInTx,
  previewInvoiceNumber,
  type InvoiceNumberPreview,
} from './utils/invoice-number';
import { loadCreditNotes, type CreditNoteSummary } from './utils/credit-notes';
import {
  buildGstReturn,
  type GstFigures,
  type GstHsnRow,
  type GstEcoSupplies,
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
  /** AG-04: GSTR-1 Table 14(b), app orders whose GST the operator pays. */
  ecoSupplies: GstEcoSupplies;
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

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  async getSettings(
    businessId: string,
  ): Promise<TaxSettings & { version: number }> {
    const restaurant = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: TAX_SETTINGS_ROW_SELECT,
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      ...resolveTaxSettings(restaurant),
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
    // OFF-00: a new prefix must keep every invoice number within 16
    // characters (CGST Rule 46(b)). A stored longer prefix is left alone;
    // the formatter derives a compliant one from it until the owner picks a
    // new one (Settings › Tax says so). The DTO checks the same for HTTP;
    // this covers every other caller (MCP).
    if (updates.invoicePrefix !== undefined) {
      const prefix = String(updates.invoicePrefix).trim();
      if (!isValidInvoicePrefix(prefix)) {
        throw new BadRequestException({
          code: 'INVOICE_PREFIX_INVALID',
          message: `Use 1 to ${INVOICE_PREFIX_MAX_LENGTH} letters or numbers for the invoice prefix, not starting with 0, so invoice numbers stay within 16 characters.`,
          details: {
            maxLength: INVOICE_PREFIX_MAX_LENGTH,
            pattern: INVOICE_PREFIX_PATTERN.source,
          },
        });
      }
      updates.invoicePrefix = prefix;
    }
    // TAX-2: the DTO checks this for HTTP; this covers every other caller (MCP).
    if (
      updates.itemPriceInclusion !== undefined &&
      !isItemPriceInclusion(updates.itemPriceInclusion)
    ) {
      throw new BadRequestException(
        'itemPriceInclusion must map item ids to true or false.',
      );
    }
    if (
      updates.pricesIncludeTax !== undefined &&
      typeof updates.pricesIncludeTax !== 'boolean'
    ) {
      throw new BadRequestException('pricesIncludeTax must be true or false.');
    }
    // Read-modify-write under the business row lock (business-settings.util).
    return this.prisma
      .$transaction(async (tx) => {
        const existingSettings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(existingSettings, 'tax', expectedVersion);
        const locale = await tx.business.findUnique({
          where: { id: businessId },
          select: { currency: true, address: true, timezone: true },
        });
        const storedTax = (existingSettings?.tax ?? {}) as Partial<TaxSettings>;
        const currentTax = resolveTaxSettings({
          currency: locale?.currency,
          address: locale?.address,
          settings: existingSettings,
        });
        // An FY start the business never chose follows the merged regime and
        // the business's country (April in India), and is stored from now on,
        // so a save that doesn't send it (switching tax off, MCP) can't pin
        // January.
        const financialYearStart =
          updates.financialYearStart ??
          resolveTaxSettings({
            currency: locale?.currency,
            address: locale?.address,
            settings: {
              ...existingSettings,
              tax: { ...storedTax, ...updates },
            },
          }).financialYearStart;

        const newTax: TaxSettings = {
          ...currentTax,
          ...updates,
          financialYearStart,
          // Merge nested configs rather than replacing
          ...(updates.gstConfig && {
            gstConfig: {
              ...currentTax.gstConfig,
              ...updates.gstConfig,
              // TAX-3: one field of the deadline config keeps the others.
              ...((currentTax.gstConfig?.einvoice ||
                updates.gstConfig.einvoice) && {
                einvoice: {
                  ...currentTax.gstConfig?.einvoice,
                  ...updates.gstConfig.einvoice,
                },
              }),
            },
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

        // RX-23: a GSTIN is stored normalised (no spaces, dashes or dots),
        // and that is what is validated.
        if (newTax.regime === 'gst_india' && newTax.registrationNumber) {
          newTax.registrationNumber =
            normalizeGstin(newTax.registrationNumber) ?? '';
        }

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

        // RX-23: outlets on one GSTIN share its series, so this business may
        // not take a prefix another outlet on the GSTIN (same owner or
        // company) uses this FY. Only checked when a field that decides the
        // series changes, so an older clash doesn't block unrelated saves.
        if (
          newTax.enabled &&
          newTax.regime === 'gst_india' &&
          isValidGstin(newTax.registrationNumber) &&
          (updates.registrationNumber !== undefined ||
            updates.regime !== undefined ||
            updates.invoicePrefix !== undefined ||
            updates.enabled !== undefined)
        ) {
          await assertSeriesPrefixFree(tx, {
            businessId,
            userId,
            gstin: newTax.registrationNumber,
            prefix: newTax.invoicePrefix,
            financialYear: financialYearFor(
              newTax.financialYearStart,
              new Date(),
              locale?.timezone ?? undefined,
            ),
          });
        }

        const nextSettings = bumpSettingsVersions(
          { ...existingSettings, tax: newTax },
          ['tax'],
        );
        await tx.business.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });

        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'tax.settings_updated',
            resource: 'tax',
            details: { changes: updates } as object,
          },
        });
        return { ...newTax, version: settingsVersionOf(nextSettings, 'tax') };
      })
      .then((saved) => {
        // After commit: other devices reload (BE-READ-03).
        emitSettingsChanged(
          this.eventEmitter,
          businessId,
          { versions: { tax: saved.version } },
          ['tax'],
        );
        return saved;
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

  /**
   * What the next invoice number would be (MCP `preview-next-invoice-number`).
   * Read-only: it never touches the counter. Numbers are only issued by the
   * payment that makes an order fully paid (`assignInvoiceNumberInTx`), so
   * nothing outside a real invoice can leave a gap in the series (Rule 46).
   */
  async previewNextInvoiceNumber(
    businessId: string,
  ): Promise<InvoiceNumberPreview> {
    const preview = await previewInvoiceNumber(this.prisma, businessId);
    if (!preview) {
      throw new BadRequestException('Tax is not enabled for this business');
    }
    return preview;
  }

  /**
   * Assign the next invoice number using the caller's transaction, so the
   * counter increment commits or rolls back with the payment that made the
   * order fully paid (no burnt numbers when that payment fails). Returns null
   * when tax/invoicing is not enabled for the business.
   */
  generateInvoiceNumberInTx(
    tx: Pick<Prisma.TransactionClient, 'invoiceCounter' | 'business'>,
    businessId: string,
  ): Promise<string | null> {
    return assignInvoiceNumberInTx(tx, businessId);
  }

  /** The current financial year, in the business timezone when given (D10). */
  getCurrentFinancialYear(startMonth: number, timeZone?: string): string {
    return financialYearFor(startMonth, new Date(), timeZone);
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
      ecoSupplies: ret.ecoSupplies,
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
    const window = {
      start: range.start,
      end: range.end,
      timeZone: range.timeZone,
      currency,
    };
    const [creditNotes, ecoCreditNotes, business] = await Promise.all([
      loadCreditNotes(this.prisma, businessId, window),
      loadCreditNotes(this.prisma, businessId, {
        ...window,
        taxRegime: 'ecom_9_5',
      }),
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { settings: true, type: true },
      }),
    ]);
    // Table 14(b) is reported per operator GSTIN (Settings › Online apps).
    const operatorGstins = new Map(
      aggregatorSettingsOf(business?.settings).channels.map((c) => [
        c.channel as string,
        c.operatorGstin,
      ]),
    );
    return buildGstReturn({
      invoices,
      creditNotes,
      ecoCreditNotes,
      operatorGstins,
      buyers,
      timeZone: range.timeZone,
      placeOfSupply:
        settings.gstConfig?.placeOfSupply || settings.regionCode || '',
      // QA P1-9: a restaurant's line with no HSN/SAC is SAC 996331.
      defaultHsn: defaultHsnFor(business?.type),
    });
  }
}
