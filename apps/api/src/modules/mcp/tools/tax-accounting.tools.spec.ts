import { z } from 'zod';
import { getEffectivePermissions, USER_ROLES } from '@ocopus/domain';
import { McpContext } from '../interfaces';
import { registerTaxTools } from './tax.tools';
import { registerAccountingTools } from './accounting.tools';

/**
 * The MCP tax and accounting tools follow the REST role rules (finance-brief
 * §3, D3): tax settings MANAGER+; the GST summary, tax export, e-invoice
 * status and accounting exports MANAGER+ and ACCOUNTANT; STAFF none of them.
 */

type Handler = (args: Record<string, unknown>) => Promise<unknown>;

function setup(role: string) {
  const tools = new Map<
    string,
    { schema: Record<string, z.ZodTypeAny>; handler: Handler }
  >();
  const server = {
    tool: (
      name: string,
      _d: string,
      schema: Record<string, z.ZodTypeAny>,
      handler: Handler,
    ) => tools.set(name, { schema, handler }),
  };
  const accountingService = {
    getExports: jest.fn().mockResolvedValue({ exports: [], total: 0 }),
    createExport: jest.fn().mockResolvedValue({ id: 'x-1' }),
    downloadExport: jest.fn().mockResolvedValue({
      filename: 'f',
      mimeType: 'text/csv',
      buffer: Buffer.from(''),
    }),
  };
  const taxService = {
    getGstSummary: jest.fn().mockResolvedValue({}),
    getSettings: jest.fn(),
  };
  const ctx = {
    businessId: 'biz-a',
    userId: 'user-1',
    hasScope: () => true,
    hasPermission: (p: string) => getEffectivePermissions(role).includes(p),
    canDestruct: () => false,
    audit: jest.fn().mockResolvedValue(undefined),
    accountingService,
    taxService,
    taxExportService: { exportTaxReport: jest.fn().mockResolvedValue({}) },
    einvoiceService: { getEinvoiceStatus: jest.fn() },
  } as unknown as McpContext;
  registerTaxTools(server as never, ctx);
  registerAccountingTools(server as never, ctx);
  return { tools, accountingService, taxService };
}

const REPORTS = [
  'create-accounting-export',
  'download-accounting-export',
  'export-tax-report',
  'get-einvoice-status',
  'get-gst-summary',
  'list-accounting-exports',
];
const SETTINGS = [
  'get-tax-regime-config',
  'get-tax-settings',
  'list-tax-regimes',
  'preview-next-invoice-number',
  'update-tax-settings',
  'validate-tax-registration',
];

describe('MCP tax and accounting tools', () => {
  it('ACCOUNTANT gets every report and export, no settings (D3)', () => {
    const { tools } = setup(USER_ROLES.ACCOUNTANT);
    expect([...tools.keys()].sort()).toEqual(REPORTS);
  });

  it('STAFF gets none', () => {
    expect([...setup(USER_ROLES.STAFF).tools.keys()]).toEqual([]);
  });

  it.each([USER_ROLES.MANAGER, USER_ROLES.RESTAURANT_OWNER])(
    '%s gets reports and settings',
    (role) => {
      const { tools } = setup(role);
      expect([...tools.keys()].sort()).toEqual(
        [...REPORTS, ...SETTINGS].sort(),
      );
    },
  );

  it('create-accounting-export takes calendar dates and passes them through', async () => {
    const { tools, accountingService } = setup(USER_ROLES.ACCOUNTANT);
    const tool = tools.get('create-accounting-export')!;
    expect(() =>
      z.object(tool.schema).parse({
        provider: 'tally',
        startDate: '2026-10-05T00:00:00Z',
        endDate: '2026-10-05',
      }),
    ).toThrow();
    const args = z.object(tool.schema).parse({
      provider: 'tally',
      startDate: '2026-10-05',
      endDate: '2026-10-05',
    });
    await tool.handler(args);
    expect(accountingService.createExport).toHaveBeenCalledWith(
      'biz-a',
      'tally',
      '2026-10-05',
      '2026-10-05',
      { userId: 'user-1' },
    );
  });

  it('no tool allocates an invoice number: only the read-only preview exists', async () => {
    const { tools, taxService } = setup(USER_ROLES.MANAGER);
    expect(tools.has('generate-invoice-number')).toBe(false);
    (taxService as Record<string, jest.Mock>).previewNextInvoiceNumber = jest
      .fn()
      .mockResolvedValue({
        preview: true,
        nextInvoiceNumber: 'INV/2026-27/0008',
        financialYear: '2026-27',
        issuedThisYear: 7,
      });
    const out = (await tools
      .get('preview-next-invoice-number')!
      .handler({})) as { content: Array<{ text: string }> };
    expect(JSON.parse(out.content[0].text)).toMatchObject({ preview: true });
    expect(
      (taxService as Record<string, jest.Mock>).previewNextInvoiceNumber,
    ).toHaveBeenCalledWith('biz-a');
  });
});
