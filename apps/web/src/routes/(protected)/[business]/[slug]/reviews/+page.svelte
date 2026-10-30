<script lang="ts">
  import {
    fetchDeliveryFeedback,
    fetchDishReviews,
    fetchReviewSummary,
    fetchVisitFeedback,
    formatDateTime,
    hideReview,
    reviewKeys,
    toPresentedError,
    toSectionState,
    unhideReview,
    type DeliveryFeedbackList,
    type DishReviewList,
    type HiddenFilter,
    type VisitFeedbackList,
    type VisitFeedbackRow,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    DELIVERY_FEEDBACK_REASONS,
    type ReviewHideReason,
    type ReviewVisibility,
    type Thumbs,
  } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    FilterBar,
    Icon,
    Kpi,
    KpiGrid,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    PageTabs,
    Section,
    Select,
    cn,
    toast,
    type PageTab,
  } from '@ocopus/ui';
  import { BarList, type BarListItem } from '@ocopus/ui/charts';
  import { verticalOf } from '@ocopus/domain/browser';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import HideReviewDialog from '$lib/reviews/HideReviewDialog.svelte';
  import ReviewStars from '$lib/reviews/ReviewStars.svelte';
  import VisitReviewRow from '$lib/reviews/VisitReviewRow.svelte';
  import { deliveryReasonLabel, hideReasonLabel } from '$lib/reviews/labels';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Reviews (consumer-pages-plan v2 §7.2, CX9), owners and managers only:
   * what guests said about their visit (public and private), their dish
   * thumbs, and the private delivery ratings (UI-4e Overview). The summary
   * leads with the average visit rating and how the stars split; the tiles
   * are things to act on (unreplied, private); zeros fold away;
   * filters live in the URL. The owner replies in place and may hide a
   * review only with a listed reason (a platform admin can restore it).
   * Delivery reasons are listed per rider for coaching: no score, no rank.
   */
  let { data }: PageProps = $props();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const businessId = $derived(ctx?.business.id ?? '');
  const tenant = $derived(ctx ? tenantBase(ctx.business.type, ctx.business.slug) : '');
  const timezone = $derived(ctx?.business.timezone ?? 'Asia/Kolkata');
  const access = $derived(data.reviews);

  type Tab = 'visits' | 'dishes' | 'delivery';
  const PAGE = 25;
  const params = $derived(page.url.searchParams);
  const tab = $derived<Tab>(
    params.get('tab') === 'dishes'
      ? 'dishes'
      : params.get('tab') === 'delivery'
        ? 'delivery'
        : 'visits',
  );
  const rating = $derived.by(() => {
    const n = Number(params.get('stars'));
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  });
  const visibility = $derived<ReviewVisibility | null>(
    params.get('who') === 'public' || params.get('who') === 'private'
      ? (params.get('who') as ReviewVisibility)
      : null,
  );
  const hidden = $derived<HiddenFilter | null>(
    params.get('hidden') === 'only' || params.get('hidden') === 'exclude'
      ? (params.get('hidden') as HiddenFilter)
      : null,
  );
  const replied = $derived<'yes' | 'no' | null>(
    params.get('replied') === 'yes' || params.get('replied') === 'no'
      ? (params.get('replied') as 'yes' | 'no')
      : null,
  );
  const thumbs = $derived<Thumbs | null>(
    params.get('thumbs') === 'up' || params.get('thumbs') === 'down'
      ? (params.get('thumbs') as Thumbs)
      : null,
  );
  const driverId = $derived(params.get('rider') || null);
  const skip = $derived(Math.max(0, Number(params.get('from')) || 0));

  const visitFilter = $derived({ rating, visibility, hidden, replied, skip, take: PAGE });
  const dishFilter = $derived({ rating, hidden, skip, take: PAGE });
  const deliveryFilter = $derived({ thumbs, driverId, skip, take: PAGE });
  const filtered = $derived(
    tab === 'visits'
      ? !!(rating || visibility || hidden || replied)
      : tab === 'dishes'
        ? !!(rating || hidden)
        : !!(thumbs || driverId),
  );

  const enabled = $derived(!!ctx && !!access?.read);
  const summary = createQuery(() => ({
    queryKey: reviewKeys.summary(businessId),
    queryFn: () => fetchReviewSummary(client, businessId),
    enabled,
  }));
  const visits = createQuery(() => ({
    queryKey: reviewKeys.visits(businessId, visitFilter),
    queryFn: () => fetchVisitFeedback(client, businessId, visitFilter),
    enabled: enabled && tab === 'visits',
    placeholderData: (prev: VisitFeedbackList | undefined) => prev,
  }));
  const dishes = createQuery(() => ({
    queryKey: reviewKeys.dishes(businessId, dishFilter),
    queryFn: () => fetchDishReviews(client, businessId, dishFilter),
    enabled: enabled && tab === 'dishes',
    placeholderData: (prev: DishReviewList | undefined) => prev,
  }));
  const delivery = createQuery(() => ({
    queryKey: reviewKeys.delivery(businessId, deliveryFilter),
    queryFn: () => fetchDeliveryFeedback(client, businessId, deliveryFilter),
    enabled: enabled && tab === 'delivery',
    placeholderData: (prev: DeliveryFeedbackList | undefined) => prev,
  }));
  const visitState = $derived(
    toSectionState(visits, { isEmpty: (d) => d.total === 0 && !filtered }),
  );
  const dishState = $derived(
    toSectionState(dishes, { isEmpty: (d) => d.total === 0 && !filtered }),
  );
  const deliveryState = $derived(
    toSectionState(delivery, {
      isEmpty: (d) => d.total === 0 && !filtered && d.drivers.length === 0,
    }),
  );
  const total = $derived(
    tab === 'visits'
      ? (visits.data?.total ?? 0)
      : tab === 'dishes'
        ? (dishes.data?.total ?? 0)
        : (delivery.data?.total ?? 0),
  );

  /** Same tab, these params changed (null = drop); the page goes back to the start. */
  function href(next: Record<string, string | number | null>, nextTab: Tab = tab): string {
    const q = new URLSearchParams();
    if (nextTab !== 'visits') q.set('tab', nextTab);
    if (nextTab === tab) {
      for (const [k, v] of params) if (k !== 'tab' && k !== 'from') q.set(k, v);
    }
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '' || v === 0) q.delete(k);
      else q.set(k, String(v));
    }
    const qs = q.toString();
    return `${tenant}/reviews${qs ? `?${qs}` : ''}`;
  }
  const setParam = (k: string, v: string) =>
    goto(href({ [k]: v || null }), { replaceState: true, keepFocus: true, noScroll: true });

  // Item words by vertical: a shop's guests rate products, a salon's services.
  const vertical = $derived(verticalOf(ctx?.business.type));
  const itemsTab = $derived(
    vertical === 'restaurant'
      ? m.reviews_tab_dishes()
      : vertical === 'retail'
        ? m.cust_u4_rev_tab_products()
        : vertical === 'services'
          ? m.cust_u4_rev_tab_services()
          : m.cust_u4_rev_tab_items(),
  );
  const itemsLiked = $derived(
    vertical === 'restaurant'
      ? m.reviews_stat_dishes()
      : vertical === 'retail'
        ? m.cust_u4_rev_products_liked()
        : vertical === 'services'
          ? m.cust_u4_rev_services_liked()
          : m.cust_u4_rev_items_liked(),
  );
  // Delivery ratings only matter to a food business, or one that has some.
  const showDelivery = $derived(
    vertical === 'restaurant' || (summary.data?.delivery.count ?? 0) > 0 || tab === 'delivery',
  );
  const pageTabs = $derived<PageTab[]>([
    {
      href: href({}, 'visits'),
      label: m.reviews_tab_visits(),
      count: null,
      current: tab === 'visits',
    },
    { href: href({}, 'dishes'), label: itemsTab, count: null, current: tab === 'dishes' },
    ...(showDelivery
      ? [
          {
            href: href({}, 'delivery'),
            label: m.reviews_tab_delivery(),
            count: null,
            current: tab === 'delivery',
          },
        ]
      : []),
  ]);

  // ── The summary (counts only; owners and managers) ──
  const sum = $derived(summary.data ?? null);
  const nothingYet = $derived(
    !!sum && sum.visits.count === 0 && sum.dishes.count === 0 && sum.delivery.count === 0,
  );
  const STAR_TONE = { 5: 1, 4: 1, 3: 'muted', 2: 'warning', 1: 'destructive' } as const;
  const stars = $derived<BarListItem[]>(
    sum
      ? ([5, 4, 3, 2, 1] as const).map((n) => ({
          id: `s${n}`,
          label: m.reviews_stars_short({ n }),
          value: sum.visits.distribution[String(n) as '1' | '2' | '3' | '4' | '5'] ?? 0,
          display: String(sum.visits.distribution[String(n) as '1' | '2' | '3' | '4' | '5'] ?? 0),
          tone: STAR_TONE[n],
        }))
      : [],
  );
  const unreplied = $derived(sum ? Math.max(0, sum.visits.count - sum.visits.repliedCount) : 0);
  const avg = (n: number | null | undefined) => (n == null ? null : n.toFixed(1));

  const starOptions = $derived([
    { value: '', label: m.common_all() },
    ...[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: m.reviews_stars_short({ n }) })),
  ]);
  const visibilityOptions = $derived([
    { value: '', label: m.reviews_visibility_any() },
    { value: 'public', label: m.reviews_visibility_public() },
    { value: 'private', label: m.reviews_visibility_private() },
  ]);
  const hiddenOptions = $derived([
    { value: '', label: m.reviews_hidden_all() },
    { value: 'exclude', label: m.reviews_hidden_exclude() },
    { value: 'only', label: m.reviews_hidden_only() },
  ]);
  const repliedOptions = $derived([
    { value: '', label: m.reviews_replied_any() },
    { value: 'no', label: m.reviews_replied_no() },
    { value: 'yes', label: m.reviews_replied_yes() },
  ]);
  const thumbsOptions = $derived([
    { value: '', label: m.reviews_thumbs_any() },
    { value: 'down', label: m.reviews_thumbs_down() },
    { value: 'up', label: m.reviews_thumbs_up() },
  ]);
  // Riders by name (never by how they're rated).
  const riders = $derived(
    [...(delivery.data?.drivers ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  );
  const riderOptions = $derived([
    { value: '', label: m.reviews_driver_any() },
    ...riders.map((d) => ({ value: d.driverId, label: d.name })),
    // A rider not in this list (an old link): named as "a rider", never by a raw id.
    ...(driverId && !riders.some((d) => d.driverId === driverId)
      ? [{ value: driverId, label: m.reviews_delivery_no_rider() }]
      : []),
  ]);

  const when = (iso: string | Date) => formatDateTime(iso, { timeZone: timezone });

  // ── Moderation ──
  const refresh = () => queryClient.invalidateQueries({ queryKey: reviewKeys.all(businessId) });

  let hideTarget = $state<{ kind: 'visit' | 'dish'; id: string } | null>(null);
  let hideOpen = $state(false);
  let hideBusy = $state(false);
  let hideError = $state<string | null>(null);
  let unhiding = $state<string | null>(null);

  function askHide(kind: 'visit' | 'dish', id: string) {
    hideTarget = { kind, id };
    hideError = null;
    hideOpen = true;
  }
  async function confirmHide(reason: ReviewHideReason) {
    if (!hideTarget) return;
    hideBusy = true;
    hideError = null;
    try {
      await hideReview(client, businessId, hideTarget.kind, hideTarget.id, reason);
      hideOpen = false;
      toast.success(m.reviews_hidden_toast());
      await refresh();
    } catch (err) {
      hideError = toPresentedError(err).message;
    } finally {
      hideBusy = false;
    }
  }
  async function unhide(kind: 'visit' | 'dish', id: string) {
    unhiding = id;
    try {
      await unhideReview(client, businessId, kind, id);
      toast.success(m.reviews_unhidden_toast());
      await refresh();
    } catch (err) {
      toast.error(toPresentedError(err).message);
    } finally {
      unhiding = null;
    }
  }
</script>

<svelte:head
  ><title>{ctx ? m.reviews_head({ business: ctx.business.name }) : m.reviews_title()}</title
  ></svelte:head
>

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
        >{m.reviews_range({ from: skip + 1, to: Math.min(skip + PAGE, total), total })}</span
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

{#snippet loadingRows()}<ListSkeleton rows={5} plain />{/snippet}

{#snippet noneMatching()}
  <PageEmpty
    kind="filtered"
    title={m.reviews_none_matching()}
    onClear={() =>
      goto(
        href({ stars: null, who: null, hidden: null, replied: null, thumbs: null, rider: null }),
      )}
  />
{/snippet}

{#snippet filter(
  label: string,
  key: string,
  value: string,
  options: { value: string; label: string }[],
)}
  <Select
    {value}
    {options}
    aria-label={`${label}: ${options.find((o) => o.value === value)?.label ?? ''}`}
    onValueChange={(v) => setParam(key, v)}
    class="w-full min-w-0 sm:w-52"
  />
{/snippet}

{#if !ctx || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-10 pb-40 sm:pb-8" data-reviews-page>
    <PageHeader title={m.reviews_title()} description={m.reviews_lead()}>
      {#snippet tabs()}
        {#if access.read && !nothingYet}<PageTabs label={m.reviews_tabs()} tabs={pageTabs} />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <PageEmpty
        kind="restricted"
        icon="reviews"
        title={m.reviews_no_access_title()}
        description={m.reviews_no_access_body()}
      />
    {:else if nothingYet}
      <PageEmpty
        kind="first-run"
        icon="reviews"
        title={m.cust_u4_rev_empty_title()}
        description={m.cust_u4_rev_empty_body()}
      />
    {:else}
      <div data-testid="reviews-summary">
        <KpiGrid
          label={m.reviews_summary_label()}
          loading={summary.isPending}
          error={summary.isError && !sum
            ? {
                message: m.reviews_summary_failed(),
                onRetry: () => void summary.refetch(),
                retrying: summary.isFetching,
              }
            : null}
        >
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.cust_u4_rev_average()}
              value={sum ? (avg(sum.visits.average) ?? m.reviews_stat_none()) : null}
              sub={sum && sum.visits.count > 0
                ? m.cust_u4_rev_average_sub({ count: sum.visits.count })
                : null}
              loading={summary.isPending}
            >
              {#if sum && sum.visits.count > 0}
                <BarList
                  label={m.cust_u4_rev_stars_label()}
                  items={stars}
                  total={sum.visits.count}
                />
              {/if}
            </Kpi>
          {/snippet}
          {#if sum}
            <Kpi
              label={m.reviews_stat_last30()}
              value={String(sum.visits.last30Count)}
              sub={sum.visits.last30Average != null
                ? m.reviews_stat_last30_hint({ average: avg(sum.visits.last30Average)! })
                : m.cust_u4_rev_none_30()}
            />
            {#if sum.visits.count > 0}
              <!-- Unreplied reviews; none left folds to one quiet line. -->
              <Kpi
                label={m.cust_u4_rev_unreplied()}
                value={String(unreplied)}
                quietLine={unreplied === 0 ? m.cust_u4_rev_all_replied() : null}
                tone={unreplied > 0 ? 'warning' : 'default'}
                sub={unreplied > 0
                  ? m.cust_u4_rev_replied_sub({
                      replied: sum.visits.repliedCount,
                      count: sum.visits.count,
                    })
                  : null}
                action={unreplied > 0
                  ? { href: href({ replied: 'no' }, 'visits'), label: m.cust_u4_rev_reply_now() }
                  : null}
              />
            {/if}
            {#if sum.visits.privateCount > 0}
              <Kpi
                label={m.cust_u4_rev_private()}
                value={String(sum.visits.privateCount)}
                sub={m.cust_u4_rev_private_sub()}
                action={{ href: href({ who: 'private' }, 'visits'), label: m.cust_u4_rev_read() }}
              />
            {/if}
            {#if sum.dishes.count > 0}
              <Kpi
                label={itemsLiked}
                value={sum.dishes.likedPercent != null
                  ? m.reviews_percent({ n: sum.dishes.likedPercent })
                  : m.reviews_stat_none()}
                sub={m.reviews_stat_dishes_hint({ count: sum.dishes.count })}
              />
            {/if}
            {#if sum.delivery.count > 0}
              <Kpi
                label={m.reviews_stat_delivery()}
                value={m.reviews_stat_delivery_value({
                  up: sum.delivery.up,
                  down: sum.delivery.down,
                })}
                sub={m.reviews_stat_delivery_hint({ count: sum.delivery.count })}
                tone={sum.delivery.down > sum.delivery.up ? 'warning' : 'default'}
              />
            {/if}
          {/if}
        </KpiGrid>
      </div>

      {#if tab === 'visits'}
        <Section
          title={m.reviews_tab_visits()}
          count={visits.data && visitState.status !== 'empty' ? visits.data.total : null}
        >
          {#if visitState.status !== 'empty'}
            <FilterBar
              count={visits.data?.average != null
                ? m.reviews_average({ average: visits.data.average.toFixed(1) })
                : null}
            >
              {#snippet filters()}
                {@render filter(
                  m.reviews_filter_stars(),
                  'stars',
                  rating ? String(rating) : '',
                  starOptions,
                )}
                {@render filter(
                  m.reviews_filter_visibility(),
                  'who',
                  visibility ?? '',
                  visibilityOptions,
                )}
                {@render filter(
                  m.reviews_filter_replied(),
                  'replied',
                  replied ?? '',
                  repliedOptions,
                )}
                {@render filter(m.reviews_filter_hidden(), 'hidden', hidden ?? '', hiddenOptions)}
              {/snippet}
            </FilterBar>
          {/if}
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
              <PageEmpty
                kind="first-run"
                icon="reviews"
                title={m.reviews_visits_empty_title()}
                description={m.reviews_visits_empty_body()}
              />
            {/snippet}
            {#snippet data(d)}
              {#if d.items.length === 0}
                {@render noneMatching()}
              {:else}
                <ul
                  class={cn(
                    'flex flex-col divide-y border-y',
                    visits.isPlaceholderData && 'opacity-70',
                  )}
                  aria-label={m.reviews_tab_visits()}
                >
                  {#each d.items as r (r.id)}
                    <VisitReviewRow
                      row={r}
                      {client}
                      {businessId}
                      {tenant}
                      {when}
                      onChanged={refresh}
                      onHide={(row: VisitFeedbackRow) => askHide('visit', row.id)}
                      onUnhide={(row: VisitFeedbackRow) => unhide('visit', row.id)}
                      unhiding={unhiding === r.id}
                    />
                  {/each}
                </ul>
                {@render pager()}
              {/if}
            {/snippet}
          </SectionView>
        </Section>
      {:else if tab === 'dishes'}
        <Section
          title={itemsTab}
          count={dishes.data && dishState.status !== 'empty' ? dishes.data.total : null}
        >
          {#if dishState.status !== 'empty'}
            <FilterBar>
              {#snippet filters()}
                {@render filter(
                  m.reviews_filter_stars(),
                  'stars',
                  rating ? String(rating) : '',
                  starOptions,
                )}
                {@render filter(m.reviews_filter_hidden(), 'hidden', hidden ?? '', hiddenOptions)}
              {/snippet}
            </FilterBar>
          {/if}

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
              <PageEmpty
                kind="first-run"
                icon="reviews"
                title={m.reviews_dishes_empty_title()}
                description={m.reviews_dishes_empty_lead()}
              />
            {/snippet}
            {#snippet data(d)}
              {#if d.reviews.length === 0}
                {@render noneMatching()}
              {:else}
                <ul
                  class={cn(
                    'flex flex-col divide-y border-y',
                    dishes.isPlaceholderData && 'opacity-70',
                  )}
                  aria-label={m.reviews_tab_dishes()}
                >
                  {#each d.reviews as r (r.id)}
                    {@const isHidden = !!r.hiddenAt}
                    <li
                      class="flex flex-col gap-1.5 py-4"
                      data-dish-review-row
                      data-review-id={r.id}
                    >
                      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                        <span class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                          <ReviewStars rating={r.rating} kind={r.kind} />
                          <span
                            class={cn(
                              'truncate text-[0.9375rem] font-medium',
                              isHidden ? 'text-muted-foreground' : 'text-foreground',
                            )}>{r.menuItemName}</span
                          >
                        </span>
                        <span class="text-[0.8125rem] text-muted-foreground"
                          >{when(r.createdAt)}</span
                        >
                      </div>
                      {#if isHidden && r.hiddenReason}
                        <p
                          class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-muted-foreground"
                        >
                          <Icon name="eye-off" size={16} />
                          {m.reviews_hidden_line({ reason: hideReasonLabel(r.hiddenReason) })}
                        </p>
                      {/if}
                      {#if r.comment}
                        <p
                          class={cn(
                            'text-[0.9375rem] break-words',
                            isHidden ? 'text-muted-foreground' : 'text-foreground',
                          )}
                        >
                          {r.comment}
                        </p>
                      {/if}
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <span class="text-[0.8125rem] text-muted-foreground">{r.authorName}</span>
                        {#if isHidden}
                          <Button
                            variant="ghost"
                            size="sm"
                            class="min-h-10"
                            loading={unhiding === r.id}
                            onclick={() => unhide('dish', r.id)}
                            data-testid="review-unhide-{r.id}"
                            ><Icon name="eye" size={16} />{m.reviews_unhide()}</Button
                          >
                        {:else}
                          <Button
                            variant="ghost"
                            size="sm"
                            class="min-h-10"
                            onclick={() => askHide('dish', r.id)}
                            data-testid="review-hide-{r.id}"
                            ><Icon name="eye-off" size={16} />{m.reviews_hide()}</Button
                          >
                        {/if}
                      </div>
                    </li>
                  {/each}
                </ul>
                {@render pager()}
              {/if}
            {/snippet}
          </SectionView>
        </Section>
      {:else}
        <Section
          title={m.reviews_tab_delivery()}
          count={delivery.data && deliveryState.status !== 'empty' ? delivery.data.total : null}
        >
          <p
            class="flex items-start gap-2 text-sm text-muted-foreground"
            data-testid="delivery-private-note"
          >
            <Icon name="lock" size={16} class="mt-0.5 shrink-0" />
            <span>{m.reviews_delivery_private_note()}</span>
          </p>
          {#if deliveryState.status !== 'empty'}
            <FilterBar>
              {#snippet filters()}
                {@render filter(m.reviews_filter_thumbs(), 'thumbs', thumbs ?? '', thumbsOptions)}
                {@render filter(m.reviews_filter_driver(), 'rider', driverId ?? '', riderOptions)}
              {/snippet}
            </FilterBar>
          {/if}
          <SectionView
            state={deliveryState}
            noun={m.reviews_noun()}
            featureLabel={m.reviews_title()}
            featureHref={null}
            onRetry={() => delivery.refetch()}
            retrying={delivery.isFetching}
          >
            {#snippet loading()}{@render loadingRows()}{/snippet}
            {#snippet empty()}
              <PageEmpty
                kind="first-run"
                icon="delivery"
                title={m.reviews_delivery_empty_title()}
                description={m.reviews_delivery_empty_body()}
              />
            {/snippet}
            {#snippet data(d)}
              {#if d.items.length === 0}
                {@render noneMatching()}
              {:else}
                <ul
                  class={cn(
                    'flex flex-col divide-y border-y',
                    delivery.isPlaceholderData && 'opacity-70',
                  )}
                  aria-label={m.reviews_tab_delivery()}
                >
                  {#each d.items as r (r.id)}
                    {@const up = r.thumbs === 'up'}
                    <li class="flex flex-col gap-1.5 py-4" data-testid="delivery-row">
                      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                        <span
                          class="inline-flex items-center gap-1.5 text-[0.9375rem] font-medium text-foreground"
                        >
                          <Icon
                            name={up ? 'thumb-up' : 'thumb-down'}
                            variant="duotone"
                            size={16}
                            class={up ? 'text-success' : 'text-muted-foreground'}
                          />
                          {up ? m.reviews_delivery_up() : m.reviews_delivery_down()}
                        </span>
                        <span class="text-[0.8125rem] text-muted-foreground"
                          >{when(r.createdAt)}</span
                        >
                      </div>
                      {#if r.reasons.length > 0}
                        <ul class="flex flex-wrap gap-1.5" aria-label={m.common_reason()}>
                          {#each r.reasons as reason (reason)}
                            <li>
                              <Badge tone="neutral">
                                {deliveryReasonLabel(reason)}</Badge
                              >
                            </li>
                          {/each}
                        </ul>
                      {/if}
                      <p class="text-[0.8125rem] text-muted-foreground">
                        {r.driverName ?? m.reviews_delivery_no_rider()} · {m.reviews_order_short({
                          number: r.dailyNumber != null ? `#${r.dailyNumber}` : r.orderNumber,
                        })}
                      </p>
                    </li>
                  {/each}
                </ul>
                {@render pager()}
              {/if}

              {#if riders.length > 0}
                <div data-testid="driver-reasons" class="mt-6">
                  <Section
                    level={3}
                    title={m.reviews_delivery_by_rider()}
                    description={m.reviews_delivery_by_rider_lead()}
                  >
                    <ul class="flex flex-col divide-y border-y">
                      {#each riders as d (d.driverId)}
                        {@const reasons = DELIVERY_FEEDBACK_REASONS.filter(
                          (x) => (d.reasons[x] ?? 0) > 0,
                        )}
                        <li class="flex flex-col gap-1.5 py-3" data-driver={d.driverId}>
                          <div
                            class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5"
                          >
                            <span class="text-[0.9375rem] font-medium text-foreground"
                              >{d.name}</span
                            >
                            <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
                              >{m.reviews_delivery_rider_line({
                                count: d.count,
                                down: d.down,
                              })}</span
                            >
                          </div>
                          {#if reasons.length > 0}
                            <ul class="flex flex-wrap gap-1.5">
                              {#each reasons as reason (reason)}
                                <li>
                                  <Badge tone="neutral">
                                    {m.reviews_delivery_reason_count({
                                      reason: deliveryReasonLabel(reason),
                                      count: d.reasons[reason],
                                    })}</Badge
                                  >
                                </li>
                              {/each}
                            </ul>
                          {:else}
                            <p class="text-[0.8125rem] text-muted-foreground">
                              {m.reviews_delivery_no_down()}
                            </p>
                          {/if}
                        </li>
                      {/each}
                    </ul>
                  </Section>
                </div>
              {/if}
            {/snippet}
          </SectionView>
        </Section>
      {/if}
    {/if}
  </div>

  <HideReviewDialog
    bind:open={hideOpen}
    busy={hideBusy}
    error={hideError}
    onConfirm={confirmHide}
  />
{/if}
