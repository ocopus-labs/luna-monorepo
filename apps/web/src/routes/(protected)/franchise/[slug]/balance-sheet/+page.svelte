<script lang="ts">
  import {
    exportHqBalanceSheetCsv,
    fetchHqBalanceSheet,
    formatDateKey,
    hqKeys,
    isBrandOwner,
    isDateKey,
    toPresentedError,
    toSectionState,
    type HqBalanceSheet,
    type HqBalanceSheetOutlet,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    DateStepper,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    cn,
    namesText,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { saveFile } from '$lib/files/save';
  import { setQuery } from '$lib/finance/expenses/url';
  import HqBsBlock from '$lib/hq/HqBsBlock.svelte';
  import { PLANS_HREF, countingFromTexts, hqMeta, notIncludedText } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Balance sheet (RX-45 `hq/balance-sheet`; UI-4a Report): each
   * outlet's balance sheet from its own books as at a date (exactly its
   * Books › Balance sheet), and the brand per currency, never added across
   * currencies. The branch accounts between the outlets shown are merged
   * into one row: they cancel, and what is left is goods still on the road.
   * Outlets the plan leaves out and franchisees sharing only the console are
   * named under the report, never read; an outlet that joined after the date
   * is named with why. Money only for roles that see it.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();

  const asOfParam = $derived.by(() => {
    const a = page.url.searchParams.get('asOf');
    return a && isDateKey(a) ? a : null;
  });
  const query = createQuery(() => ({
    queryKey: hqKeys.balanceSheet(brand?.id ?? '', asOfParam),
    queryFn: () => fetchHqBalanceSheet(client, brand!.id, asOfParam),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) =>
        d.outlets.length === 0 && d.notCovered.length === 0 && d.consoleOnly.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage));

  /** Why an outlet has no figures, or shorter ones: names with the reason. */
  function noteOf(o: HqBalanceSheetOutlet): string | null {
    const parts = [
      !o.included ? m.hq_bs_joined_after() : null,
      !o.booksOn ? m.hq_books_off_at_outlet() : null,
    ].filter((x) => x !== null);
    return parts.length ? m.hq_bs_outlet_note({ name: o.name, notes: parts.join(' · ') }) : null;
  }
  const outletNotes = (d: HqBalanceSheet) =>
    d.outlets.map((o) => ({ id: o.businessId, text: noteOf(o) })).filter((x) => x.text);

  let exporting = $state(false);
  async function download(d: HqBalanceSheet) {
    if (!brand || exporting) return;
    exporting = true;
    const name = `hq-balance-sheet-${d.asOf}.csv`;
    try {
      await saveFile(await exportHqBalanceSheetCsv(client, brand.id, d.asOf), name);
      toast.success(m.finance_books_export_ready(), { description: name });
    } catch (e) {
      toast.error(m.finance_books_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }
</script>

{#snippet bsNotes(d: HqBalanceSheet)}
  {#if outletNotes(d).length || d.consoleOnly.length || d.notCovered.length || d.countingFrom.length}
    <div class="flex flex-col gap-1" data-testid="hq-bs-notes">
      {#each outletNotes(d) as x (x.id)}<p>{x.text}</p>{/each}
      {#each countingFromTexts(d.countingFrom, 'year') as note (note.id)}
        <p data-testid="hq-counting-from">{note.text}</p>
      {/each}
      {#if d.consoleOnly.length}
        <p data-testid="hq-console-only">
          {m.hq_pl_console_note({
            count: d.consoleOnly.length,
            names: namesText(d.consoleOnly.map((o) => o.name)),
          })}
        </p>
      {/if}
      {#if d.notCovered.length}
        <p data-testid="hq-not-covered">
          {notIncludedText(d.notCovered)}
          {#if owner}
            <a href={PLANS_HREF} class="font-medium text-primary underline-offset-4 hover:underline"
              >{m.hq_compare_plans()}</a
            >
          {/if}
        </p>
      {/if}
    </div>
  {/if}
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_bs(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_bs()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_bs_title()} description={m.hq_bs_lead()}>
      {#snippet meta()}
        <span class="flex flex-wrap items-center gap-x-1.5" data-testid="hq-meta">
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        </span>
      {/snippet}
      {#snippet actions()}
        {#if query.data?.money && query.data.currencies.length > 0}
          <Button
            variant="outline"
            disabled={exporting}
            onclick={() => query.data && download(query.data)}
            ><Icon name="download" />{exporting
              ? m.finance_books_exporting()
              : m.finance_export_csv()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if query.data}
          <div class="flex items-center gap-2" role="group" aria-labelledby="hq-bs-as-of">
            <span id="hq-bs-as-of" class="text-sm text-muted-foreground"
              >{m.finance_books_as_of()}</span
            >
            <DateStepper
              value={query.data.asOf}
              today={query.data.today}
              max={query.data.today}
              format={(k) => formatDateKey(k)}
              onchange={(k) => setQuery(page.url, { asOf: k === query.data?.today ? null : k })}
            />
          </div>
        {/if}
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_bs_noun()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_bs_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_books_bs_assets()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_books_bs_liabilities()} value="" loading />
            <Kpi label={m.finance_books_bs_equity()} value="" loading />
            <Kpi label={m.hq_bs_check()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_bs_block_title()} loading>
            <TableSkeleton
              columns={[
                { label: m.finance_books_col_account() },
                { label: m.hq_bs_col_brand(), numeric: true },
              ]}
              rows={8}
            />
          </Section>
        </div>
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="store"
          title={m.hq_no_outlets_yet()}
          description={owner ? m.hq_no_outlets_owner() : m.hq_no_outlets_member()}
        />
      {/snippet}
      {#snippet data(d)}
        <div
          class={cn('flex flex-col gap-10', query.isFetching && 'opacity-70')}
          data-testid="hq-bs"
        >
          {#if d.outlets.length === 0}
            <PageEmpty
              kind="locked"
              level={2}
              title={m.hq_none_covered_title()}
              description={notIncludedText(d.notCovered) ?? undefined}
              action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
            />
          {:else if !d.money}
            <PageEmpty
              kind="restricted"
              level={2}
              title={m.hq_bs_restricted_title()}
              description={m.hq_pl_no_money_body()}
            />
          {:else if d.currencies.length === 0}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="books"
              title={m.hq_bs_none()}
              description={m.hq_bs_first_body()}
            />
            <div class="text-xs leading-[1.125rem] text-muted-foreground">
              {@render bsNotes(d)}
            </div>
          {:else}
            {#each d.currencies as c, i (c.currency)}
              <HqBsBlock data={d} currency={c}>
                {#snippet notes()}
                  {#if i === d.currencies.length - 1}{@render bsNotes(d)}{/if}
                {/snippet}
              </HqBsBlock>
            {/each}
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}
