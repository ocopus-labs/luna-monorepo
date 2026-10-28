<script lang="ts">
  import {
    archiveBrandScheme,
    createBrandScheme,
    fetchBrandSchemes,
    isBrandOwner,
    schemeKeys,
    toSectionState,
    updateBrandScheme,
    type SchemeInput,
    type SchemeView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    actionsColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
    type RowAction,
  } from '@ocopus/ui';
  import { tenantBase } from '$lib/tenant/paths';
  import { publicEnv } from '$lib/env';
  import { hqLocked, hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import { brandCatalogQuery } from '$lib/hq/catalog-query.svelte';
  import { hqMeta } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import PromotionSheet from '$lib/settings/promotions/PromotionSheet.svelte';
  import {
    businessToday,
    promotionOffer,
    promotionState,
    promotionWhen,
    type PromotionState,
  } from '$lib/settings/promotions/summary';
  import { appliesToText, categoryOptions, itemOptions } from '$lib/settings/promotions/targets';
  import type { PageProps } from './$types';

  /**
   * HQ › Promotions (RX-22): the brand's schemes, applied by every outlet
   * selling from the brand catalog that has Promotions on (outlets list them
   * read-only in their Settings › Promotions). The franchise owner adds,
   * edits, pauses and archives them; any HQ member reads. Writes need an
   * outlet of the brand on Enterprise (RX-36): the API answers 403
   * `FEATURE_NOT_IN_PLAN`, shown as the locked state. List archetype (UI-4a):
   * one table, row actions in the menu, the rules in the section footnote. Windows are local
   * time in each outlet's own zone. Picks come from the brand catalog.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const writable = $derived(owner && (coverage?.writable ?? false));
  const client = browserStaffClient();
  const env = publicEnv();

  const list = createQuery(() => ({
    queryKey: schemeKeys.brandList(brand?.id ?? ''),
    queryFn: () => fetchBrandSchemes(client, brand!.id),
    enabled: !!brand,
    staleTime: 0,
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.promotions.length === 0 }));
  const catalog = brandCatalogQuery(() => brand?.id ?? null);
  /** The brand catalog's currency; offers show no money until it's known. */
  const currency = $derived(catalog.data?.catalog.currency ?? null);
  const categories = $derived(catalog.data?.categories ?? []);
  const itemPicks = $derived(itemOptions(catalog.data?.items ?? []));
  const pickState = $derived(
    catalog.isError ? 'error' : catalog.data !== undefined ? 'ready' : 'loading',
  );
  const names = $derived(
    new Map([...categoryOptions(categories), ...itemPicks].map((o) => [o.key, o.label])),
  );
  // Brand windows are each outlet's local time; HQ's own date stands in for "today".
  const today = $derived(businessToday(Intl.DateTimeFormat().resolvedOptions().timeZone));
  /**
   * QA HQ-1: a running brand offer does nothing at a store with Promotions
   * off (the till charges full price), so say where, with a way to fix it.
   */
  const promotionsOff = $derived.by(() => {
    const d = list.data;
    if (!d?.reach || d.reach.promotionsOff.length === 0) return null;
    if (!d.promotions.some((p) => promotionState(p, today) === 'running')) return null;
    return d.reach;
  });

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
    sheetOpen = true;
  }
  async function submit(body: SchemeInput, existing: SchemeView | null) {
    if (!brand) return;
    if (existing) await updateBrandScheme(client, brand.id, existing.id, body);
    else await createBrandScheme(client, brand.id, body);
  }
  async function saved() {
    await list.refetch();
    toast.success(editing ? m.settings_promo_saved() : m.settings_promo_added());
  }

  let busy = $state<string | null>(null);
  let rowError = $state<{ id: string; failure: HqWriteFailure } | null>(null);
  async function setActive(p: SchemeView, active: boolean) {
    if (!brand || busy) return;
    busy = p.id;
    rowError = null;
    try {
      await updateBrandScheme(client, brand.id, p.id, { active });
      await list.refetch();
      toast.success(
        active
          ? m.settings_promo_resumed({ name: p.name })
          : m.settings_promo_paused({ name: p.name }),
      );
    } catch (error) {
      rowError = { id: p.id, failure: hqWriteFailure(error) };
    } finally {
      busy = null;
    }
  }

  let confirming = $state<SchemeView | null>(null);
  let confirmOpen = $state(false);
  let archiving = $state(false);
  async function archive() {
    if (!confirming || !brand) return;
    const p = confirming;
    archiving = true;
    try {
      await archiveBrandScheme(client, brand.id, p.id);
      confirmOpen = false;
      await list.refetch();
      toast.success(m.settings_promo_archived({ name: p.name }));
    } catch (error) {
      confirmOpen = false;
      rowError = { id: p.id, failure: hqWriteFailure(error) };
    } finally {
      archiving = false;
    }
  }

  function promoActions(p: SchemeView): RowAction[] {
    if (!writable) return [];
    return [
      { label: m.common_edit(), icon: 'edit', onSelect: () => openSheet(p) },
      p.active
        ? {
            label: m.settings_promo_pause_named({ name: p.name }),
            icon: 'suspend',
            onSelect: () => void setActive(p, false),
          }
        : {
            label: m.settings_promo_resume_named({ name: p.name }),
            icon: 'reactivate',
            onSelect: () => void setActive(p, true),
          },
      {
        label: m.settings_promo_archive_named({ name: p.name }),
        icon: 'archive',
        variant: 'destructive',
        separatorBefore: true,
        onSelect: () => {
          confirming = p;
          rowError = null;
          confirmOpen = true;
        },
      },
    ];
  }

  const columns = $derived<ColumnDef<SchemeView>[]>([
    textColumn<SchemeView>({
      id: 'name',
      header: m.hq_promo_col_offer(),
      primary: true,
      value: (p) => p.name,
      sub: (p) =>
        [
          currency ? promotionOffer(p, currency) : '',
          appliesToText(p, names),
          p.stackable ? m.settings_promo_stacks() : '',
        ]
          .filter(Boolean)
          .join(' · ') || null,
    }),
    textColumn<SchemeView>({
      id: 'when',
      header: m.hq_promo_col_when(),
      value: (p) => promotionWhen(p) || null,
    }),
    {
      id: 'state',
      accessorFn: (p) => promotionState(p, today),
      header: m.hq_promo_col_state(),
      meta: { label: m.hq_promo_col_state() },
      cell: ({ row }) => renderSnippet(stateCell, row.original),
    },
    actionsColumn<SchemeView>({ label: (p) => p.name, actions: promoActions }),
  ]);
  const model = createDataTable<SchemeView>({
    get data() {
      return list.data?.promotions ?? [];
    },
    get columns() {
      return columns;
    },
    getRowId: (p) => p.id,
  });
</script>

{#snippet stateCell(p: SchemeView)}
  {@const state = promotionState(p, today)}
  <Badge tone={STATE_TONE[state]}>{stateLabel(state)}</Badge>
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_promotions(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_promotions()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.hq_promo_title()} description={m.hq_promo_lead()}>
      {#snippet meta()}
        {#each hqMeta(coverage) as part, i (i)}
          {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
        {/each}
      {/snippet}
      {#snippet actions()}
        <Button
          variant="outline"
          href="/franchise/{encodeURIComponent(brand.slug)}/promotions/report"
          data-offers-report-link><Icon name="analytics" /> {m.settings_promo_report_link()}</Button
        >
        {#if writable && list.data && list.data.promotions.length > 0}
          <Button onclick={() => openSheet(null)} data-testid="hq-promo-add"
            >{m.settings_promo_add()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if rowError}
      {#if rowError.failure.plan}
        <PageEmpty kind="locked" {...hqLocked(owner, 'write')} />
      {:else}
        <Alert tone="destructive">{rowError.failure.message}</Alert>
      {/if}
    {:else if owner && coverage && !coverage.writable}
      <PageEmpty kind="locked" {...hqLocked(owner, 'readonly')} />
    {/if}

    <SectionView
      state={section}
      noun={m.settings_promo_noun()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}<TableSkeleton
          label={m.hq_promo_list_aria()}
          columns={[
            { label: m.hq_promo_col_offer() },
            { label: m.hq_promo_col_when() },
            { label: m.hq_promo_col_state() },
            {},
          ]}
          rows={3}
        />{/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="tag"
          title={m.hq_promo_empty_title()}
          description={writable ? m.hq_promo_empty_desc() : m.hq_promo_first_run_member()}
        >
          {#snippet actions()}
            {#if writable}<Button onclick={() => openSheet(null)} data-testid="hq-promo-add"
                ><Icon name="plus" /> {m.settings_promo_add()}</Button
              >{/if}
          {/snippet}
        </PageEmpty>
      {/snippet}
      {#snippet data()}
        <div class="flex flex-col gap-6">
          {#if promotionsOff}
            {@const off = promotionsOff.promotionsOff}
            <div data-promotions-off>
              <Alert
                tone="warning"
                title={off.length === promotionsOff.brandStores
                  ? m.hq_promo_off_all_title()
                  : m.hq_promo_off_some_title({
                      count: off.length,
                      total: promotionsOff.brandStores,
                    })}
              >
                <p>{m.hq_promo_off_body()}</p>
                <ul class="mt-2 flex flex-col gap-1">
                  {#each off as o (o.businessId)}
                    <li class="flex min-h-10 flex-wrap items-center gap-x-2">
                      <span class="font-medium">{o.name}</span>
                      {#if o.canEnable}
                        <Button
                          variant="link"
                          size="sm"
                          class="px-0"
                          href="{tenantBase(o.type, o.slug)}/settings/features"
                          aria-label={m.hq_promo_off_turn_on_named({ name: o.name })}
                          >{m.hq_promo_off_turn_on()}</Button
                        >
                      {:else}
                        <span class="text-muted-foreground">{m.hq_promo_off_ask_owner()}</span>
                      {/if}
                    </li>
                  {/each}
                </ul>
              </Alert>
            </div>
          {/if}
          <Section>
            {#snippet footnote()}
              <p>{m.hq_promo_rules_outlets()}</p>
              <p class="mt-1">{m.settings_promo_rules_order()}</p>
            {/snippet}
            <DataTable {model} label={m.hq_promo_list_aria()} stickyFirstColumn />
          </Section>
        </div>
      {/snippet}
    </SectionView>
  </div>

  <PromotionSheet
    bind:open={sheetOpen}
    promotion={editing}
    currency={currency ?? 'INR'}
    {categories}
    categoriesState={pickState}
    items={itemPicks}
    itemsState={pickState}
    onRetryCatalog={() => void catalog.refetch()}
    onSubmit={submit}
    onSaved={saved}
  >
    {#snippet planNotice()}<Alert tone="info" title={m.hq_plan_notice_title()}
        >{m.hq_plan_notice_body()}</Alert
      >{/snippet}
  </PromotionSheet>

  <ConfirmDialog
    bind:open={confirmOpen}
    title={m.settings_promo_archive_q({ name: confirming?.name ?? '' })}
    description={m.hq_promo_archive_desc()}
    confirmLabel={m.settings_promo_archive()}
    tone="destructive"
    busy={archiving}
    onConfirm={archive}
  />
{/if}
