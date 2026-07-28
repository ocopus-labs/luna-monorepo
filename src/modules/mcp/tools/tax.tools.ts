import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { McpContext } from '../interfaces';
import { TaxRegime, TaxSettings } from 'src/modules/tax';

const REGIMES = [
  'gst_india',
  'vat_eu',
  'vat_uk',
  'sales_tax_us',
  'custom',
] as const;

export function registerTaxTools(server: McpServer, ctx: McpContext) {
  if (!ctx.hasScope('tax')) return;

  if (ctx.hasPermission('billing:read_invoice')) {
    server.tool(
      'get-tax-settings',
      'Get the tax configuration for this business — regime, registration number, legal name, region, default rate and invoice numbering prefix',
      {},
      async () => {
        const result = await ctx.taxService.getSettings(ctx.businessId);
        await ctx.audit('tax.settings.read', 'tax', null);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'list-tax-regimes',
      'List the tax regimes the platform supports (GST India, EU VAT, UK VAT, US sales tax, custom)',
      {},
      () => {
        const result = ctx.taxService.getRegimes();
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-tax-regime-config',
      'Get the configuration for a tax regime: registration format, tax component names, standard rates, regions and categories',
      {
        regime: z.enum(REGIMES).describe('Which tax regime to describe'),
      },
      ({ regime }) => {
        const result = ctx.taxService.getRegimeConfig(regime as TaxRegime);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'validate-tax-registration',
      'Check whether a tax registration number is well formed for a given regime (e.g. a GSTIN for gst_india). Format check only — this does not contact any government portal.',
      {
        regime: z.enum(REGIMES).describe('The tax regime to validate against'),
        registrationNumber: z
          .string()
          .describe('The registration number to validate'),
      },
      async ({ regime, registrationNumber }) => {
        const result = await ctx.taxService.validateRegistration(
          regime as TaxRegime,
          registrationNumber,
        );
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );

    server.tool(
      'get-einvoice-status',
      'Get the e-invoice status for an order — whether an IRN or e-way bill has been generated and its current state',
      { orderId: z.string().describe('The order UUID') },
      async ({ orderId }) => {
        const result = await ctx.einvoiceService.getEinvoiceStatus(
          ctx.businessId,
          orderId,
        );
        await ctx.audit('tax.einvoice.status.read', 'tax', orderId);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('analytics:view')) {
    server.tool(
      'get-gst-summary',
      'Get a GST summary for a date range — taxable value, CGST/SGST/IGST totals and an HSN-wise breakdown',
      {
        startDate: z.string().describe('Start of the period, ISO-8601 date'),
        endDate: z.string().describe('End of the period, ISO-8601 date'),
      },
      async ({ startDate, endDate }) => {
        const result = await ctx.taxService.getGstSummary(
          ctx.businessId,
          startDate,
          endDate,
        );
        await ctx.audit('tax.gst_summary.read', 'tax', null, {
          startDate,
          endDate,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('billing:view_reports')) {
    server.tool(
      'export-tax-report',
      'Export a filing-ready tax report for a date range, as structured JSON or CSV',
      {
        from: z.string().describe('Start of the period, ISO-8601 date'),
        to: z.string().describe('End of the period, ISO-8601 date'),
        format: z
          .enum(['json', 'csv'])
          .optional()
          .describe('Output format (default json)'),
      },
      async ({ from, to, format }) => {
        const result = await ctx.taxExportService.exportTaxReport(
          ctx.businessId,
          from,
          to,
          format ?? 'json',
        );
        await ctx.audit('tax.report.export', 'tax', null, { from, to, format });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.hasPermission('business:manage_settings')) {
    server.tool(
      'update-tax-settings',
      'Update the tax configuration. Only the fields you pass are changed; omitted fields keep their current values. Changing the regime or invoice prefix affects how future invoices are numbered and taxed.',
      {
        enabled: z
          .boolean()
          .optional()
          .describe('Turn tax calculation on or off'),
        regime: z
          .enum(REGIMES)
          .optional()
          .describe('Tax regime to operate under'),
        registrationNumber: z
          .string()
          .optional()
          .describe('Tax registration number, e.g. GSTIN or VAT number'),
        legalName: z
          .string()
          .optional()
          .describe('Registered legal name printed on invoices'),
        regionCode: z
          .string()
          .optional()
          .describe('Region/state code for place of supply'),
        regionName: z.string().optional().describe('Region/state display name'),
        defaultTaxRate: z
          .number()
          .optional()
          .describe('Default tax rate percentage'),
        invoicePrefix: z
          .string()
          .optional()
          .describe('Prefix used when generating invoice numbers'),
        financialYearStart: z
          .number()
          .int()
          .min(1)
          .max(12)
          .optional()
          .describe('Month number the financial year starts in'),
      },
      async (args) => {
        const updates: Partial<TaxSettings> = {};
        if (args.enabled !== undefined) updates.enabled = args.enabled;
        if (args.regime !== undefined) updates.regime = args.regime;
        if (args.registrationNumber !== undefined)
          updates.registrationNumber = args.registrationNumber;
        if (args.legalName !== undefined) updates.legalName = args.legalName;
        if (args.regionCode !== undefined) updates.regionCode = args.regionCode;
        if (args.regionName !== undefined) updates.regionName = args.regionName;
        if (args.defaultTaxRate !== undefined)
          updates.defaultTaxRate = args.defaultTaxRate;
        if (args.invoicePrefix !== undefined)
          updates.invoicePrefix = args.invoicePrefix;
        if (args.financialYearStart !== undefined)
          updates.financialYearStart = args.financialYearStart;

        const result = await ctx.taxService.updateSettings(
          ctx.businessId,
          updates,
          ctx.userId,
        );
        await ctx.audit('tax.settings.update', 'tax', null, updates);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }

  if (ctx.canDestruct() && ctx.hasPermission('billing:create_invoice')) {
    server.tool(
      'generate-invoice-number',
      'DESTRUCTIVE: Allocate the next invoice number from the financial-year sequence. This irreversibly consumes a sequence number — the counter advances whether or not you end up using the number, leaving a permanent gap in the invoice series that tax auditors will flag. Only call when actually issuing an invoice.',
      {},
      async () => {
        const result = await ctx.taxService.generateInvoiceNumber(
          ctx.businessId,
        );
        await ctx.audit('tax.invoice_number.generate', 'tax', result);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      },
    );
  }
}
