<script lang="ts">
  import { formatDateKey, toPresentedError, type LedgerOverview } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    EmptyState,
    ErrorState,
    Icon,
    PageTabs,
    Select,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import type { Snippet } from 'svelte';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { saveFile } from '$lib/files/save';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { BooksAccess, FinancePage } from '../access';
  import type { BooksTab } from './labels';

  /**
   * The frame every Books screen shares (RX-30, Finance › Books): the title,
   * the route tabs (Day book · Accounts · Trial balance · Profit and loss ·
   * Balance sheet · Opening balances · Close period · Export to Tally), the period controls, the currency switch when the books
   * hold more than one currency (each report is one currency, never summed
   * together), the CSV export for whoever may export (audited on the API),
   * and the gate: plan, feature off, no access, and the empty books.
   */
  interface OverviewState {
    readonly data: LedgerOverview | undefined;
    readonly isPending: boolean;
    readonly isError: boolean;
    readonly error: unknown;
    refetch: () => unknown;
  }

  interface Props {
    page: FinancePage | null;
    access: BooksAccess | null;
    overview: OverviewState;
    current: BooksTab;
    /** The screen's heading (the tab name); the page title is "Books". */
    title: string;
    lead: string;
    /** The report's currency (from the URL, else the business currency). */
    currency: string | null;
    /** Period controls (range or as-of) beside the title. */
    controls?: Snippet;
    /** Builds the CSV for this view; omitted = no export here. */
    exportCsv?: (() => Promise<Blob>) | null;
    exportName?: string;
    /** Render the screen even when the books have no entries (period lock). */
    showWhenEmpty?: boolean;
    /** A back link above the title (an account statement → Accounts). */
    back?: { href: string; label: string } | null;
    children: Snippet;
  }

  let {
    page: p,
    access,
    overview,
    current,
    title,
    lead,
    currency,
    controls,
    exportCsv = null,
    exportName = 'books.csv',
    showWhenEmpty = false,
    back = null,
    children,
  }: Props = $props();

  const base = $derived(p ? `${p.tenant}/books` : '');
  const keep = (href: string) => {
    // Tabs keep the currency (and nothing else: each report has its own period).
    const c = page.url.searchParams.get('currency');
    return c ? `${href}?currency=${encodeURIComponent(c)}` : href;
  };
  const tabs = $derived([
    { href: keep(base), label: m.finance_books_tab_day_book(), current: current === 'day-book' },
    {
      href: keep(`${base}/accounts`),
      label: m.finance_books_tab_accounts(),
      current: current === 'accounts',
    },
    {
      href: keep(`${base}/trial-balance`),
      label: m.finance_books_tab_trial_balance(),
      current: current === 'trial-balance',
    },
    {
      href: keep(`${base}/profit-and-loss`),
      label: m.finance_books_tab_profit_and_loss(),
      current: current === 'profit-and-loss',
    },
    // RX-45: the balance sheet, the opening balances and the month close.
    ...(access?.balanceSheet
      ? [
          {
            href: keep(`${base}/balance-sheet`),
            label: m.finance_books_tab_balance_sheet(),
            current: current === 'balance-sheet',
          },
        ]
      : []),
    ...(access?.opening
      ? [
          {
            href: `${base}/opening`,
            label: m.finance_books_tab_opening(),
            current: current === 'opening',
          },
        ]
      : []),
    {
      href: `${base}/close`,
      label: m.finance_books_tab_close(),
      current: current === 'close',
    },
    ...(access?.tallyHistory
      ? [
          {
            href: `${base}/tally`,
            label: m.finance_books_tab_tally(),
            current: current === 'tally',
          },
        ]
      : []),
  ]);

  const currencies = $derived(overview.data?.currencies ?? []);
  const empty = $derived(!!overview.data && currencies.length === 0);
  const currencyOptions = $derived(
    currencies.map((c) => ({
      value: c.currency,
      label: c.currency,
      hint: m.finance_books_currency_entries({ count: c.entries }),
    })),
  );

  let exporting = $state(false);
  async function download() {
    if (!exportCsv || exporting) return;
    exporting = true;
    try {
      const blob = await exportCsv();
      await saveFile(blob, exportName);
      toast.success(m.finance_books_export_ready(), { description: exportName });
    } catch (e) {
      toast.error(m.finance_books_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }

  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
</script>

<svelte:head
  ><title>{title} · {m.finance_books_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read && access.reason === 'plan'}
  <PlanLockedNotice
    feature="accounting-ledgers"
    tenant={p.tenant}
    owner={access.canEnableFeature}
    body={m.finance_books_plan_body()}
  />
{:else if !access.read && access.reason === 'feature_disabled'}
  <StateNotice
    icon="books"
    title={m.finance_books_off_title()}
    body={access.canEnableFeature ? m.finance_books_off_body_owner() : m.finance_books_off_body()}
    href={featureHref}
    action={m.finance_open_features()}
  />
{:else if !access.read && access.reason === 'feature_unavailable_for_type'}
  <StateNotice
    icon="books"
    title={m.finance_books_unavailable_title()}
    body={m.finance_books_unavailable_body()}
  />
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_books_forbidden()}
    body={m.finance_ask_owner_access()}
  />
{:else}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <header class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div class="flex min-w-0 flex-col gap-1">
          {#if back}
            <a
              href={back.href}
              class="-my-2 inline-flex min-h-11 w-fit items-center gap-1 py-2 text-sm text-muted-foreground hover:text-foreground"
              ><Icon name="chevron-left" size={16} />{back.label}</a
            >
          {/if}
          <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
            {title}
          </h1>
          <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">{lead}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          {@render controls?.()}
          {#if currencies.length > 1 && currency}
            <Select
              aria-label={m.finance_books_currency_value({ value: currency })}
              value={currency}
              options={currencyOptions}
              onValueChange={(v) => setQuery(page.url, { currency: v })}
              class="w-32"
            />
          {/if}
          {#if exportCsv && access.exportCsv && !empty}
            <Button variant="outline" onclick={download} disabled={exporting || !currency}>
              <Icon name="download" size={16} />{exporting
                ? m.finance_books_exporting()
                : m.finance_export_csv()}
            </Button>
          {/if}
        </div>
      </div>
      <div class="border-b"><PageTabs label={m.finance_books_views()} {tabs} /></div>
    </header>

    {#if overview.isError && !overview.data}
      <ErrorState
        title={m.finance_books_error()}
        message={toPresentedError(overview.error).message}
        onRetry={() => overview.refetch()}
        class="items-start text-left"
      />
    {:else if overview.isPending}
      <div class="flex flex-col gap-3" aria-busy="true">
        <span class="sr-only">{m.finance_books_loading()}</span>
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}
            <div class="flex items-center gap-4 py-3.5">
              <Skeleton class="h-4 w-20" /><Skeleton class="h-4 w-56" /><Skeleton
                class="ml-auto h-4 w-24"
              />
            </div>
          {/each}
        </div>
      </div>
    {:else if empty && !showWhenEmpty}
      <EmptyState
        icon="books"
        align="start"
        level={2}
        title={m.finance_books_empty_title()}
        description={m.finance_books_empty_desc()}
      />
    {:else}
      {#if overview.data?.lockedThrough && current !== 'close'}
        <Alert tone="info">
          {m.finance_books_locked_through({ date: formatDateKey(overview.data.lockedThrough) })}
        </Alert>
      {/if}
      {@render children()}
    {/if}
  </div>
{/if}
