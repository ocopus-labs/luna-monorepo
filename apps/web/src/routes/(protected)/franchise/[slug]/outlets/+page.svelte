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
  import { Alert, Badge, Button, ConfirmDialog, EmptyState, Icon, toast } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import AddOwnBusinessDialog from '$lib/hq/AddOwnBusinessDialog.svelte';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqPlanNotice from '$lib/hq/HqPlanNotice.svelte';
  import HqRowsSkeleton from '$lib/hq/HqRowsSkeleton.svelte';
  import JoinCodes from '$lib/hq/JoinCodes.svelte';
  import { hqAccessLabel, hqWriteFailure, relationLabel, type HqWriteFailure } from '$lib/hq/admin';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * HQ Outlets (franchise-plan §5 "Outlets", RX-42): every outlet in the
   * caller's HQ scope with its kind, relation, HQ access and Enterprise
   * coverage. Owners add a business they own (company outlet), create a new
   * outlet linked to the brand, invite an outlet owner with a join code
   * (franchisee) and remove outlets. The list itself is scoped by the
   * server (an area manager sees only its outlets).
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

  let addOpen = $state(false);
  let removing = $state<BrandOutlet | null>(null);
  let removeOpen = $state(false);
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

  function coverageBadge(o: BrandOutlet): {
    tone: 'success' | 'warning' | 'neutral';
    text: string;
  } {
    if (o.coverage === 'covered') return { tone: 'success', text: m.hq_on_enterprise() };
    if (o.coverage === 'grace') {
      return {
        tone: 'warning',
        text: o.graceUntil
          ? m.hq_badge_grace_until({ date: formatDate(o.graceUntil) })
          : m.hq_badge_grace(),
      };
    }
    return { tone: 'neutral', text: m.hq_not_on_enterprise() };
  }

  function detailLine(o: BrandOutlet): string {
    return [
      relationLabel(o.relation),
      m.hq_outlets_access({ access: hqAccessLabel(o.hqAccess) }),
      ...(o.joinedAt ? [m.hq_outlets_joined({ date: formatDate(o.joinedAt) })] : []),
    ].join(' · ');
  }

  /** HQ opens an outlet's own screens only where it has manager access. */
  const canOpen = (o: BrandOutlet) =>
    !!brand && brand.role !== 'viewer' && o.hqAccess === 'manager' && o.status === 'active';
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_outlets(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_outlets()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_outlets_title()} lead={m.hq_outlets_lead()}>
    {#snippet actions()}
      {#if owner}
        <Button variant="outline" onclick={() => (addOpen = true)} data-testid="hq-add-own"
          ><Icon name="plus" /> {m.hq_outlets_add_own()}</Button
        >
        <Button variant="outline" href={createOutletHref(brand.id)}
          ><Icon name="store" /> {m.hq_outlets_create()}</Button
        >
      {/if}
    {/snippet}
  </PageHeader>
  {#if coverage}<CoverageHeader {coverage} {owner} />{/if}

  {#if failure}
    {#if failure.plan}
      <HqPlanNotice {owner} />
    {:else}
      <Alert tone="destructive">{failure.message}</Alert>
    {/if}
  {/if}

  <SectionView
    state={section}
    noun={m.hq_noun_outlets()}
    onRetry={() => outlets.refetch()}
    retrying={outlets.isFetching}
  >
    {#snippet loading()}<HqRowsSkeleton />{/snippet}
    {#snippet empty()}
      <EmptyState
        align="start"
        icon="store"
        title={m.hq_no_outlets_title()}
        description={owner ? m.hq_outlets_empty_owner() : m.hq_no_outlets_member()}
      />
    {/snippet}
    {#snippet data(list)}
      <ul class="flex flex-col divide-y border-y" data-testid="hq-outlets">
        {#each list as o (o.id)}
          {@const cov = coverageBadge(o)}
          <li class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center" data-outlet={o.name}>
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <BusinessMark name={o.name} size="sm" />
              <div class="flex min-w-0 flex-col gap-0.5">
                <span class="flex min-w-0 items-center gap-2">
                  <span class="truncate text-sm font-medium text-foreground">{o.name}</span>
                  {#if o.kind === 'warehouse'}<Badge tone="info">{m.hq_kind_warehouse()}</Badge
                    >{/if}
                  {#if o.status !== 'active'}<Badge tone="warning"
                      >{m.hq_outlets_status_paused()}</Badge
                    >{/if}
                </span>
                <span class="text-xs text-muted-foreground">{detailLine(o)}</span>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2 pl-12 sm:pl-0">
              <Badge tone={cov.tone}>{cov.text}</Badge>
              {#if canOpen(o)}
                <Button
                  size="sm"
                  variant="ghost"
                  href={tenantBase(o.type, o.slug)}
                  aria-label={m.hq_outlets_open_named({ name: o.name })}
                  >{m.hq_outlets_open()}</Button
                >
              {/if}
              {#if owner}
                <Button
                  size="sm"
                  variant="ghost"
                  onclick={() => {
                    removing = o;
                    removeOpen = true;
                  }}
                  aria-label={m.hq_outlets_remove_named({ name: o.name })}
                  >{m.hq_outlets_remove()}</Button
                >
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {/snippet}
  </SectionView>

  {#if owner}
    <JoinCodes brandId={brand.id} {owner} onChanged={refresh} />
    <AddOwnBusinessDialog
      bind:open={addOpen}
      brandId={brand.id}
      userId={data.user.id}
      {owner}
      onAdded={refresh}
    />
  {/if}

  <ConfirmDialog
    bind:open={removeOpen}
    tone="destructive"
    title={m.hq_outlets_remove_title({ name: removing?.name ?? '' })}
    description={m.hq_outlets_remove_body()}
    confirmLabel={m.hq_outlets_remove()}
    {busy}
    onConfirm={remove}
    onCancel={() => (removing = null)}
  />
{/if}
