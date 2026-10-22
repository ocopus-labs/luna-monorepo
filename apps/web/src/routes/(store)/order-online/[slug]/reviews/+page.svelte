<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Button, EmptyState, Icon, PageTabs, SegmentedControl, Stars, cn, type PageTab } from '@ocopus/ui';
  import {
    fetchPublicReviews,
    formatDate,
    PUBLIC_REVIEWS_PAGE,
    type MenuItem,
    type PublicReviewRow,
    type StoreMenu,
  } from '@ocopus/client-core';
  import { showLikedPercent } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { businessPaths, guestBusiness } from '$lib/store/business.svelte';
  import { onlineStore, storeStatus } from '$lib/store/context.svelte';
  import { customer, storeClient } from '$lib/store/customer.svelte';
  import { itemName } from '$lib/store/menu-text';
  import { reviewerLabel } from '$lib/store/reviews/words';
  import { businessShare } from '$lib/store/share';
  import LiveOrderPill from '$lib/store/LiveOrderPill.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import StoreHead from '$lib/store/StoreHead.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import StoreUnavailable from '$lib/store/StoreUnavailable.svelte';
  import type { PageData } from './$types';

  /**
   * `/<slug>/reviews` (consumer-pages-plan v2 §7.1, v1 §7.3, CX9): what
   * verified guests chose to say in public, newest first, with the
   * business's replies; the guest may filter by stars. A Dishes tab lists
   * dishes by "liked %" when the owner shows dish ratings. The rules are
   * written at the bottom. Nothing here is ranked or filtered by the
   * business: every public review that isn't hidden for a listed reason.
   */
  let { data }: { data: PageData } = $props();

  const business = guestBusiness();
  const store = onlineStore();
  const home = $derived(business.home);
  const paths = $derived(businessPaths(business.slug));
  const status = $derived(storeStatus(home.store, home.business.timezone));
  const share = $derived(businessShare(home));
  const name = $derived(home.business.name);
  const zone = $derived(home.business.timezone);

  const tab = $derived<'visits' | 'dishes'>(
    page.url.searchParams.get('tab') === 'dishes' && home.reviews.dishRatings ? 'dishes' : 'visits',
  );
  const stars = $derived.by(() => {
    const n = Number(page.url.searchParams.get('stars'));
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  });

  // More rows are read in the browser ("Show more"); the first page is server-rendered.
  let extra = $state<PublicReviewRow[]>([]);
  let loadingMore = $state(false);
  let moreFailed = $state(false);
  $effect(() => {
    void data.list;
    extra = [];
    moreFailed = false;
  });
  const rows = $derived([...(data.list?.reviews ?? []), ...extra]);
  const total = $derived(data.list?.total ?? 0);
  async function more() {
    loadingMore = true;
    moreFailed = false;
    try {
      const next = await fetchPublicReviews(storeClient(), business.slug, { rating: stars, skip: rows.length });
      extra = [...extra, ...next.reviews];
    } catch {
      moreFailed = true;
    } finally {
      loadingMore = false;
    }
  }

  function href(next: { tab?: 'visits' | 'dishes'; stars?: number | null }): string {
    const q = new URLSearchParams();
    const t = next.tab ?? tab;
    const s = next.stars === undefined ? stars : next.stars;
    if (t === 'dishes') q.set('tab', 'dishes');
    else if (s) q.set('stars', String(s));
    const qs = q.toString();
    return `${paths.reviews}${qs ? `?${qs}` : ''}`;
  }

  const summary = $derived(data.list?.summary ?? null);
  const distribution = $derived(
    [5, 4, 3, 2, 1].map((n) => {
      const count = summary ? (summary.distribution as Record<string, number>)[String(n)] ?? 0 : 0;
      return { n, count, share: summary && summary.count > 0 ? count / summary.count : 0 };
    }),
  );
  const starOptions = $derived([
    { value: 'all', label: m.store_reviews_all() },
    ...[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: m.store_reviews_n_stars({ n }) })),
  ]);
  const tabs = $derived<PageTab[]>([
    { href: href({ tab: 'visits', stars: null }), label: m.store_reviews_tab_visits(), count: null, current: tab === 'visits' },
    { href: href({ tab: 'dishes' }), label: m.store_reviews_tab_dishes(), count: null, current: tab === 'dishes' },
  ]);

  // Dishes: the menu the layout read (ordering on) or the browse menu read here.
  const menu = $derived<StoreMenu | null>(store?.menu ?? data.dishMenu);
  const dishes = $derived.by((): MenuItem[] => {
    if (!menu) return [];
    const seen = new Set<string>();
    const out: MenuItem[] = [];
    for (const c of menu.categories)
      for (const i of c.items)
        if (!seen.has(i.id) && showLikedPercent(i.likedPercent, i.reviewCount)) {
          seen.add(i.id);
          out.push(i);
        }
    return out.sort((a, b) => (b.likedPercent ?? 0) - (a.likedPercent ?? 0) || b.reviewCount - a.reviewCount);
  });

  const when = (iso: string) => formatDate(iso, { timeZone: zone });
</script>

<StoreHead
  title={m.store_reviews_title({ name })}
  description={m.store_reviews_description({ name })}
  canonical={`/order-online/${business.slug}/reviews`}
  indexable={!!data.list?.public}
  image={share.image}
  largeImage={share.largeImage}
/>

{#if !data.list}
  <StoreUnavailable
    reason={data.listState === 'ok' ? 'unreachable' : data.listState}
    mode="online"
    home={{ href: paths.landing, label: m.store_back_to({ name }) }}
  />
{:else}
  <div class="min-h-dvh bg-background" data-testid="public-reviews">
    <StoreHeader
      {name}
      logo={home.business.logo}
      nameIsHeading={false}
      status={status.text}
      tone={home.store.hoursConfigured || !home.store.isOpen ? status.tone : 'none'}
      back={{ href: paths.landing, label: m.store_back_to({ name }) }}
      account={{
        name: customer.user ? customer.user.name || customer.user.email || '' : null,
        href: paths.account,
        onSignIn: () => (customer.signInOpen = true),
      }}
    />

    <main class="mx-auto w-full max-w-[48rem] px-5 pt-6 pb-24">
      <h1 class="font-heading text-3xl leading-tight font-semibold tracking-[-0.02em]">{m.store_reviews_heading()}</h1>

      {#if !data.list.public}
        <div class="py-12" data-testid="reviews-not-public">
          <EmptyState icon="reviews" align="start" title={m.store_reviews_off_title()} description={m.store_reviews_off_body({ name })}>
            {#snippet actions()}
              <Button variant="outline" href={paths.landing}>{m.store_back_to({ name })}</Button>
            {/snippet}
          </EmptyState>
        </div>
      {:else}
        {#if summary && summary.count > 0}
          <section class="mt-5 grid gap-6 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-10" aria-label={m.store_reviews_summary()} data-testid="reviews-summary">
            <div class="flex flex-col gap-1">
              <p class="flex items-baseline gap-2">
                <span class="font-heading text-5xl font-semibold tabular-nums">{summary.average?.toFixed(1) ?? '–'}</span>
                <span class="text-sm text-muted-foreground">{m.store_reviews_out_of_five()}</span>
              </p>
              <Stars rating={summary.average ?? 0} size={20} />
              <p class="text-sm text-muted-foreground">{m.store_reviews_verified_count({ count: summary.count })}</p>
            </div>
            <ul class="flex flex-col gap-1.5" aria-label={m.store_reviews_distribution()}>
              {#each distribution as d (d.n)}
                <li class="flex items-center gap-3 text-sm">
                  <span class="w-10 shrink-0 tabular-nums text-muted-foreground">{m.store_reviews_n_stars({ n: d.n })}</span>
                  <span class="h-2 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <span class="block h-full rounded-full bg-foreground/70" style:width="{Math.round(d.share * 100)}%"></span>
                  </span>
                  <span class="w-10 shrink-0 text-right tabular-nums text-muted-foreground">{d.count}</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if home.reviews.dishRatings}
          <div class="mt-8 border-b border-border"><PageTabs label={m.store_reviews_tabs()} {tabs} /></div>
        {/if}

        {#if tab === 'visits'}
          {#if summary && summary.count > 0}
            <SegmentedControl
              class="mt-6"
              aria-label={m.store_reviews_filter()}
              value={stars ? String(stars) : 'all'}
              options={starOptions}
              onValueChange={(v) => goto(href({ stars: v === 'all' ? null : Number(v) }), { replaceState: true, noScroll: true, keepFocus: true })}
            />
          {/if}

          {#if rows.length === 0}
            <p class="mt-8 border-t border-border py-8 text-[0.9375rem] text-muted-foreground" data-testid="reviews-empty">
              {stars ? m.store_reviews_none_with_stars() : m.store_reviews_none({ name })}
            </p>
          {:else}
            <ul class="mt-6 flex flex-col divide-y divide-border border-y border-border" data-testid="reviews-list">
              {#each rows as r (r.id)}
                <li class="flex flex-col gap-2 py-5" data-testid="public-review">
                  <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <span class="flex items-center gap-3">
                      <Stars rating={r.rating} />
                      <span class="text-[0.9375rem] font-medium">{reviewerLabel(r.displayName)}</span>
                    </span>
                    <span class="text-[0.8125rem] text-muted-foreground">
                      {when(r.createdAt)}{#if r.edited} · {m.store_reviews_edited()}{/if}
                    </span>
                  </div>
                  {#if r.text}
                    <p class="text-[0.9375rem] leading-6 break-words whitespace-pre-line text-foreground">{r.text}</p>
                  {/if}
                  {#if r.reply}
                    <div class="mt-1 border-l-2 border-border pl-3" data-testid="public-review-reply">
                      <p class="text-xs font-medium text-muted-foreground">
                        {m.store_reviews_reply_from({ business: name })} · {when(r.reply.at)}
                      </p>
                      <p class="mt-1 text-sm leading-6 break-words whitespace-pre-line">{r.reply.text}</p>
                    </div>
                  {/if}
                </li>
              {/each}
            </ul>
            {#if rows.length < total}
              <div class="mt-4 flex flex-col items-start gap-2">
                <Button variant="outline" class="rounded-full" disabled={loadingMore} onclick={more} data-testid="reviews-more">
                  {loadingMore ? m.store_reviews_loading() : m.store_reviews_more({ count: Math.min(PUBLIC_REVIEWS_PAGE, total - rows.length) })}
                </Button>
                {#if moreFailed}<p class="text-sm text-destructive" role="alert">{m.store_reviews_more_failed()}</p>{/if}
              </div>
            {/if}
          {/if}
        {:else}
          <!-- Dishes by "liked %": counted from guests' thumbs and stars, never with a name. -->
          {#if dishes.length === 0}
            <p class="mt-8 border-t border-border py-8 text-[0.9375rem] text-muted-foreground">{m.store_reviews_dishes_none()}</p>
          {:else}
            <ul class="mt-6 flex flex-col divide-y divide-border border-y border-border" data-testid="reviews-dishes">
              {#each dishes as d (d.id)}
                <li>
                  <a
                    href={paths.item(d.id)}
                    class="-mx-2 flex min-h-14 items-center justify-between gap-4 rounded-xl px-2 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span class="min-w-0 font-medium break-words">{itemName(d, i18n.locale)}</span>
                    <span class="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground">
                      <Icon name="thumb-up" size={16} />
                      <span class="tabular-nums">{m.store_liked_percent({ percent: d.likedPercent ?? 0 })}</span>
                      <span class="tabular-nums">· {m.store_ratings_count({ count: d.reviewCount })}</span>
                    </span>
                  </a>
                </li>
              {/each}
            </ul>
          {/if}
        {/if}

        <section class={cn('mt-10 max-w-[38rem]')} aria-labelledby="rules-title" data-testid="reviews-rules">
          <h2 id="rules-title" class="text-base font-semibold">{m.store_reviews_rules_title()}</h2>
          <ul class="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-6 text-muted-foreground">
            <li>{m.store_reviews_rule_verified()}</li>
            <li>{m.store_reviews_rule_same({ name })}</li>
            <li>{m.store_reviews_rule_hide({ name })}</li>
          </ul>
        </section>
      {/if}

      <StoreFooter {name} storefront={home.storefront} details={false} />
    </main>

    <LiveOrderPill floating />
  </div>
{/if}
