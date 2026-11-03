import { Cell, renderComponent, textColumn, type ColumnDef } from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';

/**
 * Column helpers for Reports › Retail (UI-4h). Money and counts use the
 * shared `moneyColumn` / `countColumn`; these add the two shapes the shared
 * set doesn't have: the row's name with its code and an "unlinked" tag, and
 * a right-aligned preformatted figure (a share, a ratio) that sorts on its
 * raw number.
 */

export interface RetailKeyRow {
  key: string;
  name: string;
  code: string | null;
  linked: boolean;
}

export function retailName(r: RetailKeyRow): string {
  return r.name || (r.key === 'none' ? m.dash_rr_uncategorised() : m.dash_rr_unnamed());
}

export function nameColumn<T extends RetailKeyRow>(header: string): ColumnDef<T> {
  return textColumn<T>({
    id: 'name',
    header,
    value: retailName,
    sub: (r) => r.code,
    tag: (r) => (!r.linked && r.key !== 'none' ? m.dash_rr_unlinked() : null),
    primary: true,
    def: { size: 260 },
  });
}

export function figureColumn<T>(options: {
  id: string;
  header: string;
  text: (row: T) => string;
  sort: (row: T) => number | null;
  sub?: (row: T) => string | null;
  tone?: (row: T) => 'default' | 'warning' | 'destructive' | 'success';
  def?: Partial<ColumnDef<T>>;
}): ColumnDef<T> {
  const { id, header, text, sort, sub, tone, def } = options;
  return {
    id,
    header,
    accessorFn: (row) => sort(row) ?? Number.NEGATIVE_INFINITY,
    ...def,
    meta: { label: header, numeric: true, exportValue: (row: T) => text(row), ...def?.meta },
    cell: ({ row }) =>
      renderComponent(Cell, {
        value: text(row.original),
        numeric: true,
        sub: sub?.(row.original) ?? null,
        tone: tone?.(row.original) ?? 'default',
      }),
  };
}
