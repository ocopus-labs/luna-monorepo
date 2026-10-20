<script lang="ts">
  import {
    fetchDishReviews,
    fetchVisitFeedback,
    formatDateTime,
    reviewKeys,
    toSectionState,
    type DishReviewList,
    type VisitFeedbackList,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    Icon,
    PageTabs,
    SegmentedControl,
    Skeleton,
    cn,
    type PageTab,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Reviews (QA: the nav entry 404'd), read-only: what guests said about
   * their visit (the order tracker's rating) and about dishes, newest first,
   * with a star filter, in plain rows. Replies, hiding and public reviews
   * come with the reviews feature (consumer-pages CP3/CP4).
   */
  let { data }: PageProps = $props();
  const client = browserStaffClient();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const businessId = $derived(ctx?.business.id ?? '');
  const tenant = $derived(ctx ? tenantBase(ctx.business.type, ctx.business.slug) : '');
  const timezone = $derived(ctx?.business.timezone ?? 'Asia/Kolkata');
  const access = $derived(data.reviews);

  const PAGE = 25;
  const tab = $derived<'visits' | 'dishes'>(
    page.url.searchParams.get('tab') === 'dishes' ? 'dishes' : 'visits',
  );
  const rating = $derived.by(() => {
    const n = Number(page.url.searchParams.get('stars'));
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  });
  const skip = $derived(Math.max(0, Number(page.url.searchParams.get('from')) || 0));
  const filter = $derived({ rating, skip, take: PAGE });

  const visits = createQuery(() => ({
    queryKey: reviewKeys.visits(businessId, filter),
    queryFn: () => fetchVisitFeedback(client, businessId, filter),
    enabled: !!ctx && !!access?.read && tab === 'visits',
    placeholderData: (prev: VisitFeedbackList | undefined) => prev,
  }));
  const dishes = createQuery(() => ({
    queryKey: reviewKeys.dishes(businessId, filter),
    queryFn: () => fetchDishReviews(client, businessId, filter),
    enabled: !!ctx && !!access?.read && tab === 'dishes',
    placeholderData: (prev: DishReviewList | undefined) => prev,
  }));
  const visitState = $derived(toSectionState(visits, { isEmpty: (d) => d.total === 0 && !rating }));
  const dishState = $derived(toSectionState(dishes, { isEmpty: (d) => d.total === 0 && !rating }));
  const total = $derived(tab === 'visits' ? (visits.data?.total ?? 0) : (dishes.data?.total ?? 0));

  function href(next: { tab?: string; stars?: number | null; from?: number }): string {
    const q = new URLSearchParams();
    const t = next.tab ?? tab;
    const s = next.stars === undefined ? rating : next.stars;
    const f = next.from ?? 0;
    if (t === 'dishes') q.set('tab', 'dishes');
    if (s) q.set('stars', String(s));
    if (f) q.set('from', String(f));
    const qs = q.toString();
    return `${tenant}/reviews${qs ? `?${qs}` : ''}`;
  }

  const tabs = $derived<PageTab[]>([
    {
      href: href({ tab: 'visits', stars: null }),
      label: m.reviews_tab_visits(),
      count: null,
      current: tab === 'visits',
    },
    {
      href: href({ tab: 'dishes', stars: null }),
      label: m.reviews_tab_dishes(),
      count: null,
      current: tab === 'dishes',
    },
  ]);
  const starOptions = $derived([
    { value: 'all', label: m.common_all() },
    ...[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: m.reviews_stars_short({ n }) })),
  ]);
  const when = (iso: string | Date) => formatDateTime(iso, { timeZone: timezone });
</script>

<svelte:head
  ><title>{ctx ? m.reviews_head({ business: ctx.business.name }) : m.reviews_title()}</title
  ></svelte:head
>

{#snippet stars(n: number)}
  <span class="inline-flex items-center gap-1 font-semibold text-foreground tabular-nums">
    <Icon name="reviews" variant="duotone" size={16} class="text-warning" />
    {n}<span class="sr-only"> {m.reviews_out_of_five()}</span>
  </span>
{/snippet}

{#snippet pager()}
  {#if total > PAGE}
    <nav class="flex items-center justify-between gap-3 pt-2" aria-label={m.reviews_pages()}>
      <Button
        variant="outline"
        disabled={skip === 0}
        onclick={() => goto(href({ from: Math.max(0, skip - PAGE) }))}
        ><Icon name="chevron-left" size={16} />{m.reviews_previous()}</Button
      >
      <span class="text-sm text-muted-foreground tabular-nums"
        >{m.reviews_range({
          from: skip + 1,
          to: Math.min(skip + PAGE, total),
          total,
        })}</span
      >
      <Button
        variant="outline"
        disabled={skip + PAGE >= total}
        onclick={() => goto(href({ from: skip + PAGE }))}
        >{m.reviews_next()}<Icon name="chevron-right" size={16} /></Button
      >
    </nav>
  {/if}
{/snippet}

{#snippet loadingRows()}
  <div class="divide-y border-y" aria-busy="true">
    {#each [0, 1, 2, 3, 4] as i (i)}
      <div class="flex flex-col gap-2 py-4">
        <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-64 max-w-full" />
      </div>
    {/each}
  </div>
{/snippet}

{#if !ctx || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-6 pb-40 sm:pb-8" data-reviews-page>
    <div class="flex flex-col gap-4">
      <header class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.reviews_title()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">{m.reviews_lead()}</p>
      </header>
      {#if access.read}
        <div class="border-b"><PageTabs label={m.reviews_tabs()} {tabs} /></div>
      {/if}
    </div>

    {#if !access.read}
      <EmptyState
        icon="reviews"
        align="start"
        title={m.reviews_no_access_title()}
        description={m.reviews_no_access_body()}
      />
    {:else}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label={m.reviews_filter_stars()}
          value={rating ? String(rating) : 'all'}
          options={starOptions}
          onValueChange={(v) => goto(href({ stars: v === 'all' ? null : Number(v) }))}
        />
        {#if tab === 'visits' && visits.data?.average != null}
          <p class="text-sm text-muted-foreground" data-reviews-average>
            {m.reviews_average({ average: visits.data.average.toFixed(1) })}
          </p>
        {/if}
      </div>

      {#if tab === 'visits'}
        <SectionView
          state={visitState}
          noun={m.reviews_noun()}
          featureLabel={m.reviews_title()}
          featureHref={null}
          onRetry={() => visits.refetch()}
          retrying={visits.isFetching}
        >
          {#snippet loading()}{@render loadingRows()}{/snippet}
          {#snippet empty()}
            <EmptyState
              icon="reviews"
              align="start"
              title={m.reviews_visits_empty_title()}
              description={m.reviews_visits_empty_body()}
            />
          {/snippet}
          {#snippet data(d)}
            {#if d.items.length === 0}
              <p class="border-y py-10 text-sm text-muted-foreground">
                {m.reviews_none_with_stars()}
              </p>
            {:else}
              <ul
                class={cn(
                  'flex flex-col divide-y border-y',
                  visits.isPlaceholderData && 'opacity-70',
                )}
                aria-label={m.reviews_tab_visits()}
              >
                {#each d.items as r (r.orderId)}
                  <li class="flex flex-col gap-1.5 py-4" data-review-row>
                    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      {@render stars(r.rating)}
                      <span class="text-[0.8125rem] text-muted-foreground"
                        >{when(r.submittedAt)}</span
                      >
                    </div>
                    {#if r.comment}
                      <p class="text-[0.9375rem] break-words text-foreground">{r.comment}</p>
                    {/if}
                    <a
                      href="{tenant}/orders/{r.orderId}"
                      class="self-start text-[0.8125rem] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      {r.tableNumber
                        ? m.reviews_order_table({
                            number: r.orderNumber,
                            type: orderTypeLabel(r.orderType),
                            table: r.tableNumber,
                          })
                        : m.reviews_order({
                            number: r.orderNumber,
                            type: orderTypeLabel(r.orderType),
                          })}
                    </a>
                  </li>
                {/each}
              </ul>
              {@render pager()}
            {/if}
          {/snippet}
        </SectionView>
      {:else}
        <SectionView
          state={dishState}
          noun={m.reviews_noun()}
          featureLabel={m.reviews_title()}
          featureHref={null}
          onRetry={() => dishes.refetch()}
          retrying={dishes.isFetching}
        >
          {#snippet loading()}{@render loadingRows()}{/snippet}
          {#snippet empty()}
            <EmptyState
              icon="reviews"
              align="start"
              title={m.reviews_dishes_empty_title()}
              description={m.reviews_dishes_empty_body()}
            />
          {/snippet}
          {#snippet data(d)}
            {#if d.reviews.length === 0}
              <p class="border-y py-10 text-sm text-muted-foreground">
                {m.reviews_none_with_stars()}
              </p>
            {:else}
              <ul
                class={cn(
                  'flex flex-col divide-y border-y',
                  dishes.isPlaceholderData && 'opacity-70',
                )}
                aria-label={m.reviews_tab_dishes()}
              >
                {#each d.reviews as r (r.id)}
                  <li class="flex flex-col gap-1.5 py-4" data-review-row>
                    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                      <span class="flex min-w-0 items-center gap-3">
                        {@render stars(r.rating)}
                        <span class="truncate text-[0.9375rem] font-medium text-foreground"
                          >{r.menuItemName}</span
                        >
                      </span>
                      <span class="text-[0.8125rem] text-muted-foreground">{when(r.createdAt)}</span
                      >
                    </div>
                    {#if r.comment}
                      <p class="text-[0.9375rem] break-words text-foreground">{r.comment}</p>
                    {/if}
                    <span class="text-[0.8125rem] text-muted-foreground">{r.authorName}</span>
                  </li>
                {/each}
              </ul>
              {@render pager()}
            {/if}
          {/snippet}
        </SectionView>
      {/if}
    {/if}
  </div>
{/if}
