<script lang="ts">
  import {
    archiveScheme,
    catalogKeys,
    createScheme,
    fetchCatalogItems,
    fetchMenuCategories,
    fetchSchemes,
    schemeKeys,
    settingsKeys,
    toPresentedError,
    updateScheme,
    type SchemeInput,
    type SchemeView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    ConfirmDialog,
    EmptyState,
    Icon,
    PageHeader,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import PromotionSheet from '$lib/settings/promotions/PromotionSheet.svelte';
  import { appliesToText, categoryOptions, itemOptions } from '$lib/settings/promotions/targets';
  import {
    businessToday,
    promotionOffer,
    promotionState,
    promotionWhen,
    type PromotionState,
  } from '$lib/settings/promotions/summary';

  /**
   * Settings › Promotions (RX-21): the automatic schemes the till applies
   * (buy X get Y, N for ₹X, % or ₹ off, bill-value tiers). Outlet schemes
   * are edited here; the brand's are listed read-only (head office sets
   * them). List actions apply at once, so the page has no save bar. RX-22:
   * a scheme applies to everything, categories, or chosen items, styles and
   * variants (picked from the catalog, searched on the server); the Offers
   * report shows how each one did.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const writable = $derived(ws.access.sections.promotions.write);

  const promotions = createQuery(() => ({
    queryKey: schemeKeys.list(ws.businessId),
    queryFn: () => fetchSchemes(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const categories = createQuery(() => ({
    queryKey: settingsKeys.categories(ws.businessId),
    queryFn: () => fetchMenuCategories(ws.client, ws.businessId),
    staleTime: 0,
  }));

  // RX-22: items, styles and variants to pick from: one page, searched on the server.
  let itemQuery = $state('');
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** Debounced: one request per pause in typing, not per key. */
  function searchItems(q: string) {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => (itemQuery = q.trim()), 250);
  }
  const items = createQuery(() => ({
    queryKey: [...catalogKeys.all(ws.businessId), 'promotion-picker', itemQuery] as const,
    queryFn: () =>
      fetchCatalogItems(ws.client, ws.businessId, {
        limit: 50,
        offset: 0,
        q: itemQuery || undefined,
      }),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  }));
  const itemPicks = $derived(itemOptions(items.data?.items ?? []));

  async function submit(body: SchemeInput, existing: SchemeView | null) {
    if (existing) await updateScheme(ws.client, ws.businessId, existing.id, body);
    else await createScheme(ws.client, ws.businessId, body);
  }

  const today = $derived(businessToday(ws.timezone));
  const own = $derived((promotions.data ?? []).filter((p) => p.scope === 'outlet'));
  const brand = $derived((promotions.data ?? []).filter((p) => p.scope === 'brand'));
  const names = $derived(
    new Map([...categoryOptions(categories.data ?? []), ...itemPicks].map((o) => [o.key, o.label])),
  );
  const appliesTo = (p: SchemeView) => appliesToText(p, names);

  const STATE_TONE: Record<PromotionState, 'success' | 'info' | 'neutral' | 'warning'> = {
    running: 'success',
    scheduled: 'info',
    ended: 'neutral',
    paused: 'warning',
  };
  const stateLabel = (s: PromotionState) =>
    ({
      running: m.settings_promo_state_running(),
      scheduled: m.settings_promo_state_scheduled(),
      ended: m.settings_promo_state_ended(),
      paused: m.settings_promo_state_paused(),
    })[s];

  let sheetOpen = $state(false);
  let editing = $state<SchemeView | null>(null);
  function openSheet(p: SchemeView | null) {
    editing = p;
    itemQuery = '';
    sheetOpen = true;
  }
  async function saved() {
    await promotions.refetch();
    toast.success(editing ? m.settings_promo_saved() : m.settings_promo_added());
  }

  let busy = $state<string | null>(null);
  let rowError = $state<{ id: string; text: string } | null>(null);
  async function setActive(p: SchemeView, active: boolean) {
    busy = p.id;
    rowError = null;
    try {
      await updateScheme(ws.client, ws.businessId, p.id, { active });
      await promotions.refetch();
      toast.success(
        active
          ? m.settings_promo_resumed({ name: p.name })
          : m.settings_promo_paused({ name: p.name }),
      );
    } catch (error) {
      rowError = { id: p.id, text: toPresentedError(error).message };
    } finally {
      busy = null;
    }
  }

  let confirming = $state<SchemeView | null>(null);
  let confirmOpen = $state(false);
  let archiving = $state(false);
  function askArchive(p: SchemeView) {
    confirming = p;
    rowError = null;
    confirmOpen = true;
  }
  async function archive() {
    if (!confirming) return;
    const p = confirming;
    archiving = true;
    try {
      await archiveScheme(ws.client, ws.businessId, p.id);
      confirmOpen = false;
      await promotions.refetch();
      toast.success(m.settings_promo_archived({ name: p.name }));
    } catch (error) {
      confirmOpen = false;
      rowError = { id: p.id, text: toPresentedError(error).message };
    } finally {
      archiving = false;
    }
  }
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_promotions(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<PageHeader
  class="pb-8 sm:pb-10"
  title={m.settings_rail_promotions()}
  description={m.settings_promo_lead()}
>
  {#snippet actions()}
    <Button variant="outline" href="{ws.base}/promotions/report" data-offers-report-link
      ><Icon name="analytics" /> {m.settings_promo_report_link()}</Button
    >
    {#if writable && promotions.data && own.length > 0}
      <Button onclick={() => openSheet(null)}>{m.settings_promo_add()}</Button>
    {/if}
  {/snippet}
</PageHeader>

{#snippet row(p: SchemeView, editable: boolean)}
  {@const state = promotionState(p, today)}
  {@const when = promotionWhen(p)}
  <li class="flex flex-col gap-2 py-4" data-promotion-row>
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div class="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <span class="flex items-center gap-2">
          <span class="text-sm font-medium text-foreground">{p.name}</span>
          <Badge tone={STATE_TONE[state]}>{stateLabel(state)}</Badge>
        </span>
        <span class="text-sm text-pretty text-muted-foreground">
          {[
            promotionOffer(p, ws.currency),
            appliesTo(p),
            when,
            p.stackable ? m.settings_promo_stacks() : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {#if editable && writable}
        <div class="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            aria-label={m.settings_promo_edit_title({ name: p.name })}
            onclick={() => openSheet(p)}>{m.common_edit()}</Button
          >
          <Button
            variant="ghost"
            size="sm"
            disabled={busy === p.id}
            aria-label={p.active
              ? m.settings_promo_pause_named({ name: p.name })
              : m.settings_promo_resume_named({ name: p.name })}
            onclick={() => setActive(p, !p.active)}
            >{p.active ? m.settings_promo_pause() : m.settings_promo_resume()}</Button
          >
          <Button
            variant="destructive-ghost"
            size="sm"
            aria-label={m.settings_promo_archive_named({ name: p.name })}
            onclick={() => askArchive(p)}>{m.settings_promo_archive()}</Button
          >
        </div>
      {/if}
    </div>
    {#if rowError?.id === p.id}
      <p class="text-sm font-medium text-destructive" role="alert">{rowError.text}</p>
    {/if}
  </li>
{/snippet}

{#if promotions.isError}
  <SectionError
    what={m.settings_promo_noun()}
    message={toPresentedError(promotions.error).message}
    onRetry={() => promotions.refetch()}
    retrying={promotions.isFetching}
  />
{:else if !promotions.data}
  <div class="flex flex-col divide-y border-y" aria-busy="true">
    <span class="sr-only">{m.settings_promo_loading()}</span>
    {#each [0, 1, 2] as i (i)}
      <div class="flex items-center gap-4 py-4">
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-72 max-w-full" />
        </div>
        <Skeleton class="h-9 w-48 rounded-lg" />
      </div>
    {/each}
  </div>
{:else}
  {#if own.length === 0}
    <EmptyState
      icon="tag"
      align="start"
      title={m.settings_promo_empty_title()}
      description={m.settings_promo_empty_desc()}
    >
      {#snippet actions()}
        {#if writable}<Button onclick={() => openSheet(null)}>{m.settings_promo_add()}</Button>{/if}
      {/snippet}
    </EmptyState>
  {:else}
    <ul class="flex flex-col divide-y border-y" aria-label={m.settings_promo_list_aria()}>
      {#each own as p (p.id)}{@render row(p, true)}{/each}
    </ul>
  {/if}

  {#if brand.length > 0}
    <section class="mt-10 flex flex-col gap-3" aria-labelledby="brand-promos-title">
      <div class="flex flex-col gap-1">
        <h2 id="brand-promos-title" class="text-base font-semibold text-foreground">
          {m.settings_promo_brand_title()}
        </h2>
        <p class="text-sm text-muted-foreground">{m.settings_promo_brand_desc()}</p>
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#each brand as p (p.id)}{@render row(p, false)}{/each}
      </ul>
    </section>
  {/if}

  <div class="mt-8 flex max-w-2xl flex-col gap-2 text-sm text-muted-foreground">
    <p>{m.settings_promo_rules_order()}</p>
    <p>{m.settings_promo_rules_staff()}</p>
  </div>

  {#if !writable}
    <div class="pt-6"><ReadOnlyNote text={MANAGERS_PLUS} /></div>
  {/if}
{/if}

<PromotionSheet
  bind:open={sheetOpen}
  promotion={editing}
  currency={ws.currency}
  categories={categories.data ?? []}
  categoriesState={categories.isError ? 'error' : categories.data ? 'ready' : 'loading'}
  items={itemPicks}
  itemsState={items.isError ? 'error' : items.data ? 'ready' : 'loading'}
  onItemSearch={searchItems}
  onRetryCatalog={() => {
    void categories.refetch();
    void items.refetch();
  }}
  onSubmit={submit}
  onSaved={saved}
/>

<ConfirmDialog
  bind:open={confirmOpen}
  title={m.settings_promo_archive_q({ name: confirming?.name ?? '' })}
  description={m.settings_promo_archive_desc()}
  confirmLabel={m.settings_promo_archive()}
  tone="destructive"
  busy={archiving}
  onConfirm={archive}
/>
