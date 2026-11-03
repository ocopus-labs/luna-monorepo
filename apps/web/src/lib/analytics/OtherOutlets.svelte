<script lang="ts">
  import { browser } from '$app/environment';
  import { afterNavigate } from '$app/navigation';
  import {
    fetchOutletsToday,
    formatMoney,
    ownerKeys,
    toSectionState,
    type OutletToday,
    type OutletsToday,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Section, Sheet, Skeleton, namesText } from '@ocopus/ui';
  import { persisted } from '$lib/local/persisted';
  import SectionView from '$lib/section/SectionView.svelte';
  import OutletsTodayTable from './OutletsTodayTable.svelte';
  import { OTHER_OUTLETS_SHOWN, otherOutletsView } from './other-outlets';

  /**
   * "Your other outlets today" (analytics-brief an08, D13; archetypes §1
   * Overview): at the bottom of the store dashboard, below the store's own
   * figures. The busiest three of the caller's other outlets as table rows
   * (by net sales, or orders where money isn't shown), outlets with nothing
   * today folded into one quiet line, and "See all" opening a searchable
   * sheet of every outlet. Each outlet on its own business day and in its
   * own currency; net sales only where the caller's role there can see
   * money (the server leaves it null otherwise). One request (the account
   * rollup), never one per outlet. Absent with a single outlet.
   */
  interface Props {
    client: PolicyClient;
    currentBusinessId: string;
    /** Outlets in the caller's switcher: with one, no request is made. */
    outletCount: number;
  }
  let { client, currentBusinessId, outletCount }: Props = $props();

  // OFF-04b: saved under the business on screen, on an owner's or manager's
  // device only (`persistFor: 'manager'`), so offline it shows the last copy.
  const queryClient = useQueryClient();
  const outlets = createQuery(() =>
    persisted(
      {
        queryKey: ownerKeys.outletsToday(currentBusinessId),
        queryFn: () => fetchOutletsToday(client),
        enabled: browser && outletCount >= 2,
        refetchInterval: 120_000,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const section = $derived(
    toSectionState<OutletsToday>(outlets, {
      isEmpty: (d) => !d.outlets.some((o) => o.businessId !== currentBusinessId),
    }),
  );
  const view = $derived(otherOutletsView(outlets.data?.outlets ?? [], currentBusinessId));
  const anyMoney = $derived(view.ranked.some((o) => o.netSales !== null));
  let allOpen = $state(false);

  const quietLine = (list: readonly OutletToday[]) =>
    m.dash_outlets_nothing_yet({
      count: list.length,
      shown: list.length.toLocaleString('en-IN'),
      names: namesText(list.map((o) => o.name)),
    });

  // A row switches outlet: close the sheet once we're there.
  afterNavigate(() => (allOpen = false));
</script>

{#snippet seeAll()}
  {#if view.ranked.length >= 2 && view.more}
    <Button
      variant="link"
      size="sm"
      class="h-auto self-start px-0"
      onclick={() => (allOpen = true)}
      data-outlets-see-all
    >
      {m.dash_outlets_see_all({ count: view.ranked.length.toLocaleString('en-IN') })}
    </Button>
  {/if}
{/snippet}

{#if outletCount >= 2}
  <SectionView
    state={section}
    noun={m.dash_outlets_noun()}
    onRetry={() => void outlets.refetch()}
    retrying={outlets.isFetching}
  >
    {#snippet loading()}
      <div class="flex flex-col gap-3">
        <Skeleton class="h-5 w-48" />
        <div class="flex flex-col divide-y border-y">
          {#each Array.from({ length: Math.min(outletCount - 1, OTHER_OUTLETS_SHOWN) }, (_, i) => i) as i (i)}
            <div class="flex items-center justify-between gap-4 py-3">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-20" />
            </div>
          {/each}
        </div>
      </div>
    {/snippet}
    {#snippet empty()}{/snippet}
    {#snippet data(d: OutletsToday)}
      {@const v = otherOutletsView(d.outlets, currentBusinessId)}
      {#if v.top.length === 0}
        <!-- Nothing anywhere else yet today: the whole section is one line. -->
        <p
          class="flex flex-wrap items-baseline gap-x-2 text-[0.8125rem] leading-5 text-muted-foreground"
          data-section="outlets"
          data-outlets-quiet
        >
          <span>{quietLine(v.quiet)}</span>
          {@render seeAll()}
        </p>
      {:else}
        <Section
          id="outlets"
          title={m.dash_outlets_title()}
          description={d.total
            ? m.dash_outlets_total({ amount: formatMoney(d.total.netSales, d.total.currency) })
            : undefined}
          class="gap-3"
        >
          <div class="flex flex-col gap-3" data-section="outlets">
            {#key anyMoney}
              <OutletsTodayTable
                rows={v.top}
                money={anyMoney}
                label={m.dash_outlets_title()}
                folded={v.quiet.length > 0 ? quietLine(v.quiet) : null}
              />
            {/key}
            {@render seeAll()}
          </div>
        </Section>
      {/if}
    {/snippet}
  </SectionView>

  <Sheet.Root bind:open={allOpen}>
    <Sheet.Content side="right" class="w-[min(36rem,100%-2rem)] gap-5 overflow-y-auto p-6">
      <Sheet.Header class="pr-12">
        <Sheet.Title>{m.dash_outlets_all_title()}</Sheet.Title>
        <Sheet.Description>{m.dash_outlets_all_body()}</Sheet.Description>
      </Sheet.Header>
      {#key anyMoney}
        <OutletsTodayTable
          rows={view.ranked}
          money={anyMoney}
          label={m.dash_outlets_all_title()}
          search
        />
      {/key}
    </Sheet.Content>
  </Sheet.Root>
{/if}
