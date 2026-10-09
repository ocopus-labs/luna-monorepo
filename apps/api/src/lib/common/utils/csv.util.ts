/**
 * Generates a CSV string from headers and rows, escaping values as needed.
 * Prevents CSV formula injection by prefixing dangerous leading characters.
 */
export function generateCsv(headers: string[], rows: any[][]): string {
  const escape = (val: any): string => {
    let str = String(val ?? '');
    // Prevent CSV formula injection: prefix dangerous leading characters with
    // a single quote. A plain number (`-30`, `-30.50`) is left alone so a
    // negative amount stays numeric in a spreadsheet (BE-FIN-26).
    const numeric =
      (typeof val === 'number' && Number.isFinite(val)) ||
      /^-?\d+(\.\d+)?$/.test(str) ||
      // An E.164 phone (`+919876543210`) is data, not a formula (BE-CUS-36).
      /^\+\d{8,15}$/.test(str);
    if (!numeric && /^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.map(escape).join(',')];
  for (const row of rows) {
    lines.push(row.map(escape).join(','));
  }
  return lines.join('\n');
}
