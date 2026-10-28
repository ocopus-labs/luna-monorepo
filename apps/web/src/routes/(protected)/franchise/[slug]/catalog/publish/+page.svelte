<script lang="ts">
  import {
    brandCatalogKeys,
    fetchBrandPublishPreview,
    hqKeys,
    isBrandOwner,
    publishBrandToOutlet,
    toSectionState,
    type BrandPublishOutlet,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    Icon,
    ListSkeleton,
    PageEmpty,
    Progress,
    Section,
    Spinner,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { hqLocked, hqWriteFailure, type HqWriteFailure } from '$lib/hq/admin';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import type { PageProps } from './$types';

  /**
   * HQ › Catalog › Publish (franchise-plan F8, RX-40; UI-4a: a progress
   * list in one Section, the plan note in its footnote). Brand edits already
   * reach every outlet; publishing refreshes each outlet's devices now and,
   * at shops with Inventory, gives new sizes their stock item. It runs one
   * outlet at a time so each row shows its own progress and outcome; outlets
   * not on Enterprise, in another currency or paused are skipped with the
   * reason. Running it again is safe.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const writable = $derived(owner && (coverage?.writable ?? false));
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const preview = createQuery(() => ({
    queryKey: brandCatalogKeys.publish(brand?.id ?? ''),
    queryFn: () => fetchBrandPublishPreview(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(preview, { isEmpty: (d) => d.length === 0 }));

  type RowState =
    | { kind: 'waiting' }
    | { kind: 'running' }
    | { kind: 'done'; result: BrandPublishOutlet }
    | { kind: 'failed'; message: string };
  let rows = $state<Record<string, RowState>>({});
  let running = $state(false);
  let planFailure = $state<HqWriteFailure | null>(null);

  const ready = $derived((preview.data ?? []).filter((o) => o.status === 'ready'));
  const finished = $derived(
    ready.filter(
      (o) => rows[o.businessId]?.kind === 'done' || rows[o.businessId]?.kind === 'failed',
    ).length,
  );

  async function publishAll() {
    if (!brand || running) return;
    running = true;
    planFailure = null;
    const targets = ready.map((o) => o.businessId);
    rows = Object.fromEntries(targets.map((id) => [id, { kind: 'waiting' } as RowState]));
    for (const id of targets) {
      rows[id] = { kind: 'running' };
      try {
        const result = await publishBrandToOutlet(client, brand.id, id);
        rows[id] = result
          ? { kind: 'done', result }
          : { kind: 'failed', message: m.hq_pub_not_in_scope() };
      } catch (e) {
        const f = hqWriteFailure(e);
        rows[id] = { kind: 'failed', message: f.message };
        if (f.plan) {
          planFailure = f;
          // The rest weren't tried: back to their preview state.
          for (const rest of targets.slice(targets.indexOf(id) + 1)) delete rows[rest];
          break;
        }
      }
    }
    running = false;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: brandCatalogKeys.publish(brand.id) }),
      queryClient.invalidateQueries({ queryKey: hqKeys.reports(brand.id) }),
    ]);
  }

  function skipText(reason: BrandPublishOutlet['reason']): string {
    switch (reason) {
      case 'not_covered':
        return m.hq_pub_skip_plan();
      case 'other_currency':
        return m.hq_pub_skip_currency();
      case 'not_in_brand':
        return m.hq_pub_not_in_scope();
      default:
        return m.hq_pub_skip_inactive();
    }
  }

  function doneText(r: BrandPublishOutlet): string {
    if (r.stockNote === 'console_access') return m.hq_pub_done_console();
    if (r.stockLinked > 0) return m.hq_pub_done_stock({ count: String(r.stockLinked) });
    return m.hq_pub_done();
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_cat_tab_publish(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_cat_tab_publish()}</title
  ></svelte:head
>

{#if brand}
  {#if planFailure}<PageEmpty kind="locked" {...hqLocked(owner, 'write')} />{/if}

  <SectionView
    state={section}
    noun={m.hq_noun_outlets()}
    onRetry={() => preview.refetch()}
    retrying={preview.isFetching}
  >
    {#snippet loading()}<ListSkeleton />{/snippet}
    {#snippet empty()}
      <PageEmpty
        kind="first-run"
        icon="store"
        title={m.hq_no_outlets_title()}
        description={m.hq_pub_no_outlets()}
      />
    {/snippet}
    {#snippet data(list)}
      <Section description={m.hq_pub_lead()}>
        {#snippet footnote()}
          {#if list.some((o) => o.reason === 'not_covered')}{m.hq_pub_uncovered_footnote()}{/if}
        {/snippet}
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center gap-3">
            {#if writable}
              <Button
                onclick={publishAll}
                loading={running}
                disabled={ready.length === 0}
                data-testid="hq-publish"
                ><Icon name="upload" /> {m.hq_pub_button({ count: String(ready.length) })}</Button
              >
            {:else if owner}
              <span class="text-sm text-muted-foreground">{m.hq_pub_read_only_plain()}</span>
            {:else}
              <span class="text-sm text-muted-foreground">{m.hq_pub_owner_only()}</span>
            {/if}
            {#if running || finished > 0}
              <div class="flex min-w-48 flex-1 items-center gap-3">
                <Progress
                  value={finished}
                  max={Math.max(ready.length, 1)}
                  label={m.hq_pub_progress({
                    done: String(finished),
                    total: String(ready.length),
                  })}
                  class="max-w-64"
                />
                <span class="text-sm text-muted-foreground tabular-nums" aria-live="polite"
                  >{m.hq_pub_progress({
                    done: String(finished),
                    total: String(ready.length),
                  })}</span
                >
              </div>
            {/if}
          </div>
          <ul class="flex flex-col divide-y border-y" data-testid="hq-publish-outlets">
            {#each list as o (o.businessId)}
              {@const row = rows[o.businessId]}
              <li class="flex min-h-16 items-center gap-3 py-3" data-outlet={o.name}>
                <BusinessMark name={o.name} size="sm" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="truncate text-sm font-medium text-foreground">{o.name}</span>
                  <span class="text-xs text-muted-foreground" data-publish-state>
                    {#if o.status === 'skipped'}
                      {skipText(o.reason)}
                    {:else if row?.kind === 'done'}
                      {doneText(row.result)}
                    {:else if row?.kind === 'failed'}
                      <span class="text-destructive">{row.message}</span>
                    {:else if row?.kind === 'running'}
                      {m.hq_pub_running()}
                    {:else if row?.kind === 'waiting'}
                      {m.hq_pub_waiting()}
                    {:else}
                      {m.hq_pub_ready()}
                    {/if}
                  </span>
                </div>
                {#if o.status === 'skipped'}
                  <Badge tone="neutral">{m.hq_pub_badge_skipped()}</Badge>
                {:else if row?.kind === 'running'}
                  <Spinner label={null} />
                {:else if row?.kind === 'done'}
                  <Badge tone="success">{m.hq_pub_badge_done()}</Badge>
                {:else if row?.kind === 'failed'}
                  <Badge tone="destructive">{m.hq_pub_badge_failed()}</Badge>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      </Section>
    {/snippet}
  </SectionView>
{/if}
