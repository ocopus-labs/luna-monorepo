<script lang="ts">
  import {
    brandSupplierKeys,
    createBrandSupplier,
    deleteBrandSupplier,
    fetchBrandSuppliers,
    linkBrandSupplier,
    toPresentedError,
    toSectionState,
    unlinkBrandSupplier,
    updateBrandSupplier,
    type BrandSupplier,
    type BrandSupplierList,
    type BrandSupplierOutletResult,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Checkbox,
    ConfirmDialog,
    DataTable,
    Dialog,
    Field,
    FilterBar,
    Icon,
    Input,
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
  import { publicEnv } from '$lib/env';
  import { hqMeta } from '$lib/hq/page';
  import { brandSupplierSkipLabel, brandSupplierResultLabel } from '$lib/hq/suppliers';
  import SupplierFormDialog from '$lib/inventory/SupplierFormDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Suppliers (RX-51): the brand's supplier master. A supplier added
   * here is linked into outlets: each gets (or keeps, matched by name or
   * GSTIN) its own supplier with its own bills, payments and opening
   * balance, and HQ's edits to the details are copied there. Members read;
   * the owner adds, edits, links and unlinks (the API enforces it).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const env = publicEnv();

  let q = $state('');
  let qSettled = $state('');
  $effect(() => {
    const v = q;
    const t = setTimeout(() => (qSettled = v), 250);
    return () => clearTimeout(t);
  });
  const filters = $derived({ q: qSettled.trim() || undefined });
  const query = createQuery(() => ({
    queryKey: brandSupplierKeys.list(brand?.id ?? '', filters),
    queryFn: () => fetchBrandSuppliers(client, brand!.id, filters),
    enabled: !!brand,
    gcTime: 60_000,
    placeholderData: (prev: BrandSupplierList | undefined) => prev,
  }));
  const section = $derived(
    toSectionState(query, { isEmpty: (d) => d.suppliers.length === 0 && !filters.q }),
  );
  const canEdit = $derived(!!query.data?.canEdit);

  let formOpen = $state(false);
  let editing = $state<BrandSupplier | null>(null);
  let linking = $state<BrandSupplier | null>(null);
  let picked = $state<string[]>([]);
  let busy = $state(false);
  let linkError = $state<string | null>(null);
  let results = $state<BrandSupplierOutletResult[]>([]);
  let deleting = $state<BrandSupplier | null>(null);
  let deleteOpen = $state(false);
  let unlinking = $state<{ businessId: string; name: string } | null>(null);
  let unlinkOpen = $state(false);

  async function remove() {
    if (!deleting) return;
    const s = deleting;
    try {
      await deleteBrandSupplier(client, { franchiseId: brand!.id, id: s.id });
      toast.success(m.hq_sup_toast_deleted({ name: s.name }));
      deleting = null;
      await refresh();
    } catch (e) {
      toast.error(toPresentedError(e).message);
    }
  }

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: brandSupplierKeys.all(brand!.id) });
  }

  function reportResults(list: BrandSupplierOutletResult[]) {
    const skipped = list.filter((r) => r.status === 'skipped');
    if (skipped.length) {
      toast.warning(m.hq_sup_toast_skipped({ count: String(skipped.length) }));
    }
  }

  async function save(body: Parameters<typeof updateBrandSupplier>[2]) {
    if (editing) {
      const r = await updateBrandSupplier(client, { franchiseId: brand!.id, id: editing.id }, body);
      results = r.results;
      reportResults(r.results);
      await refresh();
      return r.supplier;
    }
    const created = await createBrandSupplier(client, brand!.id, {
      ...body,
      name: body.name ?? '',
    });
    await refresh();
    return created;
  }

  function openLinks(s: BrandSupplier) {
    linking = s;
    picked = [];
    linkError = null;
    results = [];
  }

  async function link() {
    if (!linking || picked.length === 0) return;
    busy = true;
    linkError = null;
    try {
      const r = await linkBrandSupplier(client, { franchiseId: brand!.id, id: linking.id }, picked);
      linking = r.supplier;
      results = r.results;
      picked = [];
      const done = r.results.filter((x) => x.status !== 'skipped').length;
      if (done) toast.success(m.hq_sup_toast_linked({ count: String(done) }));
      reportResults(r.results);
      await refresh();
    } catch (e) {
      linkError = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  async function resync(businessId: string) {
    if (!linking) return;
    picked = [businessId];
    await link();
  }

  async function unlink(businessId: string, name: string) {
    if (!linking) return;
    busy = true;
    linkError = null;
    try {
      await unlinkBrandSupplier(client, { franchiseId: brand!.id, id: linking.id }, businessId);
      linking = {
        ...linking,
        links: linking.links.filter((l) => l.businessId !== businessId),
      };
      toast.success(m.hq_sup_toast_unlinked({ name }));
      await refresh();
    } catch (e) {
      linkError = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  /** Exceptions on the row only: archived, or details that didn't reach some outlets. */
  function tag(s: BrandSupplier): string | null {
    const stale = s.links.filter((l) => l.state === 'out_of_date').length;
    return (
      [
        s.status === 'inactive' ? m.inv_archived() : null,
        stale > 0 ? m.hq_sup_out_of_date_count({ count: String(stale) }) : null,
      ]
        .filter(Boolean)
        .join(' · ') || null
    );
  }

  function supplierActions(s: BrandSupplier): RowAction[] {
    const edit: RowAction[] = canEdit
      ? [
          {
            label: m.hq_sup_edit_details(),
            icon: 'edit',
            onSelect: () => {
              editing = s;
              formOpen = true;
            },
          },
        ]
      : [];
    return [
      ...edit,
      {
        label: canEdit ? m.hq_sup_link_outlets() : m.hq_sup_outlets_named({ name: s.name }),
        icon: 'link',
        onSelect: () => openLinks(s),
      },
      ...(canEdit
        ? [
            {
              label: m.hq_sup_delete_title({ name: s.name }),
              icon: 'trash' as const,
              variant: 'destructive' as const,
              separatorBefore: true,
              onSelect: () => {
                deleting = s;
                deleteOpen = true;
              },
            },
          ]
        : []),
    ];
  }

  const outletCount = $derived(query.data?.outlets.length ?? 0);
  const columns = $derived<ColumnDef<BrandSupplier>[]>([
    textColumn<BrandSupplier>({
      id: 'name',
      header: m.hq_sup_col_supplier(),
      primary: true,
      value: (s) => s.name,
      sub: (s) => [s.code, s.taxId].filter(Boolean).join(' · ') || null,
      tag,
    }),
    textColumn<BrandSupplier>({
      id: 'linked',
      header: m.hq_sup_col_linked(),
      value: (s) =>
        s.links.length
          ? m.hq_sup_linked_of({ linked: String(s.links.length), outlets: String(outletCount) })
          : m.hq_sup_not_linked(),
    }),
    actionsColumn<BrandSupplier>({ label: (s) => s.name, actions: supplierActions }),
  ]);
  const model = createDataTable<BrandSupplier>({
    get data() {
      return query.data?.suppliers ?? [];
    },
    get columns() {
      return columns;
    },
    getRowId: (s) => s.id,
    features: { sorting: true },
  });

  const linkOf = (s: BrandSupplier | null, businessId: string) =>
    s?.links.find((l) => l.businessId === businessId) ?? null;
  const resultOf = (businessId: string) => results.find((r) => r.businessId === businessId);
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_suppliers(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_suppliers()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-6">
    <PageHeader title={m.hq_sup_title()} description={m.hq_sup_lead()}>
      {#snippet meta()}
        {#each hqMeta(coverage) as part, i (i)}
          {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
        {/each}
      {/snippet}
      {#snippet actions()}
        {#if canEdit}
          <Button
            onclick={() => {
              editing = null;
              formOpen = true;
            }}><Icon name="plus" size={16} />{m.hq_sup_add()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_sup_noun()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}<TableSkeleton
          label={m.hq_sup_list_label()}
          columns={[{ label: m.hq_sup_col_supplier() }, { label: m.hq_sup_col_linked() }, {}]}
          rows={4}
        />{/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="delivery"
          title={m.hq_sup_empty_title()}
          description={m.hq_sup_empty_body_own()}
          action={canEdit
            ? {
                label: m.hq_sup_add(),
                icon: 'plus',
                onclick: () => {
                  editing = null;
                  formOpen = true;
                },
              }
            : null}
        />
      {/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-4">
          <FilterBar
            count={d.total > d.suppliers.length
              ? m.hq_sup_more({ shown: String(d.suppliers.length), total: String(d.total) })
              : null}
          >
            {#snippet search()}
              <Field.Root class="w-full max-w-sm">
                <Field.Label class="sr-only">{m.hq_sup_search()}</Field.Label>
                <Input bind:value={q} type="search" placeholder={m.hq_sup_search()} />
              </Field.Root>
            {/snippet}
          </FilterBar>
          {#if d.suppliers.length === 0}
            <PageEmpty
              kind="filtered"
              title={m.hq_sup_no_match_named({ q: qSettled.trim() })}
              onClear={() => {
                q = '';
                qSettled = '';
              }}
            />
          {:else}
            <div data-testid="hq-suppliers">
              <DataTable {model} label={m.hq_sup_list_label()} stickyFirstColumn />
            </div>
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>

  <ConfirmDialog
    bind:open={deleteOpen}
    title={deleting ? m.hq_sup_delete_title({ name: deleting.name }) : ''}
    description={m.hq_sup_delete_body()}
    confirmLabel={m.hq_sup_delete()}
    tone="destructive"
    onConfirm={remove}
    onCancel={() => (deleting = null)}
  />

  <ConfirmDialog
    bind:open={unlinkOpen}
    title={unlinking ? m.hq_sup_unlink_title({ name: unlinking.name }) : ''}
    description={m.hq_sup_unlink_body()}
    confirmLabel={m.hq_sup_unlink()}
    tone="destructive"
    onConfirm={() => {
      if (unlinking) void unlink(unlinking.businessId, unlinking.name);
      unlinking = null;
    }}
    onCancel={() => (unlinking = null)}
  />

  <SupplierFormDialog
    bind:open={formOpen}
    {client}
    supplier={editing}
    hideOpening
    {save}
    onSaved={() => {
      if (editing) toast.success(m.hq_sup_toast_copied());
    }}
  />

  <Dialog.Root
    open={!!linking}
    onOpenChange={(o) => {
      if (!o) linking = null;
    }}
  >
    <Dialog.Content class="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
      {#if linking}
        <Dialog.Header>
          <Dialog.Title>{m.hq_sup_links_title({ name: linking.name })}</Dialog.Title>
          <Dialog.Description>{m.hq_sup_links_lead()}</Dialog.Description>
        </Dialog.Header>
        <ul class="flex flex-col divide-y border-y" data-testid="hq-supplier-links">
          {#each query.data?.outlets ?? [] as o (o.businessId)}
            {@const l = linkOf(linking, o.businessId)}
            {@const r = resultOf(o.businessId)}
            <li class="flex min-h-14 flex-wrap items-center justify-between gap-3 py-2">
              {#if l}
                <span class="flex min-w-0 flex-col">
                  <span class="truncate text-sm font-medium text-foreground">{o.name}</span>
                  <span class="text-xs text-muted-foreground">
                    {l.state === 'in_sync' ? m.hq_sup_in_sync() : m.hq_sup_out_of_date()}
                  </span>
                </span>
                {#if canEdit}
                  <span class="flex gap-1">
                    {#if l.state === 'out_of_date'}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onclick={() => resync(o.businessId)}>{m.hq_sup_resync()}</Button
                      >
                    {/if}
                    <Button
                      size="sm"
                      variant="destructive-ghost"
                      disabled={busy}
                      onclick={() => (
                        (unlinking = { businessId: o.businessId, name: o.name }),
                        (unlinkOpen = true)
                      )}>{m.hq_sup_unlink()}</Button
                    >
                  </span>
                {/if}
              {:else if o.eligible && canEdit}
                <Field.Root orientation="horizontal" class="min-h-11 items-center gap-2.5">
                  <Checkbox
                    checked={picked.includes(o.businessId)}
                    onCheckedChange={(v) =>
                      (picked =
                        v === true
                          ? [...new Set([...picked, o.businessId])]
                          : picked.filter((x) => x !== o.businessId))}
                  />
                  <Field.Label class="font-normal">{o.name}</Field.Label>
                </Field.Root>
                {#if r}<span class="text-xs text-muted-foreground"
                    >{brandSupplierResultLabel(r)}</span
                  >{/if}
              {:else}
                <span class="truncate text-sm text-muted-foreground">{o.name}</span>
                <span class="text-xs text-muted-foreground"
                  >{o.reason ? brandSupplierSkipLabel(o.reason) : m.hq_sup_not_linked()}</span
                >
              {/if}
            </li>
          {/each}
        </ul>
        {#if results.some((x) => x.status === 'skipped')}
          <Alert tone="warning">
            <ul class="flex flex-col gap-1">
              {#each results.filter((x) => x.status === 'skipped') as x (x.businessId)}
                <li>
                  {m.hq_sup_skipped_row({
                    name: x.name,
                    reason: x.reason ? brandSupplierSkipLabel(x.reason) : '',
                  })}
                </li>
              {/each}
            </ul>
          </Alert>
        {/if}
        {#if linkError}<Alert tone="destructive">{linkError}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (linking = null)}>{m.common_close()}</Button>
          {#if canEdit}
            <Button loading={busy} disabled={picked.length === 0} onclick={link}
              >{m.hq_sup_link_selected({ count: String(picked.length) })}</Button
            >
          {/if}
        </Dialog.Footer>
      {/if}
    </Dialog.Content>
  </Dialog.Root>
{/if}
