import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { guessImportMapping } from '@ocopus/domain';
import {
  SheetTooManyRows,
  SheetUnreadable,
  cellText,
  parseDelimited,
  readTable,
  type ReadTableOptions,
} from './read-table';
import {
  isScientificCode,
  parseAmount,
  parseDateKey,
  parsePercent,
} from './cell-values';

const opts = (over: Partial<ReadTableOptions> = {}): ReadTableOptions => ({
  maxRows: 100,
  headerScanRows: 20,
  scoreHeader: (cells) =>
    Object.keys(guessImportMapping('items', cells, 'vasy')).length,
  ...over,
});

/** A Vasy-style item sheet: merged title rows, a blank row, Indian amounts. */
async function itemWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Items');
  ws.addRow(['Trendz Fashions Pvt Ltd']);
  ws.mergeCells('A1:G1');
  ws.addRow(['Item list as on 31-10-2026']);
  ws.mergeCells('A2:G2');
  ws.addRow([]);
  ws.addRow([
    'Design No',
    'Item Name',
    'Size',
    'Color',
    'Barcode',
    'MRP',
    'Sale Rate',
    'GST %',
  ]);
  ws.addRow([
    'DJ-24',
    'Denim jacket',
    'M',
    'Indigo',
    8901234567890,
    2999,
    2499.5,
    0.12,
  ]);
  ws.getCell('H5').numFmt = '0%';
  ws.addRow([]);
  ws.addRow([]);
  ws.addRow([
    'DJ-24',
    'Denim jacket',
    'L',
    'Indigo',
    null,
    '₹ 2,999.00',
    '1,23,456.50',
    12,
  ]);
  ws.addRow([
    'KR-1',
    { richText: [{ text: 'Kurta ' }, { text: 'cotton' }] },
    'Free',
    'White',
    null,
    { formula: 'F5', result: 2999 },
    2000,
    5,
  ]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('readTable (RX-16 parser fixtures)', () => {
  it('xlsx: skips merged title rows, finds the header, drops blank rows', async () => {
    const t = await readTable(await itemWorkbook(), 'items.xlsx', opts());
    expect(t.headerLine).toBe(4);
    expect(t.headers).toEqual([
      'Design No',
      'Item Name',
      'Size',
      'Color',
      'Barcode',
      'MRP',
      'Sale Rate',
      'GST %',
    ]);
    expect(t.rows.map((r) => r.line)).toEqual([5, 8, 9]);
    expect(t.rows[0].cells).toEqual([
      'DJ-24',
      'Denim jacket',
      'M',
      'Indigo',
      '8901234567890',
      '2999',
      '2499.5',
      '12',
    ]);
    expect(t.rows[1].cells[5]).toBe('₹ 2,999.00');
    expect(t.rows[1].cells[6]).toBe('1,23,456.50');
    // Rich text joined, a formula read as its cached result.
    expect(t.rows[2].cells[1]).toBe('Kurta cotton');
    expect(t.rows[2].cells[5]).toBe('2999');
  });

  it('csv: BOM, title rows, quoted commas and quotes, blank rows', async () => {
    const buf = readFileSync(join(__dirname, '__fixtures__', 'vasy-items.csv'));
    const t = await readTable(buf, 'vasy-items.csv', opts());
    expect(t.headerLine).toBe(4);
    expect(t.headers[0]).toBe('Design No');
    expect(t.rows.map((r) => r.line)).toEqual([5, 7, 8]);
    expect(t.rows[2].cells.slice(0, 4)).toEqual([
      'KR-1',
      'Kurta, cotton',
      'Free',
      'Off "white"',
    ]);
    expect(t.rows[2].cells[6]).toBe('(500)');
  });

  it('csv with semicolons or tabs', () => {
    expect(parseDelimited('a;b;c\n1;2;3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    expect(parseDelimited('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('refuses a file with no header row, no rows, or binary junk', async () => {
    await expect(
      readTable(Buffer.from('hello\nworld'), 'x.csv', opts()),
    ).rejects.toEqual(new SheetUnreadable('no_header'));
    await expect(
      readTable(Buffer.from('Item Name,MRP\n,,\n'), 'x.csv', opts()),
    ).rejects.toEqual(new SheetUnreadable('no_rows'));
    await expect(
      readTable(Buffer.from([0, 1, 2, 3]), 'x.xls', opts()),
    ).rejects.toEqual(new SheetUnreadable('not_spreadsheet'));
    await expect(
      readTable(Buffer.from('PK\u0003\u0004junk'), 'x.xlsx', opts()),
    ).rejects.toBeInstanceOf(SheetUnreadable);
  });

  it('refuses more rows than the cap', async () => {
    const csv = [
      'Item Name,MRP',
      ...Array.from({ length: 11 }, (_, i) => `Item ${i},10`),
    ].join('\n');
    await expect(
      readTable(Buffer.from(csv), 'x.csv', opts({ maxRows: 10 })),
    ).rejects.toBeInstanceOf(SheetTooManyRows);
  });

  it('cellText reads exceljs values', () => {
    expect(cellText(new Date(Date.UTC(2026, 9, 31)))).toBe('2026-10-31');
    expect(cellText(0.1 + 0.2)).toBe('0.3');
    expect(cellText(0.18, '0.00%')).toBe('18');
    expect(cellText({ error: '#REF!' })).toBe('');
    expect(cellText({ text: 'link', hyperlink: 'x' })).toBe('link');
  });
});

describe('cell values (Indian formats)', () => {
  it.each([
    ['1,23,456.50', '123456.50', null],
    ['₹ 1,23,456.50', '123456.50', null],
    ['Rs. 2,499', '2499', null],
    ['INR 99', '99', null],
    ['12,345.00 Dr', '12345.00', 'dr'],
    ['4,500 Cr', '4500', 'cr'],
    ['(500)', '-500', null],
    ['500-', '-500', null],
    ['-₹ 20', '-20', null],
    ['1.2E+3', '1200', null],
    ['0', '0', null],
    ['007', '7', null],
  ])('parseAmount(%s)', (raw, value, side) => {
    expect(parseAmount(raw)).toEqual({ value, side });
  });

  it.each(['', 'abc', '12,34,5x', '1.2.3', '₹'])(
    'parseAmount(%s) is not a number',
    (raw) => {
      expect(parseAmount(raw)).toBeNull();
    },
  );

  it('percent and dates', () => {
    expect(parsePercent('12%')).toBe(12);
    expect(parsePercent('5 %')).toBe(5);
    expect(parsePercent('x')).toBeNull();
    expect(parseDateKey('31-10-2026')).toBe('2026-10-31');
    expect(parseDateKey('31/10/26')).toBe('2026-10-31');
    expect(parseDateKey('2026-10-31')).toBe('2026-10-31');
    expect(parseDateKey('31-Oct-2026')).toBe('2026-10-31');
    expect(parseDateKey('31 October 2026')).toBe('2026-10-31');
    expect(parseDateKey('31-02-2026')).toBeNull();
    expect(isScientificCode('8.90123E+12')).toBe(true);
    expect(isScientificCode('8901234567890')).toBe(false);
  });
});
