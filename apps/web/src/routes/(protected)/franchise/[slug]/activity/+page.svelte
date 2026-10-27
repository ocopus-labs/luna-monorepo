<script lang="ts">
  import {
    HQ_ACTIVITY_MAX_PAGE,
    HQ_ACTIVITY_PAGE,
    fetchHqActivity,
    formatDateTime,
    hqAdminKeys,
    isBrandOwner,
    toPresentedError,
    toSectionState,
    verifyHqActivity,
    type HqActivityEntry,
    type HqChainStatus,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, EmptyState, Icon } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqRowsSkeleton from '$lib/hq/HqRowsSkeleton.svelte';
  import { activityLabel } from '$lib/hq/admin';
  import { roleLabel } from '$lib/hq/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Activity (franchise-plan §4 "Audit", §5, RX-42): the brand's own HQ
   * changes (`franchise_audit_logs`, append-only and hash-chained), newest
   * first, 50 a page (page in the URL). The server renders through an
   * allowlist: names only where the caller may see them, never an address
   * or free text; an area manager sees only rows about its outlets. Owners
   * can check the chain.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();

  const pageNo = $derived(
    Math.min(
      HQ_ACTIVITY_MAX_PAGE,
      Math.max(0, Math.trunc(Number(page.url.searchParams.get('page')) || 0)),
    ),
  );
  const activity = createQuery(() => ({
    queryKey: hqAdminKeys.activity(brand?.id ?? '', pageNo),
    queryFn: () => fetchHqActivity(client, brand!.id, pageNo),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(activity, { isEmpty: (d) => d.logs.length === 0 }));
  const pages = $derived(
    activity.data
      ? Math.min(
          HQ_ACTIVITY_MAX_PAGE + 1,
          Math.max(1, Math.ceil(activity.data.total / HQ_ACTIVITY_PAGE)),
        )
      : 1,
  );

  let chain = $state<HqChainStatus | null>(null);
  let verifying = $state(false);
  let verifyError = $state<string | null>(null);

  async function verify() {
    verifying = true;
    verifyError = null;
    try {
      chain = await verifyHqActivity(client, brand!.id);
    } catch (e) {
      verifyError = toPresentedError(e).message;
    } finally {
      verifying = false;
    }
  }

  function go(next: number) {
    const url = new URL(page.url);
    if (next > 0) url.searchParams.set('page', String(next));
    else url.searchParams.delete('page');
    void goto(url, { keepFocus: false, noScroll: false });
  }

  function detail(e: HqActivityEntry): string | null {
    const parts: string[] = [];
    if (e.target.name) parts.push(e.target.name);
    if (e.outletName && e.outletName !== e.target.name) parts.push(e.outletName);
    if (e.facts.role) parts.push(roleLabel(e.facts.role));
    return parts.length ? parts.join(' · ') : null;
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_activity(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_activity()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_activity_title()} lead={m.hq_activity_lead()}>
    {#snippet actions()}
      {#if owner}
        <Button variant="outline" onclick={verify} loading={verifying} data-testid="hq-verify"
          ><Icon name="security" /> {m.hq_activity_verify()}</Button
        >
      {/if}
    {/snippet}
  </PageHeader>

  {#if coverage}<CoverageHeader {coverage} {owner} />{/if}

  {#if chain}
    <Alert
      tone={chain.ok ? 'success' : 'destructive'}
      title={chain.ok ? m.hq_activity_chain_ok_title() : m.hq_activity_chain_broken_title()}
    >
      {chain.ok
        ? m.hq_activity_chain_ok({
            checked: String(chain.checked),
            unsealed: String(chain.unsealed),
          })
        : m.hq_activity_chain_broken()}
    </Alert>
  {/if}
  {#if verifyError}<Alert tone="destructive">{verifyError}</Alert>{/if}

  <SectionView
    state={section}
    noun={m.hq_noun_activity()}
    onRetry={() => activity.refetch()}
    retrying={activity.isFetching}
  >
    {#snippet loading()}<HqRowsSkeleton rows={6} plain />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="history" title={m.hq_activity_empty()} />
      {#if pageNo > 0}
        <Button variant="outline" size="sm" class="self-start" onclick={() => go(0)}
          ><Icon name="chevron-left" /> {m.hq_activity_newer()}</Button
        >
      {/if}
    {/snippet}
    {#snippet data(d)}
      <ol class="flex flex-col divide-y border-y" data-testid="hq-activity">
        {#each d.logs as e (e.id)}
          {@const extra = detail(e)}
          <li class="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:gap-4">
            <time
              class="shrink-0 text-xs text-muted-foreground tabular-nums sm:w-40"
              datetime={e.createdAt}>{formatDateTime(e.createdAt)}</time
            >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="text-sm text-foreground">
                <span class="font-medium">{e.actor?.name || m.hq_activity_someone()}</span>
                {activityLabel(e.action, e.facts.kind, e.facts.status)}
              </span>
              {#if extra}<span class="text-xs text-muted-foreground">{extra}</span>{/if}
            </div>
          </li>
        {/each}
      </ol>
      {#if pages > 1}
        <nav
          class="flex items-center justify-between gap-3 pt-2"
          aria-label={m.hq_activity_pages()}
        >
          <Button variant="outline" size="sm" disabled={pageNo === 0} onclick={() => go(pageNo - 1)}
            ><Icon name="chevron-left" /> {m.hq_activity_newer()}</Button
          >
          <span class="text-sm text-muted-foreground tabular-nums"
            >{m.hq_activity_page_of({ page: String(pageNo + 1), pages: String(pages) })}</span
          >
          <Button
            variant="outline"
            size="sm"
            disabled={pageNo + 1 >= pages}
            onclick={() => go(pageNo + 1)}
            >{m.hq_activity_older()} <Icon name="chevron-right" /></Button
          >
        </nav>
      {/if}
    {/snippet}
  </SectionView>
{/if}
