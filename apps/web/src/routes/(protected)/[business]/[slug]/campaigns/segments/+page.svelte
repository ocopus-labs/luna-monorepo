<script lang="ts">
  import {
    campaignKeys,
    deleteSegment,
    fetchSegments,
    formatCount,
    formatDateTime,
    formatMoney,
    invalidateCampaigns,
    refreshSegment,
    toPresentedError,
    toSectionState,
    type SegmentView,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ConfirmDialog,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    PageTabs,
    TableSkeleton,
    actionsColumn,
    countColumn,
    createDataTable,
    textColumn,
    toast,
    type RowAction,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { campaignsPage, campaignsTabs } from '$lib/campaigns/access';
  import CampaignsGate from '$lib/campaigns/CampaignsGate.svelte';
  import SegmentSheet from '$lib/campaigns/SegmentSheet.svelte';
  import { rulesInWords } from '$lib/campaigns/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Segments (customers-brief §5.6): one hairline table with the rules in
   * words, the member count and how many can be emailed (consent + an email),
   * both counted on the server at the last refresh. The builder is a sheet.
   *
   * UI-4e (List archetype): `PageHeader` with the area's tabs and one New
   * segment (not repeated by the first run), the shared `DataTable` with
   * Refresh counts / New campaign / Delete in the row menu.
   */
  let { data }: PageProps = $props();
  const p = $derived(campaignsPage(data));
  const access = $derived(data.campaigns);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const list = createQuery(() => ({
    queryKey: campaignKeys.segments(p?.businessId ?? ''),
    queryFn: () => fetchSegments(client, p!.businessId),
    enabled: !!p && !!access?.segments,
  }));
  const section = $derived(toSectionState(list, { isEmpty: (d) => d.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  let sheetOpen = $state(false);
  let refreshing = $state<string | null>(null);
  let toDelete = $state<SegmentView | null>(null);
  let deleting = $state(false);
  let error = $state<string | null>(null);

  async function refresh(s: SegmentView) {
    if (!p || refreshing) return;
    refreshing = s.id;
    try {
      await refreshSegment(client, p.businessId, s.id);
      await invalidateCampaigns(queryClient, p.businessId);
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      refreshing = null;
    }
  }
  async function remove() {
    if (!p || !toDelete) return;
    deleting = true;
    error = null;
    try {
      await deleteSegment(client, p.businessId, toDelete.id);
      await invalidateCampaigns(queryClient, p.businessId);
      toast.success(m.campaigns_name_deleted({ name: toDelete.name }));
      toDelete = null;
    } catch (e) {
      error = toPresentedError(e).message;
      toDelete = null;
    } finally {
      deleting = false;
    }
  }
  const refreshed = (s: SegmentView) => formatDateTime(s.refreshedAt, { timeZone: p!.timezone });
  const tabsList = $derived(p && access ? campaignsTabs(p, access, 'segments') : []);
  const none = $derived(section.status === 'empty');

  function rowActions(s: SegmentView): RowAction[] {
    const out: RowAction[] = [
      {
        label: refreshing === s.id ? m.campaigns_refreshing() : m.campaigns_seg_refresh_counts(),
        icon: 'refresh',
        onSelect: () => void refresh(s),
      },
    ];
    if (access?.create)
      out.push({
        label: m.campaigns_seg_new_campaign(),
        icon: 'campaigns',
        href: `${p!.tenant}/campaigns/new?segment=${s.id}`,
      });
    if (access?.createSegment)
      out.push({
        label: m.common_delete(),
        icon: 'trash',
        variant: 'destructive',
        separatorBefore: true,
        onSelect: () => (toDelete = s),
      });
    return out;
  }

  const model = createDataTable<SegmentView>({
    get data() {
      return list.data ?? [];
    },
    getRowId: (s) => s.id,
    columns: [
      textColumn<SegmentView>({
        id: 'name',
        header: m.common_name(),
        value: (s) => s.name,
        sub: (s) => rulesInWords(s.rules, p!.currency),
        primary: true,
        def: { enableSorting: false, size: 340 },
      }),
      countColumn<SegmentView>({
        id: 'customers',
        header: m.campaigns_customers(),
        count: (s) => s.customerCount,
        def: { enableSorting: false },
      }),
      countColumn<SegmentView>({
        id: 'reachable',
        header: m.campaigns_seg_reachable(),
        count: (s) => s.emailReachableCount,
        def: { enableSorting: false },
      }),
      textColumn<SegmentView>({
        id: 'refreshed',
        header: m.campaigns_seg_last_refreshed(),
        value: refreshed,
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
      actionsColumn<SegmentView>({ label: (s) => s.name, actions: rowActions }),
    ],
  });

  const deleteBody = $derived(
    toDelete
      ? toDelete.draftCampaigns > 0
        ? m.campaigns_seg_delete_drafts({ count: toDelete.draftCampaigns })
        : m.campaigns_seg_delete_plain()
      : '',
  );
</script>

<svelte:head
  ><title
    >{p
      ? m.campaigns_head_sub_business({
          page: m.campaigns_tab_segments(),
          business: p.businessName,
        })
      : m.campaigns_head_sub({ page: m.campaigns_tab_segments() })}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <PageHeader title={m.campaigns_title()} description={m.campaigns_seg_lead()}>
      {#snippet actions()}
        {#if access.segments && access.createSegment && !none}
          <Button onclick={() => (sheetOpen = true)}
            ><Icon name="plus" size={16} />{m.campaigns_seg_new()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if tabsList.length}<PageTabs label={m.campaigns_title()} tabs={tabsList} />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.segments}
      <CampaignsGate page={p} {access} />
    {:else}
      {#if error}<Alert tone="destructive" title={m.campaigns_seg_delete_error()}>{error}</Alert
        >{/if}
      <SectionView
        state={section}
        noun={m.campaigns_noun_segments()}
        featureLabel={m.campaigns_title()}
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <TableSkeleton
            label={m.campaigns_tab_segments()}
            headers={[
              m.common_name(),
              m.campaigns_customers(),
              m.campaigns_seg_reachable(),
              m.campaigns_seg_last_refreshed(),
            ]}
            rows={3}
            subLine
          />
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            level={2}
            icon="audience"
            title={m.campaigns_seg_empty_title()}
            description={m.campaigns_seg_empty_body({ amount: formatMoney(2000, p.currency) })}
            action={access.createSegment
              ? { label: m.campaigns_seg_new(), onclick: () => (sheetOpen = true), icon: 'plus' }
              : null}
          />
        {/snippet}
        {#snippet data()}
          <DataTable {model} label={m.campaigns_tab_segments()} />
        {/snippet}
      </SectionView>
    {/if}
  </div>

  {#if access.segments && access.createSegment}
    <SegmentSheet open={sheetOpen} page={p} {access} {client} onClose={() => (sheetOpen = false)} />
  {/if}
  {#if toDelete}
    <ConfirmDialog
      open={true}
      title={m.campaigns_delete_name({ name: toDelete.name })}
      description={deleteBody}
      confirmLabel={m.campaigns_seg_delete()}
      tone="destructive"
      busy={deleting}
      onConfirm={remove}
      onCancel={() => (toDelete = null)}
    />
  {/if}
{/if}
