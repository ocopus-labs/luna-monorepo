<script lang="ts">
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { adminConsoleKeys, fetchAdminOverview, formatDateTime } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { ErrorState, FigureStrip, Icon, Skeleton, type Figure } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import UpdatedStamp from '$lib/admin/list/UpdatedStamp.svelte';
  import { listFreshness, livePoll, pageVisibility } from '$lib/admin/list/freshness.svelte';
  import { paise, count } from '$lib/billing/copy';
  import { businessTypeLabel, dateOrDash } from '$lib/admin/format';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa01 Overview (platform-admin §15.1, phase B): one strip of platform
   * figures, each a server aggregate with its own label and a link into its
   * list; then what needs attention, the newest businesses and sign-ups.
   * Revenue movement, churn and collected money are phase C (pa10).
   * Live-ish: refetched on focus and on return, and every 30 s while the
   * tab is visible.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const visibility = pageVisibility();

  const overview = createQuery(() => ({
    queryKey: adminConsoleKeys.overview(),
    queryFn: () => fetchAdminOverview(client),
    ...listFreshness,
    ...livePoll(visibility.visible),
  }));
  const section = sectionState(
    () => overview,
    () => ({ isEmpty: () => false }),
  );

  const figures = $derived.by((): { lead: Figure; rest: Figure[] } => {
    const f = overview.data?.figures;
    const v = (x: string | undefined) => (overview.isError ? null : (x ?? null));
    return {
      lead: {
        id: 'mrr',
        label: 'MRR',
        value: v(f ? paise(f.mrrPaise) : undefined),
        hint: 'INR, before GST',
        title:
          'Monthly recurring amount of every paying business (active or past due), monthly-normalised, ex-GST. Trials and comps count as zero.',
        link: { href: '/admin/subscriptions?source=dodo', label: 'Subscriptions' },
      },
      rest: [
        {
          id: 'paying',
          label: 'Paying businesses',
          value: v(f ? count(f.payingBusinesses) : undefined),
          link: { href: '/admin/subscriptions?source=dodo', label: 'View' },
        },
        {
          id: 'trials',
          label: 'Trials',
          value: v(f ? count(f.activeTrials) : undefined),
          link: { href: '/admin/subscriptions?status=trialing', label: 'View' },
        },
        {
          id: 'risk',
          label: 'At risk',
          value: v(f ? count(f.pastDue + f.onHold) : undefined),
          hint: f ? `${count(f.pastDue)} past due · ${count(f.onHold)} on hold` : null,
          title: f ? `MRR of past-due plans: ${paise(f.atRiskMrrPaise)}` : undefined,
          tone: f && f.pastDue + f.onHold > 0 ? 'warning' : 'default',
          link: { href: '/admin/subscriptions?status=past_due', label: 'View' },
        },
        {
          id: 'webhooks',
          label: 'Webhook issues',
          title: 'Failed or needs-attention webhook events across the platform.',
          value: v(f ? count(f.webhooksNeedingAttention) : undefined),
          tone: f && f.webhooksNeedingAttention > 0 ? 'destructive' : 'default',
          link: { href: '/admin/webhooks?status=needs_attention', label: 'View' },
        },
      ],
    };
  });

  const ATTENTION_ICON = {
    on_hold: 'pending',
    past_due_ending: 'warning',
    webhook: 'link',
  } as const;
  const attentionHref = (kind: string, targetId: string, businessId: string | null) =>
    kind === 'webhook'
      ? `/admin/webhooks?open=${targetId}`
      : businessId
        ? `/admin/businesses/${businessId}?tab=billing`
        : `/admin/subscriptions?open=${targetId}`;
</script>

<svelte:head><title>Overview · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Overview"
    lead={overview.data
      ? `Platform figures as of ${formatDateTime(overview.data.asOf)}. Revenue movement and churn arrive with the revenue page.`
      : 'Platform figures, what needs attention, and the newest businesses and sign-ups.'}
    class="pb-0 sm:pb-0"
  >
    {#snippet actions()}
      <UpdatedStamp
        updatedAt={overview.dataUpdatedAt}
        fetching={overview.isFetching}
        onRefresh={() => overview.refetch()}
      />
    {/snippet}
  </PageHeader>

  <FigureStrip
    label="Platform figures"
    lead={figures.lead}
    figures={figures.rest}
    loading={section.current.status === 'loading'}
    onRetry={overview.isError ? () => overview.refetch() : null}
  />

  <section aria-labelledby="attention" class="flex flex-col gap-3">
    <h2 id="attention" class="text-base font-semibold text-foreground">Needs attention</h2>
    {#if section.current.status === 'loading'}
      <div class="flex flex-col divide-y border-y" aria-busy="true">
        {#each [0, 1, 2] as i (i)}
          <div class="flex items-center gap-3 py-3">
            <Skeleton class="size-5 rounded" /><Skeleton class="h-4 w-64" /><Skeleton
              class="ml-auto h-4 w-24"
            />
          </div>
        {/each}
      </div>
    {:else if section.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load the overview"
        message={section.current.error.message}
        onRetry={() => overview.refetch()}
        retrying={overview.isFetching}
        class="items-start text-left"
      />
    {:else if overview.data}
      {#if overview.data.attention.length === 0}
        <p class="flex items-center gap-2 border-y py-4 text-sm text-muted-foreground">
          <Icon name="check-circle" size={16} class="text-success" /> Nothing needs attention: no plans
          on hold, no payment grace ending in 48 hours, no failed webhooks.
        </p>
      {:else}
        <ul class="flex flex-col divide-y border-y">
          {#each overview.data.attention as item (item.id)}
            <li>
              <a
                href={attentionHref(item.kind, item.targetId, item.businessId)}
                class="-mx-2 flex min-h-12 items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-muted/60"
              >
                <Icon
                  name={ATTENTION_ICON[item.kind as keyof typeof ATTENTION_ICON] ?? 'info'}
                  size={20}
                  class={item.kind === 'webhook' ? 'text-destructive' : 'text-warning'}
                />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm font-medium text-foreground">{item.label}</span>
                  <span class="truncate text-xs text-muted-foreground"
                    >{item.businessName ?? 'No business'}</span
                  >
                </span>
                <time class="text-xs text-muted-foreground tabular-nums"
                  >{item.at ? formatDateTime(item.at) : ''}</time
                >
                <Icon name="chevron-right" size={16} class="text-muted-foreground" />
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </section>

  <div class="grid gap-10 xl:grid-cols-2">
    <section aria-labelledby="recent-biz" class="flex flex-col gap-3">
      <div class="flex items-baseline justify-between">
        <h2 id="recent-biz" class="text-base font-semibold text-foreground">Newest businesses</h2>
        <a
          href="/admin/businesses"
          class="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline"
          >All businesses</a
        >
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#if overview.data}
          {#each overview.data.recentBusinesses as b (b.id)}
            <li>
              <a
                href="/admin/businesses/{b.id}"
                class="-mx-2 flex min-h-12 items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/60"
              >
                <BusinessMark name={b.name} logo={b.logo} size="sm" />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm font-medium">{b.name}</span>
                  <span class="text-xs text-muted-foreground">{businessTypeLabel(b.type)}</span>
                </span>
                <span class="text-xs text-muted-foreground tabular-nums"
                  >{dateOrDash(b.createdAt)}</span
                >
              </a>
            </li>
          {:else}
            <li class="py-4 text-sm text-muted-foreground">No businesses yet.</li>
          {/each}
        {:else}
          {#each [0, 1, 2, 3, 4] as i (i)}
            <li class="flex items-center gap-3 py-3">
              <Skeleton class="h-4 w-40" /><Skeleton class="ml-auto h-4 w-20" />
            </li>
          {/each}
        {/if}
      </ul>
    </section>

    <section aria-labelledby="recent-users" class="flex flex-col gap-3">
      <div class="flex items-baseline justify-between">
        <h2 id="recent-users" class="text-base font-semibold text-foreground">Newest sign-ups</h2>
        <a
          href="/admin/users"
          class="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline"
          >All users</a
        >
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#if overview.data}
          {#each overview.data.recentUsers as u (u.id)}
            <li>
              <a
                href="/admin/users/{u.id}"
                class="-mx-2 flex min-h-12 items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/60"
              >
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-sm font-medium">{u.name || u.email}</span>
                  {#if u.name}<span class="truncate text-xs text-muted-foreground">{u.email}</span
                    >{/if}
                </span>
                <span class="text-xs text-muted-foreground tabular-nums"
                  >{dateOrDash(u.createdAt)}</span
                >
              </a>
            </li>
          {:else}
            <li class="py-4 text-sm text-muted-foreground">No sign-ups yet.</li>
          {/each}
        {:else}
          {#each [0, 1, 2, 3, 4] as i (i)}
            <li class="flex items-center gap-3 py-3">
              <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-20" />
            </li>
          {/each}
        {/if}
      </ul>
    </section>
  </div>
</div>
