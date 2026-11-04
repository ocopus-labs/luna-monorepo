import ExcelJS from 'exceljs';
import {
  IMPORT_FIELDS,
  IMPORT_TEMPLATE_EXAMPLE,
  type ImportEntity,
} from '@ocopus/domain';

/**
 * RX-16: the generic Luna template for a kind of import, as XLSX: one
 * sheet whose first row is the template headers (bold; a required column's
 * header carries a "Required" note) and one example row. Code and phone
 * columns are text, so Excel keeps a barcode's digits instead of turning
 * them into 8.90123E+12.
 */
export async function importTemplateWorkbook(
  entity: ImportEntity,
): Promise<Buffer> {
  const defs = IMPORT_FIELDS[entity];
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Luna';
  const ws = wb.addWorksheet('Import');
  ws.columns = defs.map((d) => ({
    header: d.header,
    key: d.key,
    width: Math.max(12, d.header.length + 4),
    style: d.kind === 'code' || d.kind === 'phone' ? { numFmt: '@' } : {},
  }));
  ws.getRow(1).font = { bold: true };
  ws.addRow(
    Object.fromEntries(
      defs.map((d) => [d.key, IMPORT_TEMPLATE_EXAMPLE[entity][d.key] ?? '']),
    ),
  );
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  defs.forEach((d, i) => {
    if (d.required) ws.getRow(1).getCell(i + 1).note = 'Required';
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}
