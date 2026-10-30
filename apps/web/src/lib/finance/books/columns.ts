import { Cell, moneyText, renderComponent, toNumber, type ColumnDef } from '@ocopus/ui';

/**
 * Books money in a statement (UI-4c): whole units like every table, plus
 * the paise when a figure has them (`moneyText` `minor`), because a ledger
 * is read against Tally and the CA's figures to the paisa. Never compact;
 * zero quiet ("—").
 */
export function booksMoney(v: number | string | null | undefined, currency: string): string | null {
  const n = toNumber(v);
  if (n === null || n === 0) return null;
  return moneyText(n, currency, { compactFrom: Infinity, minor: true })?.short ?? null;
}

/** A books figure column (debit, credit, balance): right-aligned, tabular, zero quiet. */
export function booksMoneyColumn<T>(options: {
  id: string;
  header: string;
  amount: (row: T) => number | string | null | undefined;
  currency: (row: T) => string;
  /** Show the figure as words ("₹1,200 Dr") instead of the plain amount. */
  text?: (row: T) => string | null;
  sub?: (row: T) => string | null;
  strong?: (row: T) => boolean;
  tone?: (row: T) => 'default' | 'warning' | 'destructive' | 'success';
  /** Rows with no figure in this column at all (a heading row): an empty cell, not "—". */
  blank?: (row: T) => boolean;
  def?: Partial<ColumnDef<T>>;
}): ColumnDef<T> {
  const { id, header, amount, currency, text, sub, strong, tone, blank, def } = options;
  return {
    id,
    header,
    accessorFn: (row) => toNumber(amount(row)) ?? 0,
    enableSorting: false,
    ...def,
    meta: {
      label: header,
      numeric: true,
      exportValue: (row: T) => String(amount(row) ?? ''),
      ...def?.meta,
    },
    cell: ({ row }) => {
      if (blank?.(row.original)) return '';
      const value = text
        ? text(row.original)
        : booksMoney(amount(row.original), currency(row.original));
      return renderComponent(Cell, {
        value,
        numeric: true,
        quiet: value === null,
        sub: sub?.(row.original) ?? null,
        strong: strong?.(row.original) ?? false,
        tone: tone?.(row.original) ?? 'default',
      });
    },
  };
}
