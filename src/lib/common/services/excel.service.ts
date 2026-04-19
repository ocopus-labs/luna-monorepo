import { Injectable, Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { tokens, BrandContext, platformBrand } from '../../branding/brand';

export type ExcelColumnFormat =
  | 'text'
  | 'number'
  | 'currency'
  | 'date'
  | 'datetime'
  | 'percent';

export interface ExcelColumn {
  key: string;
  header: string;
  width?: number;
  format?: ExcelColumnFormat;
}

export interface ExcelSheetData {
  sheetName: string;
  headers: ExcelColumn[];
  rows: Record<string, any>[];
  /** Title shown above headers (merged across columns). */
  title?: string;
  /** Optional subtitle (period, generated-at, business name). */
  subtitle?: string;
}

export interface ExcelGenerateOptions {
  brand?: BrandContext;
  /** Currency code for `currency`-formatted columns. Defaults to INR. */
  currency?: string;
}

const HEX = (h: string) => h.replace('#', '').toUpperCase();
const ARGB = (h: string) => `FF${HEX(h)}`;

@Injectable()
export class ExcelService {
  private readonly logger = new Logger(ExcelService.name);

  private buildNumberFormat(
    fmt: ExcelColumnFormat | undefined,
    currency: string,
  ): string | undefined {
    switch (fmt) {
      case 'currency':
        return currency === 'INR'
          ? '[$₹-en-IN]#,##0.00;[Red]-[$₹-en-IN]#,##0.00'
          : `[$${currency}] #,##0.00;[Red]-[$${currency}] #,##0.00`;
      case 'number':
        return '#,##0.00';
      case 'percent':
        return '0.00%';
      case 'date':
        return 'dd-mmm-yyyy';
      case 'datetime':
        return 'dd-mmm-yyyy hh:mm';
      default:
        return undefined;
    }
  }

  async generate(
    sheets: ExcelSheetData[],
    options: ExcelGenerateOptions = {},
  ): Promise<Buffer> {
    const brand = options.brand || platformBrand();
    const currency = options.currency || 'INR';

    const workbook = new ExcelJS.Workbook();
    workbook.creator = brand.appName;
    workbook.company = brand.appName;
    workbook.created = new Date();
    workbook.modified = new Date();

    for (const sheetData of sheets) {
      const sheet = workbook.addWorksheet(sheetData.sheetName, {
        views: [{ state: 'frozen', ySplit: 0 }],
      });
      const colCount = sheetData.headers.length;
      let cursor = 1;

      // Title row
      if (sheetData.title) {
        sheet.mergeCells(cursor, 1, cursor, colCount);
        const cell = sheet.getCell(cursor, 1);
        cell.value = sheetData.title;
        cell.font = {
          name: 'Calibri',
          size: 16,
          bold: true,
          color: { argb: ARGB(tokens.ink[900]) },
        };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
        sheet.getRow(cursor).height = 26;
        cursor++;
      }

      // Subtitle row
      if (sheetData.subtitle) {
        sheet.mergeCells(cursor, 1, cursor, colCount);
        const cell = sheet.getCell(cursor, 1);
        cell.value = sheetData.subtitle;
        cell.font = {
          name: 'Calibri',
          size: 10,
          color: { argb: ARGB(tokens.ink[500]) },
        };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
        sheet.getRow(cursor).height = 16;
        cursor++;
      }

      // Spacer
      if (sheetData.title || sheetData.subtitle) cursor++;

      const headerRowIdx = cursor;

      // Define columns BEFORE writing header so widths apply
      sheet.columns = sheetData.headers.map((h) => ({
        key: h.key,
        width: h.width || Math.max(12, h.header.length + 4),
      }));

      // Header row (manually so it lands on headerRowIdx)
      const headerRow = sheet.getRow(headerRowIdx);
      sheetData.headers.forEach((h, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = h.header.toUpperCase();
        cell.font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FFFFFFFF' },
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: ARGB(tokens.ink[900]) },
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal:
            h.format === 'currency' ||
            h.format === 'number' ||
            h.format === 'percent'
              ? 'right'
              : 'left',
        };
        cell.border = {
          bottom: { style: 'thin', color: { argb: ARGB(tokens.surface.line) } },
        };
      });
      headerRow.height = 22;

      // Freeze the title/subtitle/header so data scrolls underneath
      sheet.views = [{ state: 'frozen', ySplit: headerRowIdx, xSplit: 0 }];

      // Data rows
      const dataStart = headerRowIdx + 1;
      sheetData.rows.forEach((rowData, idx) => {
        const row = sheet.getRow(dataStart + idx);
        sheetData.headers.forEach((h, ci) => {
          const cell = row.getCell(ci + 1);
          cell.value = rowData[h.key] ?? '';
          const numFmt = this.buildNumberFormat(h.format, currency);
          if (numFmt) cell.numFmt = numFmt;
          cell.font = {
            name: 'Calibri',
            size: 10,
            color: { argb: ARGB(tokens.ink[700]) },
          };
          cell.alignment = {
            vertical: 'middle',
            horizontal:
              h.format === 'currency' ||
              h.format === 'number' ||
              h.format === 'percent'
                ? 'right'
                : 'left',
          };
          // Zebra stripe
          if (idx % 2 === 1) {
            cell.fill = {
              type: 'pattern',
              pattern: 'solid',
              fgColor: { argb: ARGB(tokens.surface.page) },
            };
          }
          cell.border = {
            bottom: {
              style: 'hair',
              color: { argb: ARGB(tokens.surface.line) },
            },
          };
        });
        row.height = 18;
      });

      // Auto-filter spanning header + data
      if (sheetData.rows.length > 0) {
        sheet.autoFilter = {
          from: { row: headerRowIdx, column: 1 },
          to: { row: headerRowIdx + sheetData.rows.length, column: colCount },
        };
      }
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  /** Generate a daily sales report Excel with branded header + KPI summary. */
  async generateDailyReport(data: {
    businessName: string;
    date: string;
    orders: Array<{
      orderNumber: string;
      type: string;
      items: number;
      subtotal: number;
      tax: number;
      total: number;
      payment: string;
      status: string;
      time: string;
    }>;
    summary: {
      totalOrders: number;
      totalRevenue: number;
      totalTax: number;
      cashTotal: number;
      upiTotal: number;
      cardTotal: number;
    };
    brand?: BrandContext;
    currency?: string;
  }): Promise<Buffer> {
    const brand = data.brand || {
      ...platformBrand(),
      appName: data.businessName,
    };

    return this.generate(
      [
        {
          sheetName: 'Orders',
          title: `${brand.appName} — Daily Sales`,
          subtitle: `${data.date} · ${data.orders.length} orders`,
          headers: [
            { key: 'orderNumber', header: 'Order #', width: 18 },
            { key: 'time', header: 'Time', width: 10 },
            { key: 'type', header: 'Type', width: 12 },
            { key: 'items', header: 'Items', width: 8, format: 'number' },
            {
              key: 'subtotal',
              header: 'Subtotal',
              width: 14,
              format: 'currency',
            },
            { key: 'tax', header: 'Tax', width: 12, format: 'currency' },
            { key: 'total', header: 'Total', width: 14, format: 'currency' },
            { key: 'payment', header: 'Payment', width: 12 },
            { key: 'status', header: 'Status', width: 12 },
          ],
          rows: data.orders,
        },
        {
          sheetName: 'Summary',
          title: `${brand.appName} — Summary`,
          subtitle: data.date,
          headers: [
            { key: 'metric', header: 'Metric', width: 28 },
            { key: 'count', header: 'Count', width: 12, format: 'number' },
            { key: 'amount', header: 'Amount', width: 18, format: 'currency' },
          ],
          rows: [
            {
              metric: 'Revenue · Total Orders',
              count: data.summary.totalOrders,
              amount: '',
            },
            {
              metric: 'Revenue · Total Revenue',
              count: '',
              amount: data.summary.totalRevenue,
            },
            {
              metric: 'Revenue · Tax Collected',
              count: '',
              amount: data.summary.totalTax,
            },
            {
              metric: 'Payments · Cash',
              count: '',
              amount: data.summary.cashTotal,
            },
            {
              metric: 'Payments · UPI',
              count: '',
              amount: data.summary.upiTotal,
            },
            {
              metric: 'Payments · Card',
              count: '',
              amount: data.summary.cardTotal,
            },
          ],
        },
      ],
      { brand, currency: data.currency || 'INR' },
    );
  }
}
