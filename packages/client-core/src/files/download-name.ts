/**
 * The file name in a `Content-Disposition` header (`attachment;
 * filename="x.csv"` or RFC 5987 `filename*=UTF-8''x.csv`), made safe to save:
 * no path separators, control characters or leading dots. `fallback` when
 * the header has none.
 */
export function downloadFileName(header: string | null | undefined, fallback: string): string {
  const raw = header ?? '';
  let name: string | null = null;
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(raw);
  if (star?.[2]) {
    try {
      name = decodeURIComponent(star[2].trim().replace(/^"|"$/g, ''));
    } catch {
      name = null;
    }
  }
  if (!name) {
    const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(raw);
    name = (plain?.[2] ?? plain?.[1] ?? '').trim() || null;
  }
  // The last path segment only: a name never chooses a folder.
  const safe = (name ?? '')
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return safe || fallback;
}
