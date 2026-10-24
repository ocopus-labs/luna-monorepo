import type {
  TaxSettings,
  TaxBreakdown,
  TaxComponent,
  ItemTaxBreakdown,
} from './pricing-tax-types';
import type { TaxRegime } from './misc';

interface TaxableItem {
  id: string;
  name: string;
  taxCode?: string;
  taxCategory?: string;
  customTaxRate?: number;
  /** The taxable value reported on the line (and summed in the rate summary). */
  taxableValue: number;
  /**
   * TAX-2: the value each tax head is computed on, when it differs from the
   * reported `taxableValue`. A tax-inclusive line back-calculates its taxable
   * value from the inclusive price; when no paisa value makes taxable + tax
   * land exactly on that price, the heads are computed on the back-calculated
   * value and the reported taxable value absorbs the residual
   * (`pricing-tax-inclusive.ts`). Absent = `taxableValue` (every
   * tax-exclusive line).
   */
  taxBase?: number;
  /** TAX-2: the line's price includes the tax (carried onto the breakdown). */
  taxInclusive?: boolean;
}

function roundTo2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * One tax head on a base, rounded to the paisa on its own (CGST and SGST are
 * each rounded, never their sum). Every calculator below and the TAX-2
 * inclusive back-calculation use this one expression, so they agree to the
 * last float bit.
 */
export function taxHeadAmount(base: number, headRate: number): number {
  return roundTo2((base * headRate) / 100);
}

/**
 * The head rates a line at `rate` is split into under these settings: CGST +
 * SGST (half each) intra-state under GST India, IGST inter-state, one head
 * for every other regime. TAX-2 reads it to back-calculate an inclusive line
 * exactly as the calculator will tax it.
 */
export function taxHeadRates(
  settings: Pick<TaxSettings, 'regime' | 'regionCode'>,
  customerRegionCode: string | undefined,
  rate: number,
): number[] {
  if (settings.regime !== 'gst_india') return [rate];
  const businessState = settings.regionCode;
  const customerState = customerRegionCode || businessState;
  return businessState !== customerState ? [rate] : [rate / 2, rate / 2];
}

/** The reported fields every calculator copies from a taxable item. */
function itemOf(item: TaxableItem) {
  return {
    itemId: item.id,
    itemName: item.name,
    taxCode: item.taxCode,
    taxableValue: item.taxableValue,
    ...(item.taxInclusive === true && { taxInclusive: true as const }),
  };
}

const baseOf = (item: TaxableItem) => item.taxBase ?? item.taxableValue;

function calculateGstIndia(
  items: TaxableItem[],
  settings: TaxSettings,
  customerRegionCode?: string,
): TaxBreakdown {
  const businessState = settings.regionCode;
  const customerState = customerRegionCode || businessState;
  const isInterState = businessState !== customerState;

  const itemBreakdowns: ItemTaxBreakdown[] = [];

  for (const item of items) {
    const rate = item.customTaxRate ?? settings.defaultTaxRate;
    const base = baseOf(item);
    let components: TaxComponent[];

    if (isInterState) {
      components = [{ name: 'IGST', rate, amount: taxHeadAmount(base, rate) }];
    } else {
      const halfRate = rate / 2;
      components = [
        { name: 'CGST', rate: halfRate, amount: taxHeadAmount(base, halfRate) },
        { name: 'SGST', rate: halfRate, amount: taxHeadAmount(base, halfRate) },
      ];
    }

    const totalTax = components.reduce((sum, c) => sum + c.amount, 0);

    itemBreakdowns.push({
      ...itemOf(item),
      taxRate: rate,
      components,
      totalTax,
    });
  }

  return buildBreakdown('gst_india', itemBreakdowns, {
    isInterState,
    placeOfSupply: customerState,
    businessState,
  });
}

function calculateVat(
  items: TaxableItem[],
  settings: TaxSettings,
): TaxBreakdown {
  const itemBreakdowns: ItemTaxBreakdown[] = [];

  for (const item of items) {
    const rate = item.customTaxRate ?? settings.defaultTaxRate;
    const vatAmount = taxHeadAmount(baseOf(item), rate);

    const components: TaxComponent[] = [
      { name: 'VAT', rate, amount: vatAmount },
    ];

    itemBreakdowns.push({
      ...itemOf(item),
      taxRate: rate,
      components,
      totalTax: vatAmount,
    });
  }

  const regime = settings.regime === 'vat_uk' ? 'vat_uk' : 'vat_eu';
  return buildBreakdown(regime, itemBreakdowns, {
    reverseCharge: settings.vatConfig?.reverseChargeApplicable,
  });
}

function calculateSalesTax(
  items: TaxableItem[],
  settings: TaxSettings,
): TaxBreakdown {
  const itemBreakdowns: ItemTaxBreakdown[] = [];

  for (const item of items) {
    const rate = item.customTaxRate ?? settings.defaultTaxRate;
    const taxAmount = taxHeadAmount(baseOf(item), rate);

    // For US, the default rate is the combined rate (state + local)
    // We report it as a single "State Tax" component for simplicity
    const components: TaxComponent[] = [
      { name: 'State Tax', rate, amount: taxAmount },
    ];

    itemBreakdowns.push({
      ...itemOf(item),
      taxRate: rate,
      components,
      totalTax: taxAmount,
    });
  }

  return buildBreakdown('sales_tax_us', itemBreakdowns, {
    regionCode: settings.regionCode,
  });
}

function calculateCustomTax(
  items: TaxableItem[],
  settings: TaxSettings,
): TaxBreakdown {
  const itemBreakdowns: ItemTaxBreakdown[] = [];

  for (const item of items) {
    const rate = item.customTaxRate ?? settings.defaultTaxRate;
    const taxAmount = taxHeadAmount(baseOf(item), rate);

    const components: TaxComponent[] = [
      { name: 'Tax', rate, amount: taxAmount },
    ];

    itemBreakdowns.push({
      ...itemOf(item),
      taxRate: rate,
      components,
      totalTax: taxAmount,
    });
  }

  return buildBreakdown('custom', itemBreakdowns);
}

function buildBreakdown(
  regime: TaxRegime,
  items: ItemTaxBreakdown[],
  metadata?: Record<string, unknown>,
): TaxBreakdown {
  // Aggregate component totals
  const componentTotals: Record<string, number> = {};
  for (const item of items) {
    for (const comp of item.components) {
      componentTotals[comp.name] =
        (componentTotals[comp.name] || 0) + comp.amount;
    }
  }

  // Round component totals
  for (const key of Object.keys(componentTotals)) {
    componentTotals[key] = roundTo2(componentTotals[key]);
  }

  // Build rate summary
  const rateMap = new Map<
    number,
    { taxableValue: number; components: Record<string, number>; total: number }
  >();
  for (const item of items) {
    const existing = rateMap.get(item.taxRate);
    if (existing) {
      existing.taxableValue += item.taxableValue;
      existing.total += item.totalTax;
      for (const comp of item.components) {
        existing.components[comp.name] =
          (existing.components[comp.name] || 0) + comp.amount;
      }
    } else {
      const components: Record<string, number> = {};
      for (const comp of item.components) {
        components[comp.name] = comp.amount;
      }
      rateMap.set(item.taxRate, {
        taxableValue: item.taxableValue,
        components,
        total: item.totalTax,
      });
    }
  }

  const rateSummary = Array.from(rateMap.entries())
    .map(([rate, data]) => ({
      rate,
      taxableValue: roundTo2(data.taxableValue),
      components: Object.fromEntries(
        Object.entries(data.components).map(([k, v]) => [k, roundTo2(v)]),
      ),
      total: roundTo2(data.total),
    }))
    .sort((a, b) => a.rate - b.rate);

  const totalTax = roundTo2(
    items.reduce((sum, item) => sum + item.totalTax, 0),
  );

  return {
    regime,
    items,
    componentTotals,
    rateSummary,
    totalTax,
    metadata,
  };
}

const CALCULATORS: Record<
  TaxRegime,
  (
    items: TaxableItem[],
    settings: TaxSettings,
    customerRegion?: string,
  ) => TaxBreakdown
> = {
  gst_india: calculateGstIndia,
  vat_eu: calculateVat,
  vat_uk: calculateVat,
  sales_tax_us: calculateSalesTax,
  custom: calculateCustomTax,
};

export function calculateTaxForOrder(
  items: TaxableItem[],
  taxSettings: TaxSettings,
  customerRegionCode?: string,
): TaxBreakdown {
  const calculator = CALCULATORS[taxSettings.regime];
  return calculator(items, taxSettings, customerRegionCode);
}

export type { TaxableItem };
