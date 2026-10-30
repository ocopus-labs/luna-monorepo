<script lang="ts">
  import { formatDateKey, toPresentedError, type LedgerOverview } from '@ocopus/client-core';
  import { ErrorState, PageEmpty, TableSkeleton } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import type { BooksTab } from './labels';

  /**
   * The state switch under every Books header (UI-4c): the overview's load
   * (a table skeleton the report's shape), its error with Retry, the first
   * run (no entry in the books yet: what will appear and when), and the
   * period lock as one quiet line. Then the screen. The overview is one
   * cached query shared by every tab.
   */
  interface OverviewState {
    readonly data: LedgerOverview | undefined;
    readonly isPending: boolean;
    readonly isError: boolean;
    readonly error: unknown;
    refetch: () => unknown;
  }
  interface Props {
    overview: OverviewState;
    current: BooksTab;
    /** Render the screen even when the books have no entries (period lock, opening). */
    showWhenEmpty?: boolean;
    /** Skeleton columns for the first load. */
    columns?: { label?: string; numeric?: boolean }[];
    children: Snippet;
  }
  let { overview, current, showWhenEmpty = false, columns, children }: Props = $props();

  const empty = $derived(!!overview.data && overview.data.currencies.length === 0);
</script>

{#if overview.isError && !overview.data}
  <ErrorState
    title={m.finance_books_error()}
    message={toPresentedError(overview.error).message}
    onRetry={() => overview.refetch()}
    class="items-start text-left"
  />
{:else if overview.isPending}
  <TableSkeleton
    label={m.finance_books_loading()}
    columns={columns ?? [
      { label: m.finance_books_col_account() },
      { label: m.finance_books_col_debit(), numeric: true },
      { label: m.finance_books_col_credit(), numeric: true },
    ]}
    rows={6}
  />
{:else if empty && !showWhenEmpty}
  <PageEmpty
    kind="first-run"
    level={2}
    icon="books"
    title={m.finance_books_empty_title()}
    description={m.finance_books_empty_desc()}
  />
{:else}
  {#if overview.data?.lockedThrough && current !== 'close'}
    <p class="text-sm text-muted-foreground" data-books-locked>
      {m.finance_books_locked_through({ date: formatDateKey(overview.data.lockedThrough) })}
    </p>
  {/if}
  {@render children()}
{/if}
