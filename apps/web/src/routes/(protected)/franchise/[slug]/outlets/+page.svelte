<script lang="ts">
  import {
    createOutletHref,
    fetchBrandOutlets,
    formatDate,
    hqAdminKeys,
    hqKeys,
    isBrandOwner,
    removeBrandOutlet,
    toSectionState,
    type BrandOutlet,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    ConfirmDialog,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    TableSkeleton,
    actionsColumn,
    createDataTable,
    textColumn,
    toast,
    type ColumnDef,
    type RowAction,
  } from '@ocopus/ui';
  import { goto, invalidate } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import AddOwnBusinessDialog from '$lib/hq/AddOwnBusinessDialog.svelte';
  import JoinCodes from '$lib/hq/JoinCodes.svelte';
  import OutletLocationDialog from '$lib/hq/OutletLocationDialog.svelte';
  import {
    hqAccessLabel,
    hqLocked,
    hqWriteFailure,
    relationLabel,
    type HqWriteFailure,
  } from '$lib/hq/admin';
  import { brandVertical, hqMeta, outletOpenable } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * HQ Outlets (franchise-plan §5 "Outlets", RX-42; List archetype, UI-4a):
   * every outlet in the caller's HQ scope with its kind, relation and HQ
   * access. Only exceptions are marked on a row (not live, read only, left
   * out of HQ's figures). Owners add a business they own (company outlet),
   * create a new outlet linked to the brand, invite an outlet owner with a
   * join code (franchisee) and remove outlets. The list itself is scoped by
   * the server (an area manager sees only its outlets).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const env = publicEnv();

  const outlets = createQuery(() => ({
    queryKey: hqAdminKeys.outlets(brand?.id ?? ''),
    queryFn: () => fetchBrandOutlets(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(outlets, { isEmpty: (d) => d.length === 0 }));
  const list = $derived(outlets.data ?? []);
  const writable = $derived(coverage?.writable ?? false);

  let addOpen = $state(false);
  let removing = $state<BrandOutlet | null>(null);
  let removeOpen = $state(false);
  let locating = $state<BrandOutlet | null>(null);
  let locationOpen = $state(false);
  let busy = $state(false);
  let failure = $state<HqWriteFailure | null>(null);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: hqAdminKeys.outlets(brand!.id) }),
      queryClient.invalidateQueries({ queryKey: hqKeys.reports(brand!.id) }),
      invalidate(`app:brand:${brand!.slug}`),
    ]);
  }

  async function remove() {
    if (!brand || !removing) return;
    busy = true;
    failure = null;
    try {
      await removeBrandOutlet(client, brand.id, removing.id);
      toast.success(m.hq_outlets_removed({ name: removing.name }));
      removeOpen = false;
      removing = null;
      await refresh();
    } catch (e) {
      failure = hqWriteFailure(e);
      removeOpen = false;
    } finally {
      busy = false;
    }
  }

  /** An exception on the row only: not live, read only, or left out of HQ's figures. */
  function exception(o: BrandOutlet): string | null {
    if (o.status !== 'active') return m.hq_outlets_status_paused();
    if (o.coverage === 'grace') {
      return o.graceUntil
        ? m.hq_badge_grace_until({ date: formatDate(o.graceUntil) })
        : m.hq_badge_grace();
    }
    if (o.coverage !== 'covered') return m.hq_outlets_not_included();
    return null;
  }

  function detailLine(o: BrandOutlet): string {
    return [
      ...(o.kind === 'warehouse' ? [m.hq_kind_warehouse()] : []),
      relationLabel(o.relation),
      ...(o.joinedAt ? [m.hq_outlets_joined({ date: formatDate(o.joinedAt) })] : []),
    ].join(' · ');
  }

  /** HQ opens an outlet's own screens only where it has manager access. */
  const canOpen = (o: BrandOutlet) => !!brand && outletOpenable(brand.role, o);
  // CQ-25: HQ words follow the outlets' business types (menu vs catalog).
  const vertical = $derived(brandVertical(list.map((o) => o.type)));
  // CQ-25: "Create outlet" first says the new outlet has its own plan.
  let createOpen = $state(false);
  // ML-3: so does "Add a warehouse", and what a warehouse is (no selling).
  let warehouseOpen = $state(false);

  /**
   * MAP-3: owners set a company outlet's address and map pin from here (a
   * franchisee's outlet keeps its own; the API checks the role there too).
   */
  const canLocate = (o: BrandOutlet) => owner && o.relation === 'company' && o.status === 'active';

  /** HQ access is a column only when it differs between outlets (no dead columns). */
  const sameAccess = $derived.by(() => {
    const first = list[0];
    return first && list.every((o) => o.hqAccess === first.hqAccess)
      ? hqAccessLabel(first.hqAccess)
      : null;
  });

  function rowActions(o: BrandOutlet): RowAction[] {
    const open: RowAction[] = canOpen(o)
      ? [{ label: m.hq_outlets_open_outlet(), icon: 'store', href: tenantBase(o.type, o.slug) }]
      : [];
    const locate: RowAction[] = canLocate(o)
      ? [
          {
            label: m.hq_outlet_location_action(),
            icon: 'map-point',
            onSelect: () => {
              locating = o;
              locationOpen = true;
            },
          },
        ]
      : [];
    const removal: RowAction[] = owner
      ? [
          {
            label: m.hq_outlets_remove_named({ name: o.name }),
            icon: 'trash',
            variant: 'destructive',
            separatorBefore: open.length + locate.length > 0,
            onSelect: () => {
              removing = o;
              removeOpen = true;
            },
          },
        ]
      : [];
    return [...open, ...locate, ...removal];
  }

  // `createDataTable` reads its columns once, so the two shapes (with and
  // without the HQ access column) are two models, picked once data is in.
  const nameColumn = textColumn<BrandOutlet>({
    id: 'name',
    header: m.hq_col_outlet(),
    primary: true,
    value: (o) => o.name,
    sub: detailLine,
    tag: exception,
  });
  const accessColumn = textColumn<BrandOutlet>({
    id: 'access',
    header: m.hq_outlets_col_access(),
    value: (o) => hqAccessLabel(o.hqAccess),
  });
  const menuColumn = actionsColumn<BrandOutlet>({ label: (o) => o.name, actions: rowActions });
  const tableOptions = (columns: ColumnDef<BrandOutlet>[]) => ({
    get data() {
      return list;
    },
    columns,
    getRowId: (o: BrandOutlet) => o.id,
    features: { sorting: true },
  });
  const withAccess = createDataTable<BrandOutlet>(
    tableOptions([nameColumn, accessColumn, menuColumn]),
  );
  const sameAccessModel = createDataTable<BrandOutlet>(tableOptions([nameColumn, menuColumn]));
  const model = $derived(sameAccess ? sameAccessModel : withAccess);
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_outlets(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_outlets()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.hq_outlets_title()} description={m.hq_outlets_lead()}>
      {#snippet meta()}
        {#each hqMeta(coverage) as part, i (i)}
          {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
        {/each}
      {/snippet}
      {#snippet actions()}
        {#if owner && list.length > 0}
          <Button variant="outline" onclick={() => (addOpen = true)} data-testid="hq-add-own"
            ><Icon name="plus" /> {m.hq_outlets_add_own()}</Button
          >
          <Button
            variant="outline"
            onclick={() => (createOpen = true)}
            data-testid="hq-create-outlet"><Icon name="store" /> {m.hq_outlets_create()}</Button
          >
          <Button
            variant="outline"
            onclick={() => (warehouseOpen = true)}
            data-testid="hq-add-warehouse"
            ><Icon name="inventory" /> {m.hq_outlets_add_warehouse()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if failure}
      {#if failure.plan}
        <PageEmpty kind="locked" {...hqLocked(owner, 'write')} />
      {:else}
        <Alert tone="destructive">{failure.message}</Alert>
      {/if}
    {:else if coverage && !writable && list.length > 0}
      <PageEmpty kind="locked" {...hqLocked(owner, 'readonly')} />
    {/if}

    <SectionView
      state={section}
      noun={m.hq_noun_outlets()}
      onRetry={() => outlets.refetch()}
      retrying={outlets.isFetching}
    >
      {#snippet loading()}<TableSkeleton
          label={m.hq_outlets_list_label()}
          columns={[{ label: m.hq_col_outlet() }, { label: m.hq_outlets_col_access() }, {}]}
          rows={4}
        />{/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="store"
          title={m.hq_no_outlets_title()}
          description={owner ? m.hq_outlets_empty_owner() : m.hq_no_outlets_member()}
        >
          {#snippet actions()}
            {#if owner}
              <Button onclick={() => (createOpen = true)} data-testid="hq-create-outlet"
                ><Icon name="store" /> {m.hq_outlets_create()}</Button
              >
              <Button variant="ghost" onclick={() => (addOpen = true)} data-testid="hq-add-own"
                >{m.hq_outlets_add_own()}</Button
              >
            {/if}
          {/snippet}
        </PageEmpty>
      {/snippet}
      {#snippet data()}
        <div class="flex flex-col gap-3" data-testid="hq-outlets">
          <DataTable {model} label={m.hq_outlets_list_label()} stickyFirstColumn />
          {#if sameAccess}
            <p class="text-xs text-muted-foreground">
              {m.hq_outlets_access_all({ access: sameAccess })}
            </p>
          {/if}
        </div>
      {/snippet}
    </SectionView>

    {#if owner}
      <JoinCodes brandId={brand.id} {owner} onChanged={refresh} />
    {/if}
  </div>

  {#if owner}
    <AddOwnBusinessDialog
      bind:open={addOpen}
      brandId={brand.id}
      userId={data.user.id}
      {vertical}
      onAdded={refresh}
    />

    <ConfirmDialog
      bind:open={createOpen}
      title={m.hq_outlets_create_warn_title()}
      description={m.hq_outlets_create_warn_body()}
      confirmLabel={m.hq_outlets_create_continue()}
      onConfirm={() => goto(createOutletHref(brand.id))}
    />

    <ConfirmDialog
      bind:open={warehouseOpen}
      title={m.hq_outlets_warehouse_warn_title()}
      description={m.hq_outlets_warehouse_warn_body()}
      confirmLabel={m.hq_outlets_create_continue()}
      onConfirm={() => goto(createOutletHref(brand.id, 'warehouse'))}
    />
  {/if}

  <OutletLocationDialog bind:open={locationOpen} outlet={locating} />

  <ConfirmDialog
    bind:open={removeOpen}
    tone="destructive"
    title={m.hq_outlets_remove_title({ name: removing?.name ?? '' })}
    description={m.hq_outlets_remove_body({ vertical })}
    confirmLabel={m.hq_outlets_remove()}
    {busy}
    onConfirm={remove}
    onCancel={() => (removing = null)}
  />
{/if}
