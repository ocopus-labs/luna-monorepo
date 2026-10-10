/**
 * One CSV cell. Prevents CSV formula injection: dangerous leading characters
 * get a single-quote prefix. A plain number (`-30`, `-30.50`) is left alone so
 * a negative amount stays numeric in a spreadsheet (BE-FIN-26), and an E.164
 * phone (`+919876543210`) is data, not a formula (BE-CUS-36).
 */
export function csvCell(val: unknown): string {
  let str =
    val === null || val === undefined
      ? ''
      : typeof val === 'object'
        ? JSON.stringify(val)
        : String(val as string | number | boolean | bigint);
  const numeric =
    (typeof val === 'number' && Number.isFinite(val)) ||
    /^-?\d+(\.\d+)?$/.test(str) ||
    /^\+\d{8,15}$/.test(str);
  if (!numeric && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** One CSV line (no newline). */
export function csvLine(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(',');
}

/**
 * Generate a CSV string from headers and rows.
 */
export function generateCsv(headers: string[], rows: any[][]): string {
  const lines = [csvLine(headers)];
  for (const row of rows) {
    lines.push(csvLine(row));
  }
  return lines.join('\n');
}
