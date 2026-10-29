import type { ExpenseRow } from '@ocopus/client-core';
import {
  StatusBadge,
  moneyColumn,
  renderComponent,
  textColumn,
  type ColumnDef,
} from '@ocopus/ui';
import { m } from '@ocopus/i18n/messages';
import { expenseMethodLabel, expenseStatus, keyShort, repeatLabel, waitingLabel } from './format';

/**
 * The expense rows on the shared `DataTable` (UI-4c; replaces the private
 * `ExpenseList`): the title with one muted line (repeat, auto-generated,
 * vendor), the category with the method under it, the status (who it waits
 * for, when pending) and the amount, whole rupees in the expense's own
 * currency. With `showDate` (ranges) the date leads the sub-line.
 */
export function expenseColumns(options: {
  today: string;
  showDate?: boolean;
}): ColumnDef<ExpenseRow>[] {
  const { today, showDate = false } = options;
  const titleSub = (e: ExpenseRow) =>
    [
      showDate ? keyShort(e.expenseDate, today) : null,
      repeatLabel(e, today),
      e.recurringSourceId ? m.finance_expense_auto_generated() : null,
      e.vendorName,
    ]
      .filter(Boolean)
      .join(' · ') || null;
  return [
    textColumn<ExpenseRow>({
      id: 'title',
      header: m.finance_col_expense(),
      value: (e) => e.title,
      sub: titleSub,
      primary: true,
      def: { enableSorting: false, size: 300 },
    }),
    textColumn<ExpenseRow>({
      id: 'category',
      header: m.finance_col_category(),
      value: (e) => e.category.name,
      sub: (e) => expenseMethodLabel(e.paymentMethod),
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
    {
      id: 'status',
      header: m.finance_col_status(),
      enableSorting: false,
      meta: { label: m.finance_col_status() },
      cell: ({ row }) => {
        const st = expenseStatus(row.original.status);
        return renderComponent(StatusBadge, {
          tone: st.tone === 'outline' ? 'neutral' : st.tone,
          label: waitingLabel(row.original) ?? st.label,
        });
      },
    },
    moneyColumn<ExpenseRow>({
      id: 'amount',
      header: m.finance_col_amount(),
      amount: (e) => e.amount,
      currency: (e) => e.currency,
      def: { enableSorting: false },
    }),
  ];
}

/** The URL that opens one expense's sheet, keeping the page's filters. */
export function expenseHref(current: URL, id: string): string {
  const url = new URL(current);
  url.searchParams.set('expense', id);
  return `${url.pathname}${url.search}`;
}
