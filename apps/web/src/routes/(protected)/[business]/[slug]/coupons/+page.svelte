<script lang="ts">
  import {
    couponKeys,
    dateKey,
    fetchCoupons,
    formatMoney,
    toSectionState,
    type CouponList,
    type CouponStatusFilter,
    type CouponView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    EmptyState,
    Icon,
    PageTabs,
    Skeleton,
    cn,
    type PageTab,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { couponsPage } from '$lib/coupons/access';
  import CouponsNotice from '$lib/coupons/CouponsNotice.svelte';
  import { couponStatus, ruleInWords, usesLabel, windowLabel } from '$lib/coupons/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Coupons (customers-brief §5.5): status tabs with the server's counts, one
   * hairline table of codes, the rule in words, uses and the window in the
   * business timezone. Inactive coupons (switched off) sit under All.
   */
  let { data }: PageProps = $props();
  const p = $derived(couponsPage(data));
  const access = $derived(data.coupons);
  const client = browserStaffClient();

  const TABS = [
    { id: 'all', label: m.common_all },
    { id: 'active', label: m.coupons_status_active },
    { id: 'scheduled', label: m.coupons_status_scheduled },
    { id: 'expired', label: m.coupons_status_expired },
    { id: 'archived', label: m.coupons_status_archived },
  ] as const;
  type TabId = (typeof TABS)[number]['id'];
  const tab = $derived<TabId>(
    TABS.find((t) => t.id === page.url.searchParams.get('status'))?.id ?? 'all',
  );
  const status = $derived<CouponStatusFilter | undefined>(tab === 'all' ? undefined : tab);

  const list = createQuery(() => ({
    queryKey: couponKeys.list(p?.businessId ?? '', status),
    queryFn: () => fetchCoupons(client, p!.businessId, status),
    enabled: !!p && !!access?.read,
    placeholderData: (prev: CouponList | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const counts = $derived(list.data?.counts);
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.counts.all === 0 }));
  const tabs = $derived<PageTab[]>(
    TABS.map((t) => ({
      href: t.id === 'all' ? `${p?.tenant}/coupons` : `${p?.tenant}/coupons?status=${t.id}`,
      label: t.label(),
      count: counts ? counts[t.id] : null,
      current: t.id === tab,
    })),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const todayKey = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');

  const detail = (c: CouponView) => `${p!.tenant}/coupons/${c.id}`;
  const minOrder = (c: CouponView) =>
    c.minOrderValue > 0 ? formatMoney(c.minOrderValue, p!.currency) : m.common_none();
  const perCustomer = (c: CouponView) =>
    c.perCustomerLimit
      ? c.firstOrderOnly
        ? m.coupons_per_customer_first({ limit: c.perCustomerLimit })
        : `${c.perCustomerLimit}`
      : c.firstOrderOnly
        ? m.coupons_first_order()
        : m.coupons_no_limit();
  const emptyTab: Record<TabId, () => string> = {
    all: m.coupons_empty_all,
    active: m.coupons_empty_active,
    scheduled: m.coupons_empty_scheduled,
    expired: m.coupons_empty_expired,
    archived: m.coupons_empty_archived,
  };
</script>

<svelte:head
  ><title
    >{p
      ? m.coupons_head({ page: m.coupons_title(), business: p.businessName })
      : m.coupons_title()}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-6 pb-40 sm:pb-8">
    <div class="flex flex-col gap-4">
      <header class="flex items-start justify-between gap-4 sm:items-end">
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
            {m.coupons_title()}
          </h1>
          <p class="text-[0.875rem] leading-6 text-muted-foreground">
            {m.coupons_list_lead()}
          </p>
        </div>
        {#if access.read && access.create}
          <Button href={`${p.tenant}/coupons/new`} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.coupons_new()}</Button
          >
        {/if}
      </header>
      {#if access.read}
        <div class="border-b"><PageTabs label={m.coupons_status_tabs()} {tabs} /></div>
      {/if}
    </div>

    {#if !access.read}
      <CouponsNotice page={p} {access} />
    {:else}
      {#if access.graceReadOnly}
        <Alert tone="warning" title={m.coupons_read_only_title()}>
          {m.coupons_read_only_body()}
        </Alert>
      {/if}
      <SectionView
        state={section}
        noun={m.coupons_noun_coupons()}
        featureLabel={m.coupons_title()}
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="flex items-center gap-6 py-4">
                <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-40" /><Skeleton
                  class="h-4 w-16 max-md:hidden"
                /><Skeleton class="h-4 w-12 max-md:hidden" /><Skeleton
                  class="ml-auto h-6 w-16 rounded-full"
                />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          <EmptyState
            icon="coupons"
            align="start"
            title={m.coupons_empty_title()}
            description={m.coupons_empty_body()}
          >
            {#snippet actions()}
              {#if access.create}
                <Button href={`${p.tenant}/coupons/new`}
                  ><Icon name="plus" size={16} />{m.coupons_new()}</Button
                >
              {/if}
            {/snippet}
          </EmptyState>
        {/snippet}
        {#snippet data(d)}
          {#if d.coupons.length === 0}
            <p class="border-b py-10 text-sm text-muted-foreground">
              {emptyTab[tab]()}
              <Button variant="link" class="px-1" href={`${p.tenant}/coupons`}
                >{m.coupons_show_all()}</Button
              >
            </p>
          {:else}
            <div class="overflow-x-auto max-md:hidden">
              <table
                class={cn(
                  'w-full border-collapse text-[0.875rem]',
                  list.isFetching && list.isPlaceholderData && 'opacity-70',
                )}
              >
                <caption class="sr-only">{m.coupons_list_caption()}</caption>
                <thead>
                  <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                    <th scope="col" class="py-2 pr-3 font-medium">{m.coupons_code()}</th>
                    <th scope="col" class="py-2 pr-3 font-medium">{m.coupons_col_rule()}</th>
                    <th scope="col" class="py-2 pr-3 text-right font-medium"
                      >{m.coupons_col_min()}</th
                    >
                    <th scope="col" class="py-2 pr-3 text-right font-medium"
                      >{m.coupons_col_uses()}</th
                    >
                    <th scope="col" class="py-2 pr-3 pl-6 font-medium max-lg:hidden"
                      >{m.coupons_col_per_customer()}</th
                    >
                    <th scope="col" class="py-2 pr-3 font-medium">{m.coupons_col_window()}</th>
                    <th scope="col" class="py-2 font-medium">{m.coupons_status()}</th>
                  </tr>
                </thead>
                <tbody class="divide-y">
                  {#each d.coupons as c (c.id)}
                    {@const s = couponStatus(c.status)}
                    <tr class="transition-colors hover:bg-muted/50">
                      <td class="py-1.5 pr-3">
                        <Button
                          variant="ghost"
                          href={detail(c)}
                          class="-ml-2 h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-mono font-medium tracking-wide text-foreground"
                        >
                          <span>{c.code}</span>
                          {#if c.description}
                            <span
                              class="max-w-48 truncate font-sans text-xs font-normal tracking-normal text-muted-foreground"
                              >{c.description}</span
                            >
                          {/if}
                        </Button>
                      </td>
                      <td class="py-3 pr-3 text-foreground tabular-nums"
                        >{ruleInWords(c, p.currency)}</td
                      >
                      <td
                        class="py-3 pr-3 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                        >{minOrder(c)}</td
                      >
                      <td
                        class="py-3 pr-3 text-right whitespace-nowrap text-foreground tabular-nums"
                        >{usesLabel(c)}</td
                      >
                      <td class="py-3 pr-3 pl-6 text-muted-foreground tabular-nums max-lg:hidden"
                        >{perCustomer(c)}</td
                      >
                      <td class="py-3 pr-3 whitespace-nowrap text-muted-foreground tabular-nums"
                        >{windowLabel(c, p.timezone, todayKey)}</td
                      >
                      <td class="py-3"><Badge tone={s.tone}>{s.label}</Badge></td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <ul class="divide-y border-y md:hidden" aria-label={m.coupons_title()}>
              {#each d.coupons as c (c.id)}
                {@const s = couponStatus(c.status)}
                <li>
                  <Button
                    variant="ghost"
                    href={detail(c)}
                    class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                  >
                    <span class="flex min-w-0 flex-col gap-1">
                      <span
                        class="truncate font-mono text-[0.9375rem] font-medium tracking-wide text-foreground"
                        >{c.code}</span
                      >
                      <span class="truncate text-xs text-muted-foreground tabular-nums">
                        {ruleInWords(c, p.currency)} · {windowLabel(c, p.timezone, todayKey)}
                      </span>
                    </span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >{m.coupons_uses_used({ uses: usesLabel(c) })}</span
                      >
                    </span>
                  </Button>
                </li>
              {/each}
            </ul>
          {/if}
        {/snippet}
      </SectionView>
    {/if}
  </div>

  {#if access.read && access.create}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" size="lg" href={`${p.tenant}/coupons/new`}
        ><Icon name="plus" size={16} />{m.coupons_new()}</Button
      >
    </div>
  {/if}
{/if}
