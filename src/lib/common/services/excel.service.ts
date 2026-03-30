import { Injectable, Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';

export interface ExcelSheetData {
  sheetName: string;
  headers: Array<{ key: string; header: string; width?: number }>;
  rows: Record<string, any>[];
  title?: string;
}

@Injectable()
export class ExcelService {
  private readonly logger = new Logger(ExcelService.name);

  /**
   * Generate an Excel workbook with one or more sheets.
   * Returns a Buffer.
   */
  async generate(sheets: ExcelSheetData[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'RestaurantPro';
    workbook.created = new Date();

    for (const sheetData of sheets) {
      const sheet = workbook.addWorksheet(sheetData.sheetName);

      // Title row
      if (sheetData.title) {
        sheet.mergeCells(1, 1, 1, sheetData.headers.length);
        const titleCell = sheet.getCell(1, 1);
        titleCell.value = sheetData.title;
        titleCell.font = { size: 14, bold: true };
        titleCell.alignment = { horizontal: 'center' };
      }

      // Headers
      const headerRow = sheetData.title ? 3 : 1;
      sheet.columns = sheetData.headers.map((h) => ({
        header: h.header,
        key: h.key,
        width: h.width || 15,
      }));

      // Style header row
      const row = sheet.getRow(headerRow);
      row.font = { bold: true };
      row.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFE2E8F0' },
      };

      // Data rows
      for (const rowData of sheetData.rows) {
        sheet.addRow(rowData);
      }

      // Auto-filter
      if (sheetData.rows.length > 0) {
        sheet.autoFilter = {
          from: { row: headerRow, column: 1 },
          to: {
            row: headerRow + sheetData.rows.length,
            column: sheetData.headers.length,
          },
        };
      }
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  /**
   * Generate a daily sales report Excel.
   */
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
  }): Promise<Buffer> {
    return this.generate([
      {
        sheetName: 'Orders',
        title: `${data.businessName} — Daily Report — ${data.date}`,
        headers: [
          { key: 'orderNumber', header: 'Order #', width: 18 },
          { key: 'time', header: 'Time', width: 12 },
          { key: 'type', header: 'Type', width: 12 },
          { key: 'items', header: 'Items', width: 8 },
          { key: 'subtotal', header: 'Subtotal', width: 12 },
          { key: 'tax', header: 'Tax', width: 10 },
          { key: 'total', header: 'Total', width: 12 },
          { key: 'payment', header: 'Payment', width: 10 },
          { key: 'status', header: 'Status', width: 12 },
        ],
        rows: data.orders,
      },
      {
        sheetName: 'Summary',
        title: `Summary — ${data.date}`,
        headers: [
          { key: 'metric', header: 'Metric', width: 25 },
          { key: 'value', header: 'Value', width: 20 },
        ],
        rows: [
          { metric: 'Total Orders', value: data.summary.totalOrders },
          { metric: 'Total Revenue', value: data.summary.totalRevenue },
          { metric: 'Total Tax Collected', value: data.summary.totalTax },
          { metric: 'Cash Payments', value: data.summary.cashTotal },
          { metric: 'UPI Payments', value: data.summary.upiTotal },
          { metric: 'Card Payments', value: data.summary.cardTotal },
        ],
      },
    ]);
  }
}
