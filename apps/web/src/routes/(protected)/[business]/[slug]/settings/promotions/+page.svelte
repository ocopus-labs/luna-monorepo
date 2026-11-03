<script lang="ts">
  import {
    archiveScheme,
    brandOverrideKeys,
    catalogKeys,
    createScheme,
    fetchCatalogItems,
    fetchMenuCategories,
    fetchOutletBrandCatalog,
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
    ErrorState,
    Icon,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    RowActions,
    Section,
    toast,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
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
   *
   * UI-4f: the outlet's own offers, then the brand's as read-only rows that
   * say "Set by {brand} HQ" (the brand's name from the outlet's brand
   * catalog), the overlap rules as the footnote of the list they govern, and
   * the Offers report linked under the lists (never ahead of an empty
   * state). Row actions sit in the row menu.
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
  // The brand's name for "Set by {brand} HQ", read only when brand offers are listed.
  const brandCatalog = createQuery(() => ({
    queryKey: brandOverrideKeys.brand(ws.businessId),
    queryFn: () => fetchOutletBrandCatalog(ws.client, ws.businessId),
    staleTime: 60_000,
    enabled: brand.length > 0,
  }));
  const setBy = $derived(
    brandCatalog.data?.brandName
      ? m.settings_u4m_promo_set_by({ brand: brandCatalog.data.brandName })
      : m.settings_u4m_promo_set_by_hq(),
  );
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_promotions(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

{#snippet row(p: SchemeView, editable: boolean)}
  {@const state = promotionState(p, today)}
  {@const when = promotionWhen(p)}
  <li class="flex min-h-14 flex-col gap-1 py-3" data-promotion-row>
    <div class="flex items-center gap-4">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="flex flex-wrap items-center gap-2">
          <span class="text-sm font-medium text-foreground">{p.name}</span>
          {#if state !== 'running'}<Badge tone={STATE_TONE[state]}>{stateLabel(state)}</Badge>{/if}
        </span>
        <span class="text-[0.8125rem] leading-5 text-pretty text-muted-foreground">
          {[
            promotionOffer(p, ws.currency),
            appliesTo(p),
            when,
            p.stackable ? m.settings_promo_stacks() : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {#if !editable}
          <span class="flex items-center gap-1.5 text-xs text-muted-foreground" data-brand-set>
            <Icon name="lock" size={16} class="shrink-0" />{setBy}
          </span>
        {/if}
      </div>
      {#if editable && writable}
        <RowActions
          label={p.name}
          actions={[
            { label: m.common_edit(), icon: 'edit', onSelect: () => openSheet(p) },
            {
              label: p.active ? m.settings_promo_pause() : m.settings_promo_resume(),
              onSelect: () => void setActive(p, !p.active),
            },
            {
              label: m.settings_promo_archive(),
              variant: 'destructive',
              separatorBefore: true,
              onSelect: () => askArchive(p),
            },
          ]}
        />
      {/if}
    </div>
    {#if rowError?.id === p.id}
      <p class="text-sm font-medium text-destructive" role="alert">{rowError.text}</p>
    {/if}
  </li>
{/snippet}

{#snippet rulesNote()}
  <span class="flex flex-col gap-1">
    <span>{m.settings_promo_rules_order()}</span>
    <span>{m.settings_promo_rules_staff()}</span>
  </span>
{/snippet}

{#snippet reportLink()}
  <a
    href="{ws.base}/promotions/report"
    class="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
    data-offers-report-link
    ><Icon name="analytics" size={16} />{m.settings_u4m_promo_report_link()}</a
  >
{/snippet}

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_promotions()} description={m.settings_promo_lead()}>
    {#snippet actions()}
      {#if writable && promotions.data && own.length > 0}
        <Button onclick={() => openSheet(null)}>{m.settings_promo_add()}</Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if !promotions.data && promotions.isError}
    <ErrorState
      title={m.settings_section_error_title({ what: m.settings_promo_noun() })}
      message={m.settings_section_error_body({
        message: toPresentedError(promotions.error).message,
      })}
      onRetry={() => promotions.refetch()}
      retrying={promotions.isFetching}
    />
  {:else if !promotions.data}
    <Section title={m.settings_u4m_promo_own_title()} loading>
      <ListSkeleton rows={3} plain />
    </Section>
  {:else}
    {#if !writable}<ReadOnlyNote text={MANAGERS_PLUS} />{/if}

    {#if own.length === 0}
      <PageEmpty
        kind="first-run"
        icon="tag"
        title={m.settings_promo_empty_title()}
        description={m.settings_promo_empty_desc()}
        action={writable ? { label: m.settings_promo_add(), onclick: () => openSheet(null) } : null}
      />
    {:else}
      <Section
        title={m.settings_u4m_promo_own_title()}
        count={own.length}
        description={m.settings_u4m_promo_own_desc()}
        footnote={rulesNote}
      >
        <ul class="flex flex-col divide-y border-y" aria-label={m.settings_promo_list_aria()}>
          {#each own as p (p.id)}{@render row(p, true)}{/each}
        </ul>
      </Section>
    {/if}

    {#if brand.length > 0}
      <Section
        title={m.settings_promo_brand_title()}
        count={brand.length}
        description={m.settings_u4m_promo_brand_desc()}
        footnote={own.length === 0 ? rulesNote : undefined}
      >
        <ul class="flex flex-col divide-y border-y" aria-label={m.settings_promo_brand_title()}>
          {#each brand as p (p.id)}{@render row(p, false)}{/each}
        </ul>
      </Section>
    {/if}

    {#if own.length > 0 || brand.length > 0}
      <Section title={m.settings_offers_title()} description={m.settings_u4m_promo_report_desc()}>
        {@render reportLink()}
      </Section>
    {/if}
  {/if}
</div>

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
