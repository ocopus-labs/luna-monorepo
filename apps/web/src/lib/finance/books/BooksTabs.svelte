<script lang="ts">
  import { PageTabs } from '@ocopus/ui';
  import { page as appPage } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import type { BooksAccess, FinancePage } from '../access';
  import type { BooksTab } from './labels';

  /**
   * The Books views as one set of tabs (UI-4c, replaces the old BooksShell
   * frame): Day book · Accounts · Trial balance · Profit and loss · Balance
   * sheet · Opening balances · Close a month · Tally, each only for whoever
   * may open it. Tabs keep the report currency (each report has its own
   * period).
   */
  interface Props {
    page: FinancePage;
    access: BooksAccess;
    current: BooksTab;
  }
  let { page: p, access, current }: Props = $props();

  const base = $derived(`${p.tenant}/books`);
  const keep = (href: string) => {
    const c = appPage.url.searchParams.get('currency');
    return c ? `${href}?currency=${encodeURIComponent(c)}` : href;
  };
  const tabs = $derived(
    [
      { id: 'day-book', href: keep(base), label: m.finance_books_tab_day_book(), on: true },
      {
        id: 'accounts',
        href: keep(`${base}/accounts`),
        label: m.finance_books_tab_accounts(),
        on: true,
      },
      {
        id: 'trial-balance',
        href: keep(`${base}/trial-balance`),
        label: m.finance_books_tab_trial_balance(),
        on: true,
      },
      {
        id: 'profit-and-loss',
        href: keep(`${base}/profit-and-loss`),
        label: m.finance_books_tab_profit_and_loss(),
        on: true,
      },
      {
        id: 'balance-sheet',
        href: keep(`${base}/balance-sheet`),
        label: m.finance_books_tab_balance_sheet(),
        on: access.balanceSheet,
      },
      {
        id: 'opening',
        href: `${base}/opening`,
        label: m.finance_ui_books_tab_opening(),
        on: access.opening,
      },
      { id: 'close', href: `${base}/close`, label: m.finance_ui_books_tab_close(), on: true },
      {
        id: 'tally',
        href: `${base}/tally`,
        label: m.finance_ui_books_tab_tally(),
        on: access.tallyHistory,
      },
    ]
      .filter((t) => t.on)
      .map((t) => ({ href: t.href, label: t.label, current: t.id === current })),
  );
</script>

<PageTabs label={m.finance_books_views()} {tabs} />
